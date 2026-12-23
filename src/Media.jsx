import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Paperclip, X } from 'lucide-react';
import { ErrorNote, useForum } from './ui';
import './media.css';

const MiB = 1024 ** 2;
const maxTotal = 64;
const maxFiles = 6;
const types = {
  'image/jpeg': 8,
  'image/png': 8,
  'image/gif': 8,
  'image/webp': 8,
  'video/mp4': 48,
  'video/webm': 48,
  'audio/mpeg': 24,
  'audio/wav': 24,
  'audio/ogg': 24,
  'audio/mp4': 24,
};
const aliases = {
  'video/x-m4v': 'video/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'application/ogg': 'audio/ogg',
};
const accept = [...Object.keys(types), ...Object.keys(aliases), '.m4a', '.wav', '.ogg'].join(',');
function fileType(file) {
  if (file.type) return aliases[file.type] || file.type;
  const extension = file.name.split('.').pop().toLowerCase();
  return {
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    webm: 'video/webm',
    mp4: 'video/mp4',
  }[extension];
}

async function upload(item, signal) {
  const response = await fetch('/api/media', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': item.type },
    body: item.file,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.media?.id) {
    const error = result.error || (response.status === 413 ? 'too_large' : 'upload_failed');
    throw Object.assign(new Error(result.message || 'Upload failed.'), { error });
  }
  return result.media.id;
}

export function useAttachments(initial) {
  const { t } = useForum();
  const [items, setItems] = useState(initial || []);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const sequence = useRef(0);
  const controller = useRef(null);
  // If a later file or the post itself fails, reuse staged IDs on retry.
  const staged = useRef(new WeakMap());
  useEffect(() => () => controller.current?.abort(), []);

  function add(files) {
    if (!files.length || controller.current) return;
    if (items.length + files.length > maxFiles)
      return setError(t('Attach up to 6 files per post.', '每条内容最多可添加 6 个文件。'));
    const next = [...items];
    for (const file of files) {
      const type = fileType(file);
      if (!Object.hasOwn(types, type) || !file.size)
        return setError(t('Unsupported format or empty file. ', '文件格式不支持或为空。') + file.name);
      const limit = types[type];
      if (file.size > limit * MiB)
        return setError(t(`File exceeds ${limit} MiB. `, `文件超过 ${limit} MiB。`) + file.name);
      next.push({ file, type, size: file.size, id: 'local-' + sequence.current++ });
    }
    if (next.reduce((n, item) => n + item.size, 0) > maxTotal * MiB)
      return setError(
        t(`Keep attachments within ${maxTotal} MiB in total.`, `附件总大小不能超过 ${maxTotal} MiB。`),
      );
    setItems(next);
    setError('');
  }

  function update(index, offset) {
    const next = [...items];
    const [item] = next.splice(index, 1);
    if (offset) next.splice(index + offset, 0, item);
    setItems(next);
    setError('');
  }

  async function save(write) {
    setError('');
    const pending = items.filter((item) => item.file && !staged.current.has(item));
    const active = new AbortController();
    controller.current = active;
    try {
      for (const [index, item] of pending.entries()) {
        setProgress(
          t(`Uploading ${index + 1} of ${pending.length}…`, `正在上传 ${index + 1}/${pending.length}…`),
        );
        staged.current.set(item, await upload(item, active.signal));
      }
      active.signal.throwIfAborted();
      setProgress('');
      const ids = items.map((item) => (item.file ? staged.current.get(item) : item.id));
      // A text-only edit must not overwrite a newer attachment list.
      const unchanged = initial?.length === ids.length && initial.every((item, i) => item.id === ids[i]);
      return await write(unchanged ? undefined : ids);
    } catch (e) {
      if (e.error === 'invalid_media') staged.current = new WeakMap();
      const reason = {
        unsupported_media: t(
          'Unsupported media. Check the file format and codec.',
          '媒体格式或编码不受支持，请检查文件。',
        ),
        media_quota: t('Upload limit reached. Try again later.', '上传已达到限额，请稍后再试。'),
        too_large: t('Attachments are too large. Choose smaller files.', '附件过大，请选择较小的文件。'),
        invalid_media: t(
          'An attachment is unavailable. Retry or remove it.',
          '附件不可用，请重试或移除该附件。',
        ),
        upload_failed: t('Upload failed. Please try again.', '上传失败，请重试。'),
      }[e.error];
      if (active.signal.aborted) throw new Error(t('Upload cancelled.', '已取消上传。'));
      if (reason) throw new Error(reason);
      throw e;
    } finally {
      setProgress('');
      controller.current = null;
    }
  }
  function paste(e) {
    if (!e.clipboardData.files.length) return;
    e.preventDefault();
    add(e.clipboardData.files);
  }
  return {
    items,
    error,
    progress,
    add,
    update,
    save,
    paste,
    cancel: () => controller.current?.abort(),
    reset: () => {
      setItems([]);
      setError('');
    },
  };
}

function mediaName(item, index, t) {
  if (item.type.startsWith('image/')) return t('Image ', '图片 ') + (index + 1);
  if (item.type.startsWith('video/')) return t('Video ', '视频 ') + (index + 1);
  return t('Audio ', '音频 ') + (index + 1);
}

function Preview({ item, index, picker, busy }) {
  const { t } = useForum();
  const [url, setUrl] = useState(item.url);
  useEffect(() => {
    if (!item.file) return;
    const blob = URL.createObjectURL(item.file);
    setUrl(blob);
    return () => URL.revokeObjectURL(blob);
  }, [item.file]);
  const name = item.file?.name || mediaName(item, index, t);
  const audio = item.type.startsWith('audio/');
  return (
    <li className="media-preview">
      {!audio &&
        url &&
        (item.type.startsWith('image/') ? (
          <img src={url} alt="" />
        ) : (
          <video src={url} muted playsInline preload="metadata" aria-label={name} />
        ))}
      <div className="media-name">
        <span title={name}>{name}</span>
        <small>
          {item.size < MiB ? Math.ceil(item.size / 1024) + ' KiB' : (item.size / MiB).toFixed(1) + ' MiB'}
        </small>
      </div>
      {picker.items.length > 1 && (
        <>
          <button
            type="button"
            className="icon"
            aria-label={t('Move up ', '上移 ') + name}
            disabled={busy || index === 0}
            onClick={() => picker.update(index, -1)}
          >
            <ArrowUp size={16} />
          </button>
          <button
            type="button"
            className="icon"
            aria-label={t('Move down ', '下移 ') + name}
            disabled={busy || index === picker.items.length - 1}
            onClick={() => picker.update(index, 1)}
          >
            <ArrowDown size={16} />
          </button>
        </>
      )}
      <button
        type="button"
        className="icon"
        aria-label={t('Remove ', '移除 ') + name}
        disabled={busy}
        onClick={() => picker.update(index, 0)}
      >
        <X size={17} />
      </button>
      {audio && url && <audio src={url} aria-label={name} preload="none" controls />}
    </li>
  );
}

export function MediaPicker({ picker, busy }) {
  const { t } = useForum();
  const input = useRef(null);
  return (
    <div className="media-picker">
      <div className="media-tools">
        <input
          type="file"
          accept={accept}
          multiple
          hidden
          ref={input}
          disabled={busy}
          onChange={(e) => {
            picker.add(e.target.files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="outline"
          onClick={() => input.current.click()}
          disabled={busy || picker.items.length >= maxFiles}
        >
          <Paperclip size={16} aria-hidden />
          {t('Attach media', '添加媒体')}
        </button>
        <small aria-live="polite">
          {picker.items.length}/{maxFiles}
        </small>
        <details>
          <summary>{t('Formats and limits', '格式与大小限制')}</summary>
          <div className="media-limits">
            <dl>
              <dt>{t('Images', '图片')}</dt>
              <dd>JPEG, PNG, GIF, WebP</dd>
              <dd>8 MiB</dd>
              <dt>{t('Video', '视频')}</dt>
              <dd>MP4 (H.264), WebM</dd>
              <dd>48 MiB</dd>
              <dt>{t('Audio', '音频')}</dt>
              <dd>MP3, WAV, OGG, M4A</dd>
              <dd>24 MiB</dd>
            </dl>
            <span>
              {t(
                `Up to 6 files, ${maxTotal}\u00a0MiB total. You can also paste into the message.`,
                `最多 6 个文件，合计不超过 ${maxTotal}\u00a0MiB。也可直接在正文中粘贴。`,
              )}
            </span>
          </div>
        </details>
      </div>
      {picker.items.length > 0 && (
        <ol aria-label={t('Attachments', '附件')}>
          {picker.items.map((item, index) => (
            <Preview key={item.id} {...{ item, index, picker, busy }} />
          ))}
        </ol>
      )}
      {picker.progress && (
        <div className="media-tools">
          <span role="status">{picker.progress}</span>
          <button type="button" className="link" onClick={picker.cancel}>
            {t('Cancel upload', '取消上传')}
          </button>
        </div>
      )}
      <ErrorNote error={picker.error} />
    </div>
  );
}

export function MediaList({ media }) {
  const { t } = useForum();
  if (!media?.length) return null;
  return (
    <div className="media-list">
      {media.map((item, index) => {
        const label = mediaName(item, index, t);
        if (item.type.startsWith('image/'))
          return (
            <a
              href={item.url}
              key={item.id}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={label + t(' (open original in new tab)', '（在新标签页中查看原图）')}
            >
              <img src={item.url} loading="lazy" alt={label} />
            </a>
          );
        if (item.type.startsWith('video/'))
          return (
            <video key={item.id} aria-label={label} controls playsInline preload="metadata" src={item.url} />
          );
        return <audio key={item.id} aria-label={label} controls preload="none" src={item.url} />;
      })}
    </div>
  );
}

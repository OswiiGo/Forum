import React, { useId, useRef, useState } from 'react';
import { Upload, RotateCcw } from 'lucide-react';
import { ErrorNote, SiteIcon, api, useForum } from './ui';

export async function saveIcon(draft, state) {
  if (draft === undefined) return state;
  return draft ? api('logo', 'PUT', { dataUrl: draft }) : api('logo', 'DELETE');
}

// A logo-only edit must not write unrelated settings from an older tab.
export async function saveBranding(state, setState, settings, draft, t) {
  const patch = Object.fromEntries(
    Object.entries(settings).filter(([key, value]) => value !== state.site[key]),
  );
  const changed = Object.keys(patch).length > 0;
  const next = changed ? await api('settings', 'PATCH', patch) : state;
  if (changed) setState(next);
  if (draft === undefined) return next;
  try {
    const updated = await saveIcon(draft, next);
    setState(updated);
    return updated;
  } catch (error) {
    if (!changed) throw error;
    throw new Error(
      t(
        'Settings saved. The logo could not be saved. Try saving it again.',
        '设置已保存，Logo 未能保存，请重试。',
      ),
    );
  }
}

// Keep the original proportions and transparent edges. A 320px RGBA PNG fits
// the existing 512 KiB endpoint even when the source is a large photograph.
async function prepareLogo(file) {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    !file.size ||
    file.size > 8 * 1024 * 1024
  )
    throw Error();
  const image = await createImageBitmap(file);
  try {
    const { width, height } = image;
    if (!width || !height || Math.max(width, height) > 8192 || width * height > 32 * 1024 * 1024)
      throw Error();
    const canvas = document.createElement('canvas');
    const side = Math.min(320, Math.max(width, height));
    const scale = side / Math.max(width, height);
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      image,
      (side - width * scale) / 2,
      (side - height * scale) / 2,
      width * scale,
      height * scale,
    );
    return canvas.toDataURL('image/png');
  } finally {
    image.close();
  }
}

export function SiteIconEditor({ current, draft, change, reading, setReading, busy, compact = false }) {
  const { t } = useForum();
  const [invalid, setInvalid] = useState(false);
  const fileInput = useRef();
  const hintId = useId();
  const src = draft === undefined ? current : draft;
  const hint = t('PNG, JPEG or WebP · up to 8 MB', 'PNG、JPEG 或 WebP，最大 8 MB');
  const action = src ? t('Change logo', '更换 Logo') : t('Upload logo', '上传 Logo');
  async function choose(e) {
    const file = e.currentTarget.files[0];
    if (!file || reading || busy) return;
    e.currentTarget.value = '';
    setReading(true);
    setInvalid(false);
    try {
      change(await prepareLogo(file));
    } catch {
      setInvalid(true);
    } finally {
      setReading(false);
    }
  }
  function reset(value) {
    setInvalid(false);
    change(value);
  }
  return (
    <div className="logo-editor">
      <div
        className="logo-preview"
        role="img"
        aria-label={t('Forum logo preview', '论坛 Logo 预览')}
        data-testid="logo-preview"
      >
        <SiteIcon size={52} src={src} />
      </div>
      <div className="logo-fields">
        <strong>{t('Forum logo', '论坛 Logo')}</strong>
        {!compact && (
          <small>
            {t(
              'Shown in the forum header, console and browser tab.',
              '显示在论坛顶部、管理后台和浏览器标签页。',
            )}
          </small>
        )}
        <div className="logo-actions">
          <input
            type="file"
            name="logo"
            accept="image/png,image/jpeg,image/webp"
            hidden
            ref={fileInput}
            onChange={choose}
          />
          <button
            type="button"
            className="outline"
            aria-describedby={hintId}
            disabled={busy || reading}
            onClick={() => fileInput.current.click()}
          >
            <Upload size={16} aria-hidden />
            {reading ? t('Reading…', '读取中…') : action}
          </button>
          {src && (
            <button
              type="button"
              data-testid="reset-icon"
              disabled={busy || reading}
              className="plain"
              onClick={() => reset(current ? null : undefined)}
            >
              <RotateCcw size={15} aria-hidden />
              {t('Reset logo', '恢复默认 Logo')}
            </button>
          )}
          {draft !== undefined && current && (
            <button
              type="button"
              disabled={busy || reading}
              className="link"
              onClick={() => reset(undefined)}
            >
              {t('Undo', '撤销')}
            </button>
          )}
        </div>
      </div>
      <small id={hintId} className="logo-hint">
        {hint}
      </small>
      {invalid && (
        <ErrorNote
          error={t(
            'Unable to read this image. Try a smaller PNG, JPEG or WebP.',
            '无法读取此图片，请尝试较小的 PNG、JPEG 或 WebP 文件。',
          )}
        />
      )}
    </div>
  );
}

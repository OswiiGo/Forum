import React, { useRef, useState } from 'react';
import { Upload, RotateCcw } from 'lucide-react';
import { ErrorNote, SiteIcon, api, useForum } from './ui';

export async function saveIcon(draft, state) {
  if (draft === undefined) return state;
  return draft ? api('logo', 'PUT', { dataUrl: draft }) : api('logo', 'DELETE');
}

// Only preview bytes selected by the administrator. The server validates them again.
async function preview(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 512 * 1024) throw Error();
  const src = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reader.onabort = reject;
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = src;
  await image.decode();
  if (image.naturalWidth > 2048 || image.naturalHeight > 2048 || !image.naturalWidth || !image.naturalHeight)
    throw Error();
  return src;
}

export function SiteIconEditor({ current, draft, change, reading, setReading, busy }) {
  const { t } = useForum();
  const [invalid, setInvalid] = useState(false);
  const fileInput = useRef();
  const src = draft === undefined ? current : draft;
  const hint = t(
    'PNG, JPEG or WebP · up to 512 KB and 2048 × 2048 px.',
    '支持 PNG、JPEG、WebP，最大 512 KB，尺寸不超过 2048 × 2048。',
  );
  async function choose(e) {
    const file = e.currentTarget.files[0];
    if (!file) return;
    e.currentTarget.value = '';
    setReading(true);
    setInvalid(false);
    try {
      change(await preview(file));
    } catch {
      setInvalid(true);
    } finally {
      setReading(false);
    }
  }
  return (
    <div className="logo-editor">
      <div
        className="logo-preview"
        role="img"
        aria-label={t('Site icon preview', '站点图标预览')}
        data-testid="logo-preview"
      >
        <SiteIcon size={52} src={src} />
      </div>
      <div>
        <strong>{t('Site icon', '站点图标')}</strong>
        <small>{t('Shown in the header and browser tab.', '显示在论坛顶部和浏览器标签页。')}</small>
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
            disabled={busy || reading}
            onClick={() => fileInput.current.click()}
          >
            <Upload size={16} />
            {reading
              ? t('Reading…', '读取中…')
              : src
                ? t('Change icon', '更换图标')
                : t('Upload icon', '上传图标')}
          </button>
          {src && (
            <button
              type="button"
              data-testid="reset-icon"
              disabled={busy || reading}
              className="plain"
              onClick={() => {
                setInvalid(false);
                change(current ? null : undefined);
              }}
            >
              <RotateCcw size={15} />
              {t('Reset icon', '恢复默认图标')}
            </button>
          )}
          {draft !== undefined && current && (
            <button
              type="button"
              disabled={busy || reading}
              className="link"
              onClick={() => {
                setInvalid(false);
                change(undefined);
              }}
            >
              {t('Undo', '撤销')}
            </button>
          )}
        </div>
        {!invalid && <small>{hint}</small>}
      </div>
      {invalid && <ErrorNote error={t('Choose a valid image. ', '请选择有效的图片。') + hint} />}
    </div>
  );
}

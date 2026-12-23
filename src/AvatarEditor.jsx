import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { api, Avatar, ErrorNote, Modal, useAction, useForum } from './ui';
import { seedAvatar } from './avatarSeed';
import './avatar.css';

export function AvatarButton({ onOpen }) {
  const {
    state: { user },
    t,
    setModal,
  } = useForum();
  const label = t('Edit avatar', '编辑头像');
  return (
    <button
      type="button"
      className="avatar-button"
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={() => {
        onOpen?.();
        setModal('avatar');
      }}
    >
      <Avatar person={user} />
      <span>
        <Camera size={14} aria-hidden />
      </span>
    </button>
  );
}

// Store the crop in source pixels so its position survives a viewport resize.
function cropAt(image, zoom = 1, x = image.width / 2, y = image.height / 2) {
  const side = Math.min(image.width, image.height) / zoom;
  const constrain = (center, size) => Math.max(side / 2, Math.min(center, size - side / 2));
  return { zoom, side, x: constrain(x, image.width), y: constrain(y, image.height) };
}

function renderCrop(canvas, image, { x, y, side }) {
  const size = Math.min(512, image.width, image.height);
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, x - side / 2, y - side / 2, side, side, 0, 0, size, size);
}

function encodeAvatar(canvas) {
  // Browsers without a WebP encoder return PNG. Use a smaller JPEG if needed.
  const data = canvas.toDataURL('image/webp', 0.9);
  if (data.length <= 4 * Math.floor((512 * 1024) / 3)) return data;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.restore();
  return canvas.toDataURL('image/jpeg', 0.84);
}

function CropPreview({ image, crop, setCrop, busy, canvas }) {
  const { t } = useForum();
  const drag = useRef();
  useLayoutEffect(() => renderCrop(canvas.current, image, crop), [image, crop]);
  function start(event) {
    if (busy || event.button !== 0 || !event.isPrimary) return;
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    drag.current = {
      origin: crop,
      x: event.clientX,
      y: event.clientY,
      scale: crop.side / el.getBoundingClientRect().width,
    };
  }
  function move(event) {
    const el = event.currentTarget;
    if (busy || !drag.current || !el.hasPointerCapture(event.pointerId)) return;
    const { origin, x, y, scale } = drag.current;
    setCrop(
      cropAt(
        image,
        origin.zoom,
        origin.x + (x - event.clientX) * scale,
        origin.y + (y - event.clientY) * scale,
      ),
    );
  }
  function adjust(event) {
    const delta = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [1, 0], ArrowRight: [-1, 0] }[event.key];
    if (busy || !delta) return;
    event.preventDefault();
    const step = crop.side / 40;
    setCrop(cropAt(image, crop.zoom, crop.x + delta[0] * step, crop.y + delta[1] * step));
  }
  return (
    <>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label={t('Avatar crop', '头像裁剪')}
        aria-describedby="avatar-hint"
        onPointerDown={start}
        onPointerMove={move}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onKeyDown={adjust}
      />
      <small id="avatar-hint">
        {t('Drag or use arrow keys to reposition.', '拖动图片或使用方向键调整位置。')}
      </small>
      <div className="avatar-zoom">
        <ZoomOut size={17} aria-hidden />
        <input
          type="range"
          min="1"
          max="3"
          step="0.05"
          value={crop.zoom}
          aria-label={t('Zoom', '缩放')}
          aria-valuetext={Math.round(crop.zoom * 100) + '%'}
          disabled={busy}
          onChange={(event) => setCrop(cropAt(image, event.target.valueAsNumber, crop.x, crop.y))}
        />
        <ZoomIn size={17} aria-hidden />
        <button type="button" className="plain" disabled={busy} onClick={() => setCrop(cropAt(image))}>
          {t('Reset crop', '重置裁剪')}
        </button>
      </div>
    </>
  );
}

export function AvatarEditor() {
  const {
    t,
    state: { user },
    setState,
    setModal,
  } = useForum();
  const { run, busy, error, setError } = useAction();
  const input = useRef();
  const canvas = useRef();
  const [image, setImage] = useState();
  const [crop, setCrop] = useState();
  const [reset, setReset] = useState(false);
  useEffect(() => () => image?.close(), [image]);

  function choose(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    run(async () => {
      if (file.type && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        setError(t('Choose a PNG, JPEG or WebP image.', '请选择 PNG、JPEG 或 WebP 图片。'));
        return;
      }
      try {
        const source = await createImageBitmap(file);
        setCrop(cropAt(source));
        setImage(source);
        setReset(false);
      } catch {
        setError(t('Could not read the image. Choose another file.', '图片读取失败，请换一张图片。'));
      }
    });
  }
  function save() {
    run(async () => {
      const data = reset ? {} : { dataUrl: encodeAvatar(canvas.current) };
      const { avatarUrl } = await api('me/avatar', reset ? 'DELETE' : 'PUT', data);
      setState((state) =>
        state.user?.id === user.id ? { ...state, user: { ...state.user, avatarUrl } } : state,
      );
      setModal('');
    });
  }
  const close = () => !busy && setModal('');
  return (
    <Modal
      title={t('Edit avatar', '编辑头像')}
      className="avatar-editor"
      close={close}
      initialFocus=".avatar-choose"
    >
      <div className="avatar-preview">
        {image ? (
          <CropPreview image={image} crop={crop} setCrop={setCrop} busy={busy} canvas={canvas} />
        ) : (
          <>
            {reset ? <img className="avatar" alt="" src={seedAvatar(user.id)} /> : <Avatar person={user} />}
            <small>
              {reset
                ? t('Default avatar preview', '默认头像预览')
                : t('PNG, JPEG or WebP', '支持 PNG、JPEG 或 WebP')}
            </small>
          </>
        )}
      </div>
      <input
        hidden
        ref={input}
        type="file"
        name="avatar"
        accept="image/png,image/jpeg,image/webp"
        onChange={choose}
      />
      <div className="avatar-tools">
        <button
          type="button"
          className="outline avatar-choose"
          disabled={busy}
          onClick={() => input.current.click()}
        >
          <ImagePlus size={17} aria-hidden />
          {image || user.avatarUrl ? t('Change image', '更换图片') : t('Choose image', '选择图片')}
        </button>
        {user.avatarUrl && !reset && (
          <button
            type="button"
            className="plain"
            disabled={busy}
            onClick={() => {
              setError('');
              setImage(undefined);
              setReset(true);
            }}
          >
            <RotateCcw size={16} aria-hidden />
            {t('Restore default', '恢复默认头像')}
          </button>
        )}
      </div>
      {!image && (reset || !user.avatarUrl) && (
        <small className="avatar-credit">
          <a href="https://www.dicebear.com/styles/toon-head/" target="_blank" rel="noopener noreferrer">Toon Head</a>
          {t(' by Johan Melin, adapted by DiceBear', '，Johan Melin 原作，DiceBear 改编')} ·{' '}
          <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>
        </small>
      )}
      <ErrorNote error={error} />
      <div className="actions">
        <button type="button" className="plain" disabled={busy} onClick={close}>
          {t('Cancel', '取消')}
        </button>
        <button type="button" className="primary" disabled={busy || (!image && !reset)} onClick={save}>
          {t('Save avatar', '保存头像')}
        </button>
      </div>
    </Modal>
  );
}

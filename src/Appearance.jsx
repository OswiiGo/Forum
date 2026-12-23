import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Maximize2, Minimize2, Monitor, Smartphone } from 'lucide-react';
import { SiteIconEditor, saveBranding } from './SiteIconEditor';
import { ErrorNote, ForumContext, themes, useAction, useForum } from './ui';
import { ForumShell } from './main';
import './appearance.css';

// A local document gives the real forum its own media queries and theme root.
// The portal uses this tab's existing API context. No second app, session or login.
function ForumPreview({ theme, logoUrl, mobile, expand }) {
  const context = useForum();
  const { state, lang, t } = context;
  const frame = useRef(null);
  const [doc, setDoc] = useState(null);
  function prepare(event) {
    const target = event.currentTarget.contentDocument;
    for (const style of document.head.querySelectorAll('style,link[rel="stylesheet"]')) {
      target.head.append(style.cloneNode(true));
    }
    setDoc(target);
  }
  useLayoutEffect(() => {
    if (!doc) return;
    doc.documentElement.dataset.theme = theme;
    doc.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  }, [doc, theme, lang]);
  useLayoutEffect(() => {
    const node = frame.current;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      const viewport = mobile ? 390 : Math.max(860, width);
      const scale = Math.min(1, width / viewport);
      node.style.width = viewport + 'px';
      node.style.height = height / scale + 'px';
      node.style.transform = 'scale(' + scale + ')';
    });
    observer.observe(node.parentElement);
    return () => observer.disconnect();
  }, [mobile]);
  useLayoutEffect(() => {
    if (!doc) return;
    // A scroll or click can move keyboard focus into the preview document.
    function escape(event) {
      if (event.key === 'Escape') expand(false);
    }
    doc.addEventListener('keydown', escape);
    return () => doc.removeEventListener('keydown', escape);
  }, [doc, expand]);
  const value = {
    ...context,
    path: '',
    id: '',
    search: '',
    invitation: null,
    modal: '',
    state: { ...state, site: { ...state.site, theme, logoUrl } },
  };
  return (
    <div className="appearance-canvas">
      <iframe
        ref={frame}
        title={t('Forum preview', '论坛预览')}
        sandbox="allow-same-origin"
        srcDoc="<!doctype html><html><head><style>* { transition: none !important }</style></head><body inert></body></html>"
        onLoad={prepare}
        tabIndex={0}
      />
      {doc &&
        createPortal(
          <ForumContext.Provider value={value}>
            <ForumShell preview />
          </ForumContext.Provider>,
          doc.body,
        )}
    </div>
  );
}

function Preview({ theme, logoUrl, change, busy }) {
  const { t } = useForum();
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 620px)').matches);
  const [expanded, expand] = useState(false);
  const dialog = useRef(null);
  const toggle = useRef(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!expanded) {
      if (restoreFocus.current) toggle.current.focus({ preventScroll: true });
      return;
    }
    restoreFocus.current = true;
    const d = dialog.current;
    d.showModal();
    toggle.current.focus();
    return () => d.close();
  }, [expanded]);
  const title = t('Live preview', '即时预览');
  const tools = (
    <div className="appearance-toolbar">
      {expanded ? (
        <select
          value={theme}
          onChange={(e) => change(e.target.value)}
          aria-label={t('Theme', '主题')}
          disabled={busy}
        >
          {themes.map(([id, en, zh]) => (
            <option value={id} key={id}>
              {t(en, zh)}
            </option>
          ))}
        </select>
      ) : (
        <h2>{title}</h2>
      )}
      <div className="appearance-devices" data-theme={theme}>
        {[
          [false, Monitor, t('Desktop', '桌面预览')],
          [true, Smartphone, t('Mobile', '手机预览')],
        ].map(([isMobile, Icon, label]) => (
          <button
            type="button"
            key={label}
            title={label}
            aria-label={label}
            aria-pressed={mobile === isMobile}
            onClick={() => setMobile(isMobile)}
          >
            <Icon size={20} />
          </button>
        ))}
      </div>
      <button
        type="button"
        ref={toggle}
        className="appearance-zoom"
        title={expanded ? t('Exit full screen', '退出全屏') : t('Full screen', '全屏预览')}
        aria-label={expanded ? t('Exit full screen', '退出全屏') : t('Full screen', '全屏预览')}
        onClick={() => expand(!expanded)}
      >
        {expanded ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
      </button>
    </div>
  );
  const body = (
    <>
      {tools}
      <ForumPreview theme={theme} logoUrl={logoUrl} mobile={mobile} expand={expand} />
    </>
  );
  return (
    <section className="appearance-preview" aria-label={title}>
      {expanded ? (
        <dialog ref={dialog} className="appearance-full" aria-label={title} onCancel={() => expand(false)}>
          {body}
        </dialog>
      ) : (
        body
      )}
    </section>
  );
}

export function Appearance() {
  const { state, setState, t } = useForum();
  const { busy, run, error, setError } = useAction();
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(false);
  const [logo, setLogo] = useState();
  const [reading, setReading] = useState(false);
  const current = state.site.theme;
  const theme = draft ?? current;
  const dirty = current !== theme || logo !== undefined;
  function editLogo(value) {
    setError('');
    setSaved(false);
    setLogo(value);
  }
  function change(id) {
    setError('');
    setSaved(false);
    setDraft(id === current ? null : id);
  }
  function save() {
    run(async () => {
      await saveBranding(state, setState, { theme }, logo, t);
      setLogo(undefined);
      setDraft(null);
      setSaved(true);
    });
  }
  return (
    <div className="appearance">
      <div className="appearance-heading">
        <h1>{t('Appearance', '外观')}</h1>
        <div className="appearance-actions">
          <span role="status">
            {saved && (
              <>
                <Check size={17} /> {t('Saved', '已保存')}
              </>
            )}
          </span>
          <button
            type="button"
            className="outline"
            disabled={!dirty || busy || reading}
            onClick={() => {
              change(current);
              editLogo(undefined);
            }}
          >
            {t('Discard', '撤销')}
          </button>
          <button type="button" className="primary" disabled={!dirty || busy || reading} onClick={save}>
            {busy ? t('Saving…', '保存中…') : t('Save changes', '保存更改')}
          </button>
        </div>
      </div>
      <ErrorNote error={error} />
      <div className="appearance-grid">
        <div className="appearance-picker">
          <SiteIconEditor
            key={logo === undefined ? 'current' : 'draft'}
            current={state.site.logoUrl}
            draft={logo}
            change={editLogo}
            reading={reading}
            setReading={setReading}
            busy={busy}
            compact
          />
          <div className="appearance-about">
            <h2 id="theme-title">{t('Theme', '主题')}</h2>
            <p>{t('Choose a color theme for your community.', '选择主题，预览满意后保存即可生效。')}</p>
          </div>
          <div className="appearance-list" role="group" aria-labelledby="theme-title">
            {themes.map(([id, en, zh]) => (
              <button
                type="button"
                key={id}
                className="appearance-option"
                disabled={busy}
                data-theme={id}
                aria-pressed={theme === id}
                onClick={() => change(id)}
              >
                <span className="appearance-colors" aria-hidden>
                  <i />
                  <i />
                  <i />
                </span>
                {t(en, zh)}
                <span className="appearance-choice" aria-hidden>
                  {theme === id && <Check size={14} strokeWidth={3} />}
                </span>
              </button>
            ))}
          </div>
        </div>
        <Preview
          theme={theme}
          logoUrl={logo === undefined ? state.site.logoUrl : logo}
          change={change}
          busy={busy}
        />
      </div>
    </div>
  );
}

import React, { createContext, useContext, useCallback, useState, useEffect, useRef } from 'react';
import {
  MessagesSquare,
  Globe,
  Check,
  X,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  Eye,
  EyeOff,
} from 'lucide-react';

import { seedAvatar } from './avatarSeed';

export const ForumContext = createContext(null);
export const useForum = () => useContext(ForumContext);

// A visitor choice is independent from both the site default and a signed-in account.
const visitorLanguageKey = 'oswiigo-visitor-language';
export function readVisitorLanguage() {
  try {
    const value = localStorage.getItem(visitorLanguageKey);
    return ['en', 'zh'].includes(value) ? value : null;
  } catch {
    return null;
  }
}
export function saveVisitorLanguage(value) {
  try {
    localStorage.setItem(visitorLanguageKey, value);
  } catch {
    // Keep the in-memory choice when browser storage is disabled.
  }
}


export async function api(path, method = 'GET', data = {}) {
  const response = await fetch('/api/' + path, {
    method,
    credentials: 'same-origin',
    ...(method === 'GET'
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const result = await response.json();
  if (!response.ok) {
    const retryAfter = Number(result.retryAfter ?? response.headers.get('Retry-After'));
    throw Object.assign(new Error(result.message || 'Request failed'), result, {
      status: response.status,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0,
    });
  }
  return result;
}
const errors = {
  identity_taken: '用户名或邮箱已被注册',
  invalid_credentials: '邮箱或密码错误',
  banned: '账号已被停用',
  invalid_input: '请检查输入内容',
  locked: '主题已锁定',
  invalid_token: '安装密钥错误',
  membership_required: '此操作需要有效的会员资格',
  not_found: '找不到该内容',
  category_exists: '该版块已存在',
  category_not_empty: '请先移走版块内的主题',
  last_category: '至少保留一个版块',
  rate_limited: '操作过于频繁，请稍后再试',
  unauthorized: '请先登录',
  forbidden: '没有操作权限',
  registration_closed: '已停止注册',
  captcha_invalid: '验证码错误或已过期，请输入新验证码',
  captcha_required: '请输入验证码',
  invite_required: '请填写邀请码',
  invalid_invite: '邀请码无效、已使用或已过期，请联系管理员获取新邀请码',
  invite_unavailable: '该邀请已失效，请刷新列表',
  invalid_logo: '无法读取站点图标，请使用有效的 PNG、JPEG 或 WebP 图片',
  too_large: '文件太大，请减小文件大小后重试',
  invalid_origin: '访问地址与服务器设置不一致',
  internal_error: '服务暂不可用',
};
export function message(e, t) {
  return (
    t(e.message || 'Request failed', errors[e.error] || e.message || '请求失败') +
    (e.field ? ' (' + e.field + ')' : '')
  );
}
export function useAction() {
  const { t } = useForum(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    lock = useRef(false);
  async function run(fn) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      return await fn();
    } catch (e) {
      setError(message(e, t));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error, setError };
}
export function useLoad(url, version = 0) {
  const [item, setItem] = useState({}),
    [refresh, reload] = useState(0);
  useEffect(() => {
    let active = true;
    if (url)
      api(url)
        .then((data) => {
          if (active) setItem({ url, version, data });
        })
        .catch((error) => {
          if (active) setItem({ url, version, error });
        });
    return () => {
      active = false;
    };
  }, [url, version, refresh]);
  return {
    ...(url === item.url && version === item.version ? item : {}),
    reload: useCallback(() => reload((n) => n + 1), []),
  };
}
export function ErrorNote({ error }) {
  const { t } = useForum();
  return error ? (
    <p className="error" role="alert">
      <AlertCircle size={17} />
      {typeof error === 'string' ? error : message(error, t)}
    </p>
  ) : null;
}
export function Loading({ error }) {
  const { t } = useForum();
  return error ? <ErrorNote error={error} /> : <p role="status">{t('Loading…', '加载中…')}</p>;
}
export function SiteIcon({ src, size = 34 }) {
  const [failed, setFailed] = useState(null);
  return src && src !== failed ? (
    <img className="site-icon" src={src} width={size} height={size} alt="" onError={() => setFailed(src)} />
  ) : (
    <MessagesSquare aria-hidden size={size} strokeWidth={2.45} />
  );
}
export function Brand({ name = 'OswiiGo Forum', logoUrl }) {
  return (
    <a className="brand" href="#/" title={name}>
      <SiteIcon src={logoUrl} />
      <span>
        {name === 'OswiiGo Forum' ? (
          <>
            OswiiGo <b>Forum</b>
          </>
        ) : (
          name
        )}
      </span>
    </a>
  );
}
export function Language() {
  const { lang, setLang, multilingual, savingLanguage } = useForum();
  if (!multilingual) return null;
  return (
    <button
      type="button"
      className="plain language"
      disabled={savingLanguage}
      onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
    >
      <Globe size={18} />
      {lang === 'zh' ? 'English' : '中文'}
    </button>
  );
}
// A fixed local silhouette is available even if both image requests fail.
const avatarPlaceholder =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="%23859ab9"%3E%3Cpath fill="%23e7edf6" d="M0 0h48v48H0z"/%3E%3Ccircle cx="24" cy="17" r="9"/%3E%3Ccircle cx="24" cy="47" r="18"/%3E%3C/svg%3E';

function AvatarImage({ upload, fallback }) {
  const [src, setSrc] = useState(upload || fallback);
  return (
    <img
      className="avatar"
      alt=""
      width={45}
      height={45}
      src={src}
      onError={src === avatarPlaceholder ? undefined : () => setSrc(src === fallback ? avatarPlaceholder : fallback)}
    />
  );
}

export function Avatar({ person, defaultOnly = false }) {
  const {
    state: { user },
  } = useForum();
  // Cached posts may still carry an older URL after the viewer changes or resets their avatar.
  const upload = defaultOnly ? null : (user?.id === person.id ? user : person).avatarUrl;
  const fallback = seedAvatar(person.id);
  return <AvatarImage key={fallback + (upload || '')} upload={upload} fallback={fallback} />;
}
export function Member({ person }) {
  const { t } = useForum();
  return (
    <span className="person">
      {person.name}
      {person.role === 'admin' && <small className="badge">{t('Admin', '管理员')}</small>}
      {person.membership && (
        <small className="badge">
          <Dot color={person.membership.color} />
          {person.membership.name}
        </small>
      )}
    </span>
  );
}
export function Dot({ color }) {
  return <i className="dot" style={{ background: color }} />;
}
export function Modal({ title, close, children, className, heading, initialFocus }) {
  const ref = useRef(),
    { t } = useForum();
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    if (initialFocus && !window.matchMedia('(pointer: coarse)').matches) {
      d.querySelector(initialFocus)?.focus({ preventScroll: true });
    }
    return () => d.close();
  }, [initialFocus]);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="bar">
        {heading ?? <h2>{title}</h2>}
        <button type="button" className="icon" aria-label={t('Close', '关闭')} onClick={close}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export const themes = [
  ['ocean', 'Ocean', '海洋蓝'],
  ['forest', 'Forest', '松林'],
  ['plum', 'Plum', '紫藤'],
  ['sunset', 'Sunset', '落日'],
  ['ink', 'Ink', '墨色'],
  ['sand', 'Sand', '沙丘'],
  ['rose', 'Rose', '蔷薇'],
  ['midnight', 'Midnight', '午夜'],
];
export function ThemePicker({ value, onChange }) {
  const { t } = useForum();
  return (
    <div className="swatches">
      {themes.map(([id, en, zh]) => (
        <button
          type="button"
          key={id}
          aria-pressed={value === id}
          data-theme={id}
          onClick={() => onChange(id)}
        >
          <span className="sample">
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>
            {t(en, zh)}
            {value === id && <Check size={16} />}
          </span>
        </button>
      ))}
    </div>
  );
}
export function SiteFields({ site, change }) {
  const { t } = useForum();
  return (
    <>
      <label>
        {t('Site name', '站点名称')}
        <input
          name="name"
          value={site.name}
          onChange={(e) => change({ name: e.target.value })}
          required
          minLength={2}
          maxLength={60}
        />
      </label>
      <label>
        {t('Description', '社区介绍')}
        <textarea
          name="description"
          value={site.description}
          rows={3}
          onChange={(e) => change({ description: e.target.value })}
          maxLength={240}
        />
      </label>
      <label>
        {t('Default language', '默认语言')}
        <select name="language" value={site.language} onChange={(e) => change({ language: e.target.value })}>
          <option value="en">English</option>
          <option value="zh">简体中文</option>
        </select>
      </label>
      <label className="language-policy">
        <input
          name="multilingual"
          type="checkbox"
          checked={site.multilingual !== false}
          onChange={(e) => change({ multilingual: e.target.checked })}
        />
        <span>
          {t('Allow language switching', '允许用户切换语言')}
          <small>
            {site.multilingual === false
              ? t(
                  'Everyone uses the default language. Saved preferences are kept.',
                  '全站统一使用默认语言，已有个人偏好将保留。',
                )
              : t(
                  'Members can choose their own interface language. Posts stay in their original language.',
                  '用户可单独选择界面语言，帖子保留原文。',
                )}
          </small>
        </span>
      </label>
      <label>
        {t('Registration', '注册方式')}
        <select
          name="registrationMode"
          value={site.registrationMode ?? (site.registrationOpen ? 'open' : 'closed')}
          onChange={(e) => change({ registrationMode: e.target.value })}
        >
          <option value="open">{t('Open to everyone', '开放注册')}</option>
          <option value="invite">{t('Invitation only', '仅限邀请')}</option>
          <option value="closed">{t('Closed', '关闭注册')}</option>
        </select>
        {site.registrationMode === 'invite' && (
          <small>
            {t(
              'New members need a single-use code from Administration → Invitations.',
              '新用户需使用一次性邀请码。管理员可在「管理后台 → 邀请」中创建。',
            )}
          </small>
        )}
        {site.registrationMode === 'closed' && (
          <small>{t('Existing members can still sign in.', '现有用户仍可登录。')}</small>
        )}
      </label>
    </>
  );
}
export function Credentials({ create, allowReveal }) {
  const { t } = useForum();
  const [visible, setVisible] = useState(false);
  const passwordId = React.useId();
  return (
    <>
      {create && (
        <label>
          {t('Username', '用户名')}
          <input name="username" required minLength="2" maxLength="32" autoComplete="username" />
        </label>
      )}
      <label>
        {t('Email', '邮箱')}
        <input
          type="email"
          name="email"
          required
          maxLength="254"
          autoCapitalize="none"
          spellCheck={false}
          autoComplete={create ? 'email' : 'username'}
        />
      </label>
      <div className="password-field">
        <label htmlFor={passwordId}>{t('Password', '密码')}</label>
        <input
          id={passwordId}
          type={visible ? 'text' : 'password'}
          name="password"
          required
          placeholder={create ? t('At least 10 characters', '至少 10 个字符') : ''}
          minLength={create ? 10 : 1}
          maxLength="128"
          autoComplete={create ? 'new-password' : 'current-password'}
          spellCheck={false}
          autoCapitalize="none"
        />
        {allowReveal && (
          <button
            type="button"
            className="icon"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? t('Hide password', '隐藏密码') : t('Show password', '显示密码')}
          >
            {visible ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        )}
      </div>
    </>
  );
}
export function Pager({ result, setPage }) {
  const { t } = useForum(),
    { page, total, pageSize } = result;
  if (total <= pageSize && page === 1) return null;
  return (
    <div className="pager">
      <button className="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
        <ChevronLeft size={16} />
        {t('Previous', '上一页')}
      </button>
      {page} / {Math.ceil(total / pageSize) || 1}
      <button disabled={page * pageSize >= total} className="outline" onClick={() => setPage(page + 1)}>
        {t('Next', '下一页')}
        <ChevronRight size={16} />
      </button>
    </div>
  );
}
export function date(iso, lang, full = false) {
  return new Intl.DateTimeFormat(
    lang === 'zh' ? 'zh-CN' : 'en-US',
    full
      ? { dateStyle: 'medium', timeStyle: 'short' }
      : {
          month: 'short',
          day: 'numeric',
          ...(new Date(iso).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
        },
  ).format(new Date(iso));
}

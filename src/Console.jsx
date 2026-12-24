import React, { useEffect, useRef, useState } from 'react';
import {
  House,
  Users,
  MessageSquare,
  ClipboardCheck,
  Layers,
  Settings,
  Palette,
  CircleArrowUp,
  MailPlus,
  LogOut,
  Menu,
  X,
  ExternalLink,
  Globe,
  ChevronDown,
  ShieldCheck,
  ArrowLeft,
} from 'lucide-react';
import { useForum, SiteIcon, api, useAction, ErrorNote, Language } from './ui';
import { Auth } from './Auth';
import { AvatarButton } from './AvatarEditor';
import { General, Categories, Users as People } from './Settings';
import { Invitations } from './Invitations';
import { Appearance } from './Appearance';
import { Moderators } from './Moderators';
import { Moderation } from './Moderation';
import { Review } from './Review';
import { Overview } from './Overview';
import { Upgrade } from './Upgrade';
import './console.css';

const sections = [
  [null, [['overview', House, 'Overview', '概览', Overview]]],
  [
    ['Community', '社区管理'],
    [
      ['discussions', MessageSquare, 'Discussions', '主题管理', Moderation],
      ['review', ClipboardCheck, 'Review queue', '内容审核', Review],
      ['categories', Layers, 'Categories', '版块管理', Categories],
      ['users', Users, 'Users', '用户管理', People],
      ['moderators', ShieldCheck, 'Moderators', '版主与权限', Moderators],
      ['invites', MailPlus, 'Invitations', '邀请管理', Invitations],
    ],
  ],
  [
    ['Configuration', '站点设置'],
    [
      ['general', Settings, 'General', '基本设置', General],
      ['appearance', Palette, 'Appearance', '外观', Appearance],
      ['upgrade', CircleArrowUp, 'Upgrade guide', '升级指南', Upgrade],
    ],
  ],
];
function sectionsFor(user, moderation = []) {
  if (user?.role === 'admin') return sections;
  if (!user || !moderation.length) return [];
  const delegate = moderation.some((g) => g.permissions.includes('delegate'));
  return sections
    .map(([title, items]) => [
      title,
      items.filter(([key]) => key === 'discussions' || (delegate && key === 'moderators')),
    ])
    .filter(([, items]) => items.length);
}
const urlFor = (key) => (key === 'overview' ? '/console' : '/console/' + key);

function Navigation({ selected, close }) {
  const {
    t,
    state: { site, user, moderation },
    setState,
    navigate,
  } = useForum();
  const { run, busy, error } = useAction();
  function signOut() {
    run(async () => {
      const result = await api('logout', 'POST');
      setState(result);
      navigate('/#/', true);
    });
  }
  const name = site.name === 'OsWiiGo Forum' ? 'OsWiiGo' : site.name;
  return (
    <div className="console-side">
      <div className="console-identity">
        <a href="/console" title={name} onClick={close}>
          <SiteIcon src={site.logoUrl || '/favicon.svg'} size={31} />
          <span>{name}</span>
        </a>
        {close && (
          <button className="icon" aria-label={t('Close menu', '关闭菜单')} onClick={close}>
            <X size={20} />
          </button>
        )}
      </div>
      <nav aria-label={t('Administration', '管理后台')}>
        {sectionsFor(user, moderation).map(([title, items]) => (
          <div key={items[0][0]}>
            {title && <h2>{t(...title)}</h2>}
            {items.map(([key, Icon, en, zh]) => (
              <a
                key={key}
                href={urlFor(key)}
                aria-current={selected === key ? 'page' : undefined}
                onClick={close}
              >
                <Icon size={19} aria-hidden />
                {t(en, zh)}
              </a>
            ))}
          </div>
        ))}
      </nav>
      <div className="console-operator">
        <AvatarButton onOpen={close} />
        <div>
          <strong title={user.name}>{user.name}</strong>
          <small>{user.role === 'admin' ? t('Administrator', '管理员') : t('Moderator', '版主')}</small>
        </div>
        <button
          className="icon"
          disabled={busy}
          onClick={signOut}
          aria-label={t('Sign out', '退出登录')}
          title={t('Sign out', '退出登录')}
        >
          <LogOut size={20} />
        </button>
        <ErrorNote error={error} />
      </div>
    </div>
  );
}

function Drawer({ selected, close }) {
  const ref = useRef();
  const { t } = useForum();
  useEffect(() => {
    const panel = ref.current;
    const desktop = matchMedia('(min-width:961px)');
    panel.showModal();
    desktop.addEventListener('change', close);
    return () => {
      desktop.removeEventListener('change', close);
      panel.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="console-drawer"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
      aria-label={t('Administration', '管理后台')}
    >
      <Navigation selected={selected} close={close} />
    </dialog>
  );
}

function ConsoleHeader({ open }) {
  const { t, lang, setLang, multilingual, savingLanguage } = useForum();
  return (
    <header className="console-header">
      <button
        className="icon console-menu"
        onClick={open}
        aria-label={t('Open menu', '打开菜单')}
        aria-haspopup="dialog"
      >
        <Menu size={22} />
      </button>
      <strong>{t('Administration', '管理后台')}</strong>
      <a className="outline view-forum" href="/#/">
        <ExternalLink size={17} />
        {t('View forum', '查看论坛')}
      </a>
      {multilingual && (
        <label className="console-lang">
          <Globe size={18} aria-hidden />
          <span>{t('English', '简体中文')}</span>
          <ChevronDown size={15} aria-hidden />
          <select
            disabled={savingLanguage}
            aria-label={t('Language', '界面语言')}
            value={lang}
            onChange={(e) => setLang(e.target.value)}
          >
            <option value="en">English</option>
            <option value="zh">简体中文</option>
          </select>
        </label>
      )}
    </header>
  );
}

function Gate() {
  const {
    state: { user, site },
    t,
    modal,
    login,
  } = useForum();
  return (
    <div className="console-gate" data-theme="ocean">
      <main className="console-gate-body" aria-labelledby="gate-title">
        <div className="gate-header">
          <div className="gate-brand" title={site.name}>
            <SiteIcon src={site.logoUrl || '/favicon.svg'} size={30} />
            <span>{site.name}</span>
          </div>
          <Language />
        </div>
        <h1 className="gate-title" id="gate-title">
          <ShieldCheck aria-hidden strokeWidth={2.1} />
          {t('Administration', '管理后台')}
        </h1>
        <p>
          {user
            ? t('This account does not have administrator access.', '当前账号没有管理员权限。')
            : t('Sign in with your administrator account.', '请使用管理员账号登录。')}
        </p>
        {!user && (
          <button className="primary" onClick={login}>
            {t('Sign in', '登录')}
          </button>
        )}
        <a className={user ? 'primary' : 'link'} href="/#/">
          <ArrowLeft size={17} aria-hidden />
          {t('Back to forum', '返回论坛')}
        </a>
      </main>
      {!user && ['login', 'register'].includes(modal) && <Auth key={modal} mode={modal} />}
    </div>
  );
}

export default function Console() {
  const {
    id,
    navigate,
    state: { user, site, moderation },
    t,
    consoleQuery,
    lang,
    refresh,
  } = useForum();
  const [drawer, open] = useState(false);
  const main = useRef(null);
  const pages = sectionsFor(user, moderation).flatMap(([, items]) => items);
  const [section, , en, zh, Panel] = pages.find(([key]) => key === id) || pages[0] || [];
  useEffect(() => {
    if (section && section !== id) navigate(urlFor(section), true);
  }, [section, id, navigate]);
  const title = t(en, zh);
  useEffect(() => {
    open(false);
    if (!main.current) return;
    window.scrollTo(0, 0);
    main.current.focus({ preventScroll: true });
  }, [section, consoleQuery, user?.id]);
  useEffect(() => {
    document.title = [title, t('Administration', '管理后台'), site.name].filter(Boolean).join(' · ');
  }, [title, site.name, user?.role, lang]);
  useEffect(() => {
    // An administrator may have signed out in another tab.
    const recheck = () => {
      if (!document.hidden) refresh().catch(() => {});
    };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, []);
  if (!section) return <Gate />;
  return (
    <div className="console-app" data-theme="ocean">
      <aside className="console-rail">
        <Navigation selected={section} />
      </aside>
      {drawer && <Drawer selected={section} close={() => open(false)} />}
      <div className="console-body">
        <ConsoleHeader open={() => open(true)} />
        <main
          className="console-page"
          ref={main}
          tabIndex={-1}
          aria-label={title}
          key={section + consoleQuery}
          data-page={section}
        >
          {Panel === Overview || Panel === Appearance || Panel === Upgrade ? (
            <Panel />
          ) : (
            <>
              <h1 className="console-title">{title}</h1>
              {Panel === Moderation || Panel === Moderators || Panel === Review ? (
                <Panel />
              ) : (
                <section className="console-surface console-detail">
                  <Panel />
                </section>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

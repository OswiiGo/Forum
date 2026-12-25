import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowUp,
  ArrowUpRight,
  House,
  NotebookText,
  Search,
  MessageCircle,
  UserRound,
  Users,
  Bookmark,
  Settings,
  Menu,
  LogOut,
  X,
  Plus,
  ChevronDown,
  Camera,
  UserPlus,
} from 'lucide-react';
import {
  ForumContext,
  readVisitorLanguage,
  saveVisitorLanguage,
  useForum,
  SiteIcon,
  Brand,
  Language,
  Avatar,
  Dot,
  Loading,
  api,
  ErrorNote,
  useAction,
  Member,
} from './ui';
import { Setup } from './Setup';
import { Auth } from './Auth';
import { AvatarEditor } from './AvatarEditor';
import { Topics, Thread, Composer } from './Discussions';
import { HomeFeed, Profile } from './Social';
import { accessKey } from './moderatorAccess';
import { Membership } from './Membership';

import './style.css';

const Console = React.lazy(() => import('./Console'));

function Sidebar({ close }) {
  const {
    t,
    state: { user, categories, site, moderation },
    setModal,
    path,
    id,
    newTopic,
    login,
  } = useForum();
  const items = [
    ['', House, t('Home', '首页')],
    ['discussions', MessageCircle, t('All discussions', '全部讨论')],
    ...(user ? [['profile', UserRound, t('My profile', '个人主页')]] : []),
    ['mine', NotebookText, t('My topics', '我的主题')],
    ['saved', Bookmark, t('Saved', '我的收藏')],
    ['membership', Users, t('Membership', '会员中心')],
  ];
  return (
    <nav className="side" onClick={close}>
      {user?.role !== 'admin' && (
        <button className="primary" onClick={newTopic}>
          <Plus size={21} />
          {t('New topic', '发布主题')}
        </button>
      )}
      {items.map(([key, Icon, label]) => (
        <a
          key={key}
          href={key === 'profile' ? '#/profile/' + user.id : '#/' + key}
          className={
            (
              key === 'profile'
                ? path === 'profile' && user.id === Number(id)
                : path === key || (!key && path === 'following')
            )
              ? 'selected'
              : ''
          }
          onClick={(e) => {
            if (!user && ['mine', 'saved'].includes(key)) {
              e.preventDefault();
              login();
            }
          }}
        >
          <Icon size={20} />
          {label}
        </a>
      ))}
      {!user && site.registrationOpen && (
        <button className="link mobile-register" onClick={() => setModal('register')}>
          <UserPlus size={20} />
          {t('Register', '注册')}
        </button>
      )}
      <h3>{t('Categories', '版块')}</h3>
      {categories.map((c) => (
        <a
          href={'#/category/' + c.id}
          key={c.id}
          className={path === 'category' && +id === c.id ? 'selected' : ''}
        >
          <Dot color={c.color} />
          {c.name}
        </a>
      ))}
      {(user?.role === 'admin' || !!moderation?.length) && (
        <>
          <hr />
          <a href="/console">
            <Settings size={20} />
            {t('Administration', '管理后台')}
          </a>
        </>
      )}
    </nav>
  );
}
function About() {
  const {
    t,
    state: { site, stats },
  } = useForum();
  return (
    <aside className="about">
      <section>
        <h2>{site.name}</h2>
        <p>{site.description}</p>
        <div>
          <Users size={19} />
          <b>{stats.users}</b>
          {t(stats.users === 1 ? 'member' : 'members', '位用户')}
        </div>
        <div>
          <MessageCircle size={19} />
          <b>{stats.topics}</b>
          {t(stats.topics === 1 ? 'topic' : 'topics', '个主题')}
        </div>
        <svg aria-hidden="true" viewBox="0 0 245 112" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M-5 70C44 36 74 111 138 36Q180 -12 226 18Q186 9 174 44Q171 53 184 60M-5 88Q39 61 86 73T176 36M-5 106Q56 79 99 89C166 105 201 44 250 59M-5 120Q54 93 112 105T250 74M92 75C162 83 163 46 203 55" />
        </svg>
      </section>
    </aside>
  );
}
function ForumFooter() {
  const {
    t,
    state: { user, site },
  } = useForum();
  function top() {
    document.querySelector('header .brand')?.focus({ preventScroll: true });
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
  return (
    <footer className="forum-footer">
      <div className="wrap footer-inner">
        <div className="footer-identity">
          <a href="#/" aria-label={site.name} className="footer-icon">
            <SiteIcon src={site.logoUrl} size={32} />
          </a>
          {site.name === 'OswiiGo Forum' ? (
            <a
              className="footer-signature"
              href="https://oswiigo.com/"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>{t('Powered by', '论坛技术支持')}</span>
              <strong className="footer-title">
                OswiiGo Forum <ArrowUpRight aria-hidden size={15} />
              </strong>
            </a>
          ) : (
            <div>
              <a href="#/" className="footer-title">
                {site.name}
              </a>
              <a
                className="forum-credit"
                href="https://oswiigo.com/"
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('Powered by OswiiGo Forum', '由 OswiiGo Forum 提供支持')}{' '}
                <ArrowUpRight aria-hidden size={14} />
              </a>
            </div>
          )}
        </div>
        <nav aria-label={t('Footer', '页脚导航')}>
          <a href="#/discussions">{t('Discussions', '全部讨论')}</a>
          {user && <a href="#/saved">{t('Saved', '我的收藏')}</a>}
          <a href="#/membership">{t('Membership', '会员中心')}</a>
        </nav>
        <button className="to-top" type="button" onClick={top} aria-label={t('Back to top', '返回顶部')}>
          <ArrowUp size={18} />
          <span>{t('Back to top', '返回顶部')}</span>
        </button>
      </div>
    </footer>
  );
}

export function ForumShell({ preview = false }) {
  const {
    t,
    path,
    id,
    profileView,
    state,
    setModal,
    setState,
    modal,
    invitation,
    dismissInvite,
    login,
    search,
  } = useForum();
  const [nav, setNav] = useState(false),
    [menu, setMenu] = useState(false),
    [submission, setSubmission] = useState(0),
    { run, error } = useAction();
  const { site, user } = state;
  useEffect(() => {
    if (preview) return;
    setNav(false);
    setMenu(false);
    if (!invitation) setModal('');
    window.scrollTo(0, 0);
  }, [path, id, search, profileView]);
  useEffect(() => {
    if (!preview && invitation && !user && site.registrationOpen) setModal('register');
  }, [invitation]);
  useEffect(() => {
    if (preview) return;
    function esc(e) {
      if (e.key === 'Escape') {
        setNav(false);
        setMenu(false);
      }
    }
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  return (
    <>
      <header>
        <div className="wrap top">
          <button
            className="icon hamburger"
            aria-label={t('Menu', '菜单')}
            aria-expanded={nav}
            onClick={() => setNav(!nav)}
          >
            {nav ? <X /> : <Menu />}
          </button>
          <Brand name={site.name} logoUrl={site.logoUrl} />
          <form
            key={search}
            className="search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              const q = e.currentTarget.q.value.trim();
              location.hash = q ? '/search?q=' + encodeURIComponent(q) : '/';
            }}
          >
            <Search size={19} />
            <input
              type="search"
              name="q"
              defaultValue={search}
              placeholder={t('Search topics', '搜索主题')}
              aria-label={t('Search topics', '搜索主题')}
              maxLength="120"
            />
          </form>
          <div className="account">
            <Language />
            {user ? (
              <>
                <button
                  className="plain"
                  aria-expanded={menu}
                  aria-label={t('Account', '账号菜单')}
                  onClick={() => setMenu(!menu)}
                >
                  <Avatar person={user} />
                  <ChevronDown size={15} />
                </button>
                {menu && (
                  <>
                    <button
                      className="dismiss"
                      aria-label={t('Close', '关闭')}
                      onClick={() => setMenu(false)}
                    />
                    <div className="popover">
                      <a
                        href={'#/profile/' + user.id}
                        className="account-profile"
                        onClick={() => setMenu(false)}
                      >
                        <Member person={user} />
                        <small>{t('View profile', '查看主页')}</small>
                      </a>
                      <button
                        type="button"
                        className="plain account-avatar"
                        aria-haspopup="dialog"
                        onClick={() => {
                          setMenu(false);
                          setModal('avatar');
                        }}
                      >
                        <Camera size={17} aria-hidden />
                        {t('Edit avatar', '编辑头像')}
                      </button>
                      <button
                        className="plain account-exit"
                        onClick={() =>
                          run(async () => {
                            const next = await api('logout', 'POST');
                            setState(next);
                            location.hash = '/';
                            setMenu(false);
                          })
                        }
                      >
                        <LogOut size={17} />
                        {t('Sign out', '退出登录')}
                      </button>
                      <ErrorNote error={error} />
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                <button className="plain" onClick={login}>
                  {t('Sign in', '登录')}
                </button>
                {site.registrationOpen && (
                  <button className="primary" onClick={() => setModal('register')}>
                    {t('Register', '注册')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </header>
      <div className={'wrap layout' + (nav ? ' nav-open' : '')}>
        <Sidebar close={() => setNav(false)} />
        <main key={JSON.stringify([path, id, profileView, search, accessKey(state)])}>
          {invitation && (user || !site.registrationOpen) && (
            <div className="note invitation-note" role="status">
              <span>
                {user
                  ? t(
                      'You are already signed in. Invitations are for new accounts.',
                      '你已登录，邀请链接仅供新用户注册。',
                    )
                  : t('Registration is currently closed.', '站点已关闭注册。')}
              </span>
              <button className="icon" aria-label={t('Dismiss', '知道了')} onClick={dismissInvite}>
                <X size={18} />
              </button>
            </div>
          )}
          {path === '' || path === 'following' ? (
            <HomeFeed />
          ) : path === 'profile' && /^\d+$/.test(id) ? (
            <Profile />
          ) : path === 'membership' ? (
            <Membership />
          ) : path === 'topic' && /^\d+$/.test(id) ? (
            <Thread />
          ) : (
            <Topics key={submission} />
          )}
        </main>
        <About />
      </div>
      <ForumFooter />
      {['login', 'register'].includes(modal) && <Auth key={modal} mode={modal} />}
      {modal === 'new' && user && user.role !== 'admin' && <Composer onQueued={setSubmission} />}
    </>
  );
}
// Keep invitation secrets out of network requests, navigation history and storage.
function readLocation() {
  const hash = location.hash;
  const legacy = /^#\/settings(?:\/([a-z]+))?\/?$/.exec(hash);
  if (legacy) {
    const section = legacy[1] === 'site' ? 'general' : legacy[1];
    history.replaceState(null, '', '/console' + (section ? '/' + section : ''));
  }
  const match = /^\/console(?:\/([a-z]+))?\/?$/.exec(location.pathname);
  if (match && !hash.startsWith('#/invite/'))
    return { hash: '', consolePage: match[1] || 'overview', query: location.search, invitation: null };
  if (!hash.startsWith('#/invite/')) return { hash, invitation: null };
  history.replaceState(null, '', '/#/');
  const code = hash.slice('#/invite/'.length);
  return { hash: '#/', invitation: { code: /^[A-Za-z0-9_-]{32}$/.test(code) ? code : '' } };
}

// Refresh moderator grants and membership access while keeping the current route.
function useAccessRefresh(state, setState) {
  useEffect(() => {
    if (!state?.installed) return;
    const delay = 75_000;
    let last = Date.now(),
      timer,
      stopped = false;
    const schedule = () => {
      clearTimeout(timer);
      if (!stopped && !document.hidden) timer = setTimeout(update, Math.max(0, last + delay - Date.now()));
    };
    async function update() {
      if (document.hidden || stopped) return;
      last = Date.now();
      try {
        const next = await api('state');
        if (!stopped)
          setState((current) => {
            if (current.user?.id !== state.user?.id) return current;
            if (
              next.user?.id !== current.user?.id ||
              next.user?.role !== current.user?.role ||
              next.user?.language !== current.user?.language ||
              next.site.language !== current.site.language ||
              next.site.multilingual !== current.site.multilingual
            )
              return next;
            if (current.user?.membership?.expiresAt !== next.user?.membership?.expiresAt) return next;
            return JSON.stringify(current.moderation) === JSON.stringify(next.moderation)
              ? current
              : { ...current, moderation: next.moderation };
          });
      } catch {
        /* Keep the current view and retry on the next visible interval. */
      }
      schedule();
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [
    state?.installed,
    state?.user?.id,
    state?.user?.language,
    state?.site?.language,
    state?.site?.multilingual,
    setState,
  ]);
}

function App() {
  const [state, setState] = useState(),
    [error, setError] = useState(),
    [modal, showModal] = useState(''),
    [{ hash, invitation, consolePage, query: consoleQuery }, setRoute] = useState(readLocation);
  useAccessRefresh(state, setState);
  const dismissInvite = () => setRoute((current) => ({ ...current, invitation: null }));
  function setModal(next) {
    if (invitation && next !== 'register') dismissInvite();
    showModal(next);
  }
  const [wizardLanguage, setWizardLanguage] = useState('en');
  const [guestLanguage, setGuestLanguage] = useState(readVisitorLanguage);
  const [savingLanguage, setSavingLanguage] = useState(false);
  const multilingual = state?.site?.multilingual !== false;
  const personal = state?.user ? state.user.language : guestLanguage;
  const lang = !state?.installed ? wizardLanguage : (multilingual && personal) || state.site.language || 'en';
  const t = (en, zh) => (lang === 'zh' ? zh : en);
  async function setLang(next) {
    if (!multilingual || savingLanguage) return;
    if (!state?.installed) return setWizardLanguage(next);
    if (!state.user) {
      setGuestLanguage(next);
      saveVisitorLanguage(next);
      return;
    }
    const id = state.user.id;
    setSavingLanguage(true);
    try {
      const saved = await api('me/language', 'PUT', { language: next });
      setState((current) =>
        current?.user?.id === id
          ? { ...current, user: { ...current.user, language: saved.language } }
          : current,
      );
    } catch (e) {
      if (e.error === 'language_locked') await refresh().catch(() => {});
      else alert(t('Unable to save your language. Please try again.', '暂时无法保存个人语言，请重试。'));
    } finally {
      setSavingLanguage(false);
    }
  }
  const refresh = async () => {
    setState(await api('state'));
  };
  const navigate = React.useCallback((target, replace = false) => {
    const url = new URL(target, location.origin);
    if (url.origin !== location.origin) return;
    history[replace ? 'replaceState' : 'pushState'](null, '', url);
    showModal('');
    setRoute(readLocation());
  }, []);
  useEffect(() => {
    refresh().catch(setError);
    const onChange = () => {
      showModal('');
      setRoute(readLocation());
    };
    function go(e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target.closest?.('a[href]');
      if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
      const isConsole = /^\/console(?:\/|$)/;
      if (!(isConsole.test(a.pathname) || (isConsole.test(location.pathname) && a.pathname === '/'))) return;
      e.preventDefault();
      navigate(a.href);
    }
    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);
    document.addEventListener('click', go);
    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
      document.removeEventListener('click', go);
    };
  }, [navigate]);
  const [route, query] = hash.slice(2).split('?'),
    [path, id = '', profileView = ''] = consolePage ? ['console', consolePage] : route.split('/');
  const search = new URLSearchParams(query).get('q') || '';
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    document.documentElement.dataset.theme = consolePage ? 'ocean' : state?.site?.theme || 'ocean';
    document.title =
      (consolePage ? t('Administration', '管理后台') + ' · ' : '') + (state?.site?.name || 'OswiiGo Forum');
  }, [state?.site?.name, state?.site?.theme, lang, consolePage]);
  useEffect(() => {
    const icon = document.querySelector('link[rel="icon"]');
    const logo = state?.site?.logoUrl;
    if (logo) icon.removeAttribute('type');
    else icon.type = 'image/svg+xml';
    icon.href = logo || '/favicon.svg';
  }, [state?.site?.logoUrl]);
  const login = () => setModal('login');
  const newTopic = () => {
    if (state.user?.role !== 'admin') setModal(state.user ? 'new' : 'login');
  };
  return (
    <ForumContext.Provider
      value={{
        state,
        setState,
        t,
        lang,
        setLang,
        multilingual,
        guestLanguage: !state?.user && multilingual ? guestLanguage : null,
        savingLanguage,
        refresh,
        modal,
        setModal,
        invitation,
        dismissInvite,
        path,
        id,
        profileView,
        replyRequested: new URLSearchParams(query).get('reply') === '1',
        search,
        login,
        newTopic,
        navigate,
        consoleQuery,
      }}
    >
      {!state ? (
        <div className="welcome">
          {error && location.pathname === '/install.html' ? (
            <section className="setup" role="alert">
              <h1>Check your server</h1>
              <p>Start the Go service with <code>./start.sh</code>. Check that the proxy forwards both
                <code> /install.html</code> and <code>/api/</code> to this service.</p>
              <button className="primary" onClick={() => location.reload()}>Check again</button>
            </section>
          ) : (
            <Loading error={error} />
          )}
        </div>
      ) : !state.installed ? (
        <Setup />
      ) : consolePage ? (
        <React.Suspense
          fallback={
            <div className="welcome">
              <Loading />
            </div>
          }
        >
          <Console />
        </React.Suspense>
      ) : (
        <ForumShell />
      )}
      {modal === 'avatar' && state?.user && <AvatarEditor key={state.user.id} />}
    </ForumContext.Provider>
  );
}
createRoot(document.getElementById('root')).render(<App />);

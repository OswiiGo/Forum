import React, { useEffect, useState, useRef } from 'react';
import { ArrowRight, RefreshCw, Volume2, UserRoundX } from 'lucide-react';
import { useForum, api, Credentials, ErrorNote, Language, Modal, SiteIcon, useLoad } from './ui';
import './auth.css';

function InviteField() {
  const { t, invitation } = useForum();
  return (
    <div className="invite-field">
      <label htmlFor="invite-code">{t('Invitation code', '邀请码')}</label>
      <input
        name="inviteCode"
        id="invite-code"
        required
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        defaultValue={invitation?.code || ''}
        maxLength={64}
        aria-describedby="invite-note"
        placeholder={t('Paste your invitation code', '请粘贴邀请码')}
      />
      <small id="invite-note">
        {invitation?.code
          ? t('This code expires when you finish registration.', '注册完成后，此邀请码将自动失效。')
          : invitation
            ? t('This link is incomplete. Enter a valid code.', '邀请链接不完整，请填写有效的邀请码。')
            : t('Ask a forum administrator for a single-use code.', '请向论坛管理员获取一次性邀请码。')}
      </small>
    </div>
  );
}

function CodeField({ challenge, expired, failed, refresh, busy }) {
  const { t } = useForum();
  const label = t('Get a new code', '换一张验证码');
  const ready = challenge && !expired;
  return (
    <div className="auth-code">
      <label htmlFor="verification-code">{t('Verification code', '验证码')}</label>
      <div className="code-controls">
        <div className="code-image">
          {ready ? (
            <img
              src={challenge.image}
              alt={t('Five digits. An audio option follows.', '五位数字验证码，下方可使用音频。')}
            />
          ) : (
            <span role="status">
              {expired
                ? t('Expired', '已过期')
                : failed
                  ? t('Unavailable', '暂不可用')
                  : t('Loading…', '加载中…')}
            </span>
          )}
        </div>
        <button
          type="button"
          className="icon"
          aria-label={label}
          title={label}
          disabled={busy || (!challenge && !failed)}
          onClick={refresh}
        >
          <RefreshCw size={18} aria-hidden />
        </button>
        <input
          id="verification-code"
          key={challenge?.id || 'loading'}
          type="text"
          name="captcha"
          autoComplete="off"
          spellCheck={false}
          inputMode="numeric"
          pattern="[0-9]{5}"
          title={t('Enter five digits', '请输入五位数字')}
          maxLength={5}
          required
          disabled={!ready}
          placeholder={t('5 digits', '5 位数字')}
        />
      </div>
      {expired && (
        <small role="status">
          {t('The code expired. Get a new one to continue.', '验证码已过期，请点击刷新按钮更换。')}
        </small>
      )}
      {ready && (
        <details className="code-audio">
          <summary>
            <Volume2 size={16} aria-hidden />
            {t('Use audio code', '使用音频验证码')}
          </summary>
          <small id="audio-hint">
            {t(
              'Enter the five digits you hear in English, in order.',
              '按顺序输入英语播报的五位数字。',
            )}
          </small>
          <audio
            controls
            key={challenge.id}
            src={challenge.audio}
            preload="metadata"
            aria-label={t('Audio verification code', '音频验证码')}
            aria-describedby="audio-hint"
          />
        </details>
      )}
    </div>
  );
}

function AuthForm({ mode, title }) {
  const create = mode === 'register';
  const { t, state, setState, setModal, guestLanguage } = useForum();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState();
  const [wait, setWait] = useState(0);
  const blocked = wait > 0;
  const { data: challenge, error: challengeError } = useLoad(blocked ? null : 'auth/challenge', attempt);
  const locked = useRef(false);
  const form = useRef(null);
  const focusCode = useRef(false);
  useEffect(() => {
    if (!challenge) return;
    setExpired(false);
    if (focusCode.current) {
      focusCode.current = false;
      form.current.elements.captcha.focus();
    }
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, challenge.expiresAt - (challenge.serverTime ?? Date.now())),
    );
    return () => clearTimeout(timer);
  }, [challenge]);
  useEffect(() => {
    if (!blocked) return;
    const until = Date.now() + wait * 1000;
    const timer = setInterval(() => setWait(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [blocked]);
  function limit(e) {
    if (e?.status !== 429 || e.retryAfter <= 0) return false;
    setError(undefined);
    setWait(Math.ceil(e.retryAfter));
    setAttempt((n) => n + 1);
    return true;
  }
  useEffect(() => {
    limit(challengeError);
  }, [challengeError]);

  function resetCode(focus = false) {
    focusCode.current = focus;
    setExpired(false);
    setAttempt((n) => n + 1);
  }
  async function submit(event) {
    event.preventDefault();
    if (!challenge || locked.current || blocked || expired) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (create && guestLanguage) data.language = guestLanguage;
    locked.current = true;
    setBusy(true);
    setError(undefined);
    try {
      setState(await api(mode, 'POST', { ...data, captchaId: challenge.id }));
      setModal('');
    } catch (e) {
      if (!limit(e)) {
        setError(e);
        // The server consumes a challenge on every attempt, including an incorrect password.
        resetCode(['captcha_invalid', 'captcha_required'].includes(e.error));
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const authError =
    error &&
    (['captcha_invalid', 'captcha_required'].includes(error.error)
      ? t('Incorrect or expired code. Enter the new code.', '验证码错误或已过期，请输入新验证码。')
      : error.status === 429
        ? t('Too many attempts. Please try again later.', '尝试次数过多，请稍后再试。')
        : error.error
          ? error
          : t('Could not reach the forum. Please try again.', '暂时无法连接论坛，请重试。'));

  return (
    <form ref={form} method="post" onSubmit={submit} aria-busy={busy}>
      {create && state.site.registrationMode === 'invite' && <InviteField />}
      <Credentials create={create} allowReveal />
      {blocked ? (
        <div className="auth-wait">
          <strong role="alert">{t('Too many attempts.', '尝试次数过多。')}</strong>
          <span role="timer">{t('Try again in ' + wait + ' s.', wait + ' 秒后可以重试。')}</span>
        </div>
      ) : (
        <>
          <CodeField
            challenge={challenge}
            expired={expired}
            failed={challengeError}
            busy={busy}
            refresh={() => resetCode(true)}
          />
          <ErrorNote
            error={
              challengeError
                ? t(
                    'Could not load the verification code. Use the refresh button to retry.',
                    '无法加载验证码，请点击刷新按钮重试。',
                  )
                : authError
            }
          />
        </>
      )}
      <button className="primary auth-submit" disabled={busy || blocked || expired || !challenge}>
        {busy ? t('Please wait…', '请稍候…') : title}
        <ArrowRight size={18} aria-hidden />
      </button>
      {state.site.registrationOpen && (
        <div className="auth-switch">
          <span>
            {create ? t('Already have an account?', '已有账号？') : t('New to the forum?', '还没有账号？')}
          </span>
          <button
            type="button"
            disabled={busy}
            className="link"
            onClick={() => setModal(create ? 'login' : 'register')}
          >
            {create ? t('Sign in', '登录') : t('Create account', '注册账号')}
          </button>
        </div>
      )}
    </form>
  );
}

export function Auth({ mode }) {
  const {
    t,
    state: { site },
    setModal,
  } = useForum();
  const closed = mode === 'register' && !site.registrationOpen;
  const title = closed
    ? t('Registration is closed', '注册已关闭')
    : mode === 'register'
      ? t('Create account', '创建账号')
      : t('Sign in', '登录');
  const identity = (
    <>
      <span className="auth-brand">
        <SiteIcon src={site.logoUrl} size={25} />
        <span>{site.name}</span>
      </span>
      <Language />
    </>
  );
  return (
    <Modal
      title={title}
      className="auth-dialog"
      heading={identity}
      close={() => setModal('')}
      initialFocus="input:not([disabled])"
    >
      <h2 className={closed ? 'auth-closed' : undefined}>
        {closed && <UserRoundX aria-hidden size="1.1em" />}
        {title}
      </h2>
      {closed ? (
        <>
          <p className="auth-copy">{t('Existing members can still sign in.', '现有用户仍可登录。')}</p>
          <button className="primary auth-submit" onClick={() => setModal('login')}>
            {t('Sign in', '登录')} <ArrowRight aria-hidden size={18} />
          </button>
        </>
      ) : (
        <AuthForm mode={mode} title={title} />
      )}
    </Modal>
  );
}

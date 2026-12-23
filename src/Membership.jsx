import React from 'react';
import { ArrowRight, Gem, RotateCw } from 'lucide-react';
import { date, ErrorNote, useAction, useForum } from './ui';

export function Membership() {
  const {
    t,
    lang,
    state: { user },
    login,
    refresh,
  } = useForum();
  const { run, busy, error } = useAction();
  const membership = user?.membership;
  const administrator = user?.role === 'admin';
  return (
    <>
      <div className="bar">
        <h1>{t('Membership', '会员中心')}</h1>
        {user && !administrator && (
          <button className="outline" onClick={() => run(refresh)} disabled={busy}>
            <RotateCw size={16} aria-hidden />
            {t('Refresh', '刷新')}
          </button>
        )}
      </div>
      <ErrorNote error={error} />
      <section className="supporter">
        <div className="line">
          <Gem size={25} aria-hidden />
          <h2>Supporter</h2>
        </div>
        {administrator ? (
          <>
            <p>
              {t(
                'Grant, extend or revoke access in Users. To limit a discussion to members, edit the topic and turn on Members only.',
                '在用户管理中授予、延长或撤销会员资格。编辑主题时开启「会员专属」即可限制阅读范围。',
              )}
            </p>
            <a className="primary" href="/console/users">
              {t('Manage users', '管理用户')} <ArrowRight size={16} aria-hidden />
            </a>
          </>
        ) : (
          <>
            <p>
              {t(
                'Supporters have a profile badge and can join members-only discussions.',
                'Supporter 会员拥有专属徽章，可阅读并参与会员专属讨论。',
              )}
            </p>
            {!user ? (
              <button className="primary" onClick={login}>
                {t('Sign in to check access', '登录查看会员状态')}
              </button>
            ) : membership ? (
              <>
                <p role="status">
                  {t('Active until ', '有效期至 ')}
                  <time dateTime={membership.expiresAt}>{date(membership.expiresAt, lang, true)}</time>
                </p>
                <a className="primary" href="#/discussions">
                  {t('Browse discussions', '浏览讨论')} <ArrowRight size={16} aria-hidden />
                </a>
              </>
            ) : (
              <p role="status">
                {t(
                  'You do not have an active membership. Ask a forum administrator for access.',
                  '你当前没有有效的会员资格。请联系论坛管理员开通。',
                )}
              </p>
            )}
          </>
        )}
      </section>
    </>
  );
}

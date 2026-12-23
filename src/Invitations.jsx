import React, { useState, useEffect, useRef } from 'react';
import { Check, Copy, Plus, Ticket, RefreshCw } from 'lucide-react';
import { useForum, api, useLoad, useAction, ErrorNote, Loading, Modal, Pager, date } from './ui';

const statusText = {
  active: ['Available', '可使用'],
  revoked: ['Revoked', '已撤销'],
  used: ['Used', '已使用'],
  expired: ['Expired', '已过期'],
};

function CopyField({ label, value, field }) {
  const { t } = useForum();
  const input = useRef();
  const [copied, setCopied] = useState(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      input.current.focus();
      input.current.select();
      setCopied(false);
    }
  }
  return (
    <div className="invite-copy">
      <label htmlFor={'invite-' + field}>{label}</label>
      <div className="invite-value">
        <input
          ref={input}
          id={'invite-' + field}
          data-testid={'invite-' + field}
          readOnly
          value={value}
          autoComplete="off"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button
          type="button"
          className="outline"
          data-testid={'copy-invite-' + field}
          aria-label={field === 'code' ? t('Copy code', '复制邀请码') : t('Copy link', '复制邀请链接')}
          onClick={copy}
        >
          {copied ? <Check size={17} /> : <Copy size={17} />}
          <span aria-live="polite">{copied ? t('Copied', '已复制') : t('Copy', '复制')}</span>
        </button>
      </div>
      {copied === false && (
        <small role="status">{t('Select and copy the highlighted text.', '请手动复制所选内容。')}</small>
      )}
    </div>
  );
}

function NewInvite({ created, close }) {
  const { t, lang } = useForum();
  const link = location.origin + '/#/invite/' + encodeURIComponent(created.code);
  return (
    <Modal title={t('Invitation created', '邀请已创建')} close={close}>
      <p>
        {t(
          'Save the link or code before closing. It can only be viewed here and used once.',
          '请在关闭前复制链接或邀请码。关闭后将无法再次查看，每份邀请仅可使用一次。',
        )}
      </p>
      <CopyField label={t('Invitation link', '邀请链接')} value={link} field="link" />
      <CopyField label={t('Invitation code', '邀请码')} value={created.code} field="code" />
      <small>
        {t('Expires ', '有效期至 ')}
        {date(created.invite.expiresAt, lang, true)}
      </small>
      <div className="actions invite-done">
        <button className="primary" onClick={close}>
          {t('Done', '完成')}
        </button>
      </div>
    </Modal>
  );
}

export function Invitations() {
  const {
    t,
    lang,
    state: { site },
  } = useForum();
  const [page, setPage] = useState(1);
  const { data, reload, error: loadError } = useLoad(page === 1 ? 'invites' : 'invites?page=' + page);
  const { busy, run, error } = useAction();
  const [created, setCreated] = useState(null);
  const [revoked, setRevoked] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);
  function create(e) {
    e.preventDefault();
    const expiresInDays = Number(e.currentTarget.elements.expiresInDays.value);
    setRevoked(false);
    run(async () => {
      setCreated(await api('invites', 'POST', { expiresInDays }));
      setPage(1);
      reload();
    });
  }
  function revoke(id) {
    if (
      !confirm(
        t(
          'Revoke invitation #' + id + '? The link and code will stop working.',
          '确认撤销邀请 #' + id + '？链接和邀请码将立即失效。',
        ),
      )
    )
      return;
    run(async () => {
      await api('invites/' + id, 'DELETE');
      setRevoked(true);
      reload();
    });
  }
  return (
    <div className="invitations">
      <h2>{t('Invite new members', '邀请新用户')}</h2>
      <p>
        {t(
          'Each invitation lets one person create an account. Choose how many days the code stays valid.',
          '每份邀请仅供一人注册。可设置邀请码的有效天数。',
        )}
      </p>
      {site.registrationMode !== 'invite' && (
        <div className="note invite-mode">
          <span>
            {site.registrationMode === 'closed'
              ? t('Registration is closed.', '目前已关闭注册。')
              : t('Registration is open to everyone.', '目前所有人都可以注册。')}{' '}
            {t('Switch to invitation only to require codes.', '切换为「仅限邀请」后，注册时才会验证邀请码。')}{' '}
            <a href="/console/general" className="link">
              {t('Registration settings', '调整注册方式')}
            </a>
          </span>
        </div>
      )}
      <form className="invite-create" onSubmit={create}>
        <label>
          {t('Valid for (days)', '有效天数')}
          <input type="number" name="expiresInDays" defaultValue={7} required min={1} max={365} step={1} />
        </label>
        <button className="primary" data-testid="create-invite" disabled={busy}>
          <Plus size={19} />
          {t('Create invitation', '创建邀请')}
        </button>
      </form>
      <ErrorNote error={error} />
      {revoked && !error && <small role="status">{t('Invitation revoked.', '邀请已撤销。')}</small>}
      <div className="bar invite-history">
        <h3>{t('Recent invitations', '最近的邀请')}</h3>
        <button
          className="plain link"
          onClick={() => {
            setNow(Date.now());
            reload();
          }}
        >
          <RefreshCw size={15} />
          {t('Refresh', '刷新')}
        </button>
      </div>
      {!data || loadError ? (
        <Loading error={loadError} />
      ) : !data.invites.length ? (
        <div className="invite-empty">
          <Ticket size={24} />
          {t('No invitations yet.', '还没有创建邀请。')}
        </div>
      ) : (
        data.invites.map((invite) => {
          const status =
            invite.status === 'active' && Date.parse(invite.expiresAt) <= now ? 'expired' : invite.status;
          const actionDate = invite.usedAt || invite.revokedAt || invite.expiresAt;
          const action = {
            active: t('Expires ', '到期 '),
            expired: t('Expired ', '过期 '),
            used: t('Used ', '使用 '),
            revoked: t('Revoked ', '撤销 '),
          }[status];
          return (
            <div className="row invite-row" key={invite.id}>
              <div className="line">
                <b>#{invite.id}</b>
                <span className={'badge invite-status ' + status}>{t(...statusText[status])}</span>
              </div>
              <small className="invite-times">
                <time dateTime={invite.createdAt}>
                  {t('Created ', '创建 ')}
                  {date(invite.createdAt, lang, true)}
                </time>
                <time dateTime={actionDate}>
                  {action}
                  {date(actionDate, lang, true)}
                </time>
              </small>
              {status === 'active' && (
                <button
                  type="button"
                  className="outline danger"
                  disabled={busy}
                  data-testid="revoke-invite"
                  onClick={() => revoke(invite.id)}
                >
                  {t('Revoke', '撤销')}
                </button>
              )}
            </div>
          );
        })
      )}
      {data?.total > data?.pageSize && <Pager result={data} setPage={setPage} />}
      {created && <NewInvite created={created} close={() => setCreated(null)} />}
    </div>
  );
}

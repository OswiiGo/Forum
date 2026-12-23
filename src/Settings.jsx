import React, { useState } from 'react';
import { Plus, Search, Check } from 'lucide-react';
import {
  useForum,
  useLoad,
  useAction,
  api,
  ErrorNote,
  Loading,
  Modal,
  SiteFields,
  Member,
  Dot,
  Pager,
  date,
} from './ui';
import { SiteIconEditor, saveIcon } from './SiteIconEditor';

export function General() {
  const { t, state, setState } = useForum(),
    [info, set] = useState(state.site),
    [draft, setDraft] = useState(),
    [reading, setReading] = useState(false),
    [saved, show] = useState(false),
    { run, busy, error } = useAction();
  function change(patch) {
    set({ ...info, ...patch });
    show(false);
  }
  return (
    <form
      className="limited"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const { name, description, language, registrationMode } = info;
          const next = await api('settings', 'PATCH', {
            name,
            description,
            language,
            registrationMode,
          });
          setState(next);
          const saved = await saveIcon(draft, next);
          setState(saved);
          set(saved.site);
          setDraft(undefined);
          show(true);
        });
      }}
    >
      <SiteIconEditor
        current={state.site.logoUrl}
        draft={draft}
        change={(v) => {
          setDraft(v);
          show(false);
        }}
        reading={reading}
        setReading={setReading}
        busy={busy}
      />
      <SiteFields site={info} change={change} />

      <ErrorNote error={error} />
      <div className="actions">
        {saved && (
          <span className="line" role="status">
            <Check size={17} />
            {t('Saved', '已保存')}
          </span>
        )}
        <button className="primary" disabled={busy || reading}>
          {t('Save changes', '保存设置')}
        </button>
      </div>
    </form>
  );
}
export function Categories() {
  const { t, state, setState } = useForum(),
    [item, setItem] = useState(),
    { run, busy, error, setError } = useAction();
  return (
    <>
      <div className="bar">
        <h2>
          {t('Forum categories', '论坛版块')} <span className="count">{state.categories.length}</span>
        </h2>
        <button
          className="outline"
          onClick={() => {
            setItem({});
            setError('');
          }}
        >
          <Plus size={18} />
          {t('Add category', '添加版块')}
        </button>
      </div>
      {state.categories.map((c) => (
        <div key={c.id} className="row">
          <div>
            <strong className="line">
              <Dot color={c.color} />
              {c.name}
            </strong>
            <small>{c.description}</small>
          </div>
          <small>
            {c.topicCount} {t('topics', '个主题')}
          </small>
          <button
            className="outline"
            onClick={() => {
              setItem(c);
              setError('');
            }}
          >
            {t('Edit', '编辑')}
          </button>
        </div>
      ))}
      {item && (
        <Modal
          title={item.id ? t('Edit category', '编辑版块') : t('Add category', '添加版块')}
          close={() => setItem(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = Object.fromEntries(new FormData(e.currentTarget));
              run(async () => {
                setState(
                  await api(
                    item.id ? 'categories/' + item.id : 'categories',
                    item.id ? 'PATCH' : 'POST',
                    data,
                  ),
                );
                setItem(null);
              });
            }}
          >
            <label>
              {t('Name', '名称')}
              <input name="name" defaultValue={item.name} maxLength="40" required />
            </label>
            <label>
              {t('Description', '说明')}
              <textarea name="description" rows="3" maxLength="240" defaultValue={item.description} />
            </label>
            <label>
              {t('Color', '颜色')}
              <input type="color" name="color" defaultValue={item.color || '#0668dd'} />
            </label>
            <ErrorNote error={error} />
            <div className="actions">
              {item.id && (
                <button
                  type="button"
                  className="danger plain"
                  disabled={busy}
                  onClick={() => {
                    if (confirm(t('Remove this empty category?', '确认删除该空版块？')))
                      run(async () => {
                        setState(await api('categories/' + item.id, 'DELETE'));
                        setItem(null);
                      });
                  }}
                >
                  {t('Delete', '删除')}
                </button>
              )}
              <button disabled={busy} className="primary">
                {t('Save', '保存')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
export function Users() {
  const { t, lang, refresh } = useForum(),
    [q, setQuery] = useState(''),
    [page, setPage] = useState(1),
    [person, setPerson] = useState();
  const { data, reload, error } = useLoad('users?' + new URLSearchParams({ q, page }));
  const action = useAction();
  function apply(path, method, body) {
    action.run(async () => {
      await api(path, method, body);
      setPerson(null);
      reload();
      await refresh();
    });
  }
  return (
    <>
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(e.currentTarget.query.value);
          setPage(1);
        }}
      >
        <input
          type="search"
          aria-label={t('Name or email', '用户名或邮箱')}
          name="query"
          placeholder={t('Name or email', '用户名或邮箱')}
          maxLength="120"
        />
        <button className="outline">
          <Search size={16} />
          {t('Search', '搜索')}
        </button>
      </form>
      {!data ? (
        <Loading error={error} />
      ) : (
        <>
          {!data.users.length && <p>{t('No users found.', '未找到用户。')}</p>}
          {data.users.map((u) => (
            <div className="row" key={u.id}>
              <div>
                <Member person={u} />
                <small>{u.email}</small>
              </div>
              <small>
                {u.banned
                  ? t('Suspended', '已禁用')
                  : u.membership
                    ? t('Until ', '到期 ') + date(u.membership.expiresAt, lang, true)
                    : t('Joined ', '加入 ') + date(u.createdAt, lang)}
              </small>
              <button
                className="outline"
                onClick={() => {
                  action.setError('');
                  setPerson(u);
                }}
              >
                {t('Manage', '管理')}
              </button>
            </div>
          ))}
          <Pager result={data} setPage={setPage} />
        </>
      )}
      {person && (
        <Modal title={person.name} close={() => !action.busy && setPerson(null)}>
          <p>{person.email}</p>
          <ErrorNote error={action.error} />
          {person.role === 'admin' ? (
            <p className="note">
              {t('Administrators can read all discussions.', '管理员可以查看所有讨论。')}
            </p>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (person.banned) return;
                const days = e.currentTarget.elements.days.valueAsNumber;
                apply('admin/memberships/' + person.id, 'PUT', { days });
              }}
            >
              <h3>{t('Supporter membership', 'Supporter 会员')}</h3>
              {person.membership && (
                <small>
                  {t('Valid until ', '有效期至 ')}
                  {date(person.membership.expiresAt, lang, true)}
                </small>
              )}
              {person.banned ? (
                <small>{t('Restore this account to grant access.', '启用账号后可授予会员资格。')}</small>
              ) : (
                <label>
                  {person.membership ? t('Days to add', '延长天数') : t('Duration in days', '有效天数')}
                  <input
                    name="days"
                    type="number"
                    required
                    min="1"
                    max="3650"
                    step="1"
                    defaultValue="30"
                    disabled={action.busy}
                  />
                  <small>
                    {t(
                      'Members can read and reply to members-only topics.',
                      '会员可阅读和回复会员专属主题。',
                    )}
                  </small>
                </label>
              )}
              <div className="actions">
                {person.membership && (
                  <button
                    type="button"
                    className="plain danger"
                    disabled={action.busy}
                    onClick={() => {
                      if (confirm(t('Revoke this membership now?', '确认立即撤销会员资格？')))
                        apply('admin/memberships/' + person.id, 'DELETE');
                    }}
                  >
                    {t('Revoke', '撤销会员')}
                  </button>
                )}
                {!person.banned && (
                  <button className="primary" disabled={action.busy}>
                    {person.membership
                      ? t('Extend membership', '延长会员')
                      : t('Grant membership', '授予会员')}
                  </button>
                )}
              </div>
            </form>
          )}
          {person.role !== 'admin' && (
            <>
              <hr />
              <button
                className="plain danger"
                disabled={action.busy}
                onClick={() => {
                  if (
                    confirm(
                      person.banned
                        ? t('Enable this account?', '启用此账号？')
                        : t('Suspend this account and end its sessions?', '禁用账号并结束所有会话？'),
                    )
                  )
                    apply('users/' + person.id, 'PATCH', { banned: !person.banned });
                }}
              >
                {person.banned ? t('Restore account', '启用账号') : t('Suspend account', '禁用账号')}
              </button>
            </>
          )}
        </Modal>
      )}
    </>
  );
}

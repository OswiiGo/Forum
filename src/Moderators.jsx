import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, Search, ShieldCheck, UserRoundPlus, UserRoundMinus } from 'lucide-react';
import { api, Avatar, Dot, ErrorNote, Loading, Modal, Pager, useAction, useForum, useLoad } from './ui';
import { accessKey, canModerate } from './moderatorAccess';
import './moderators.css';

const actions = {
  pin: ['Pin topics', '置顶主题'],
  lock: ['Lock topics', '锁定主题'],
  edit: ['Edit topics', '编辑主题'],
  delete: ['Delete topics', '删除主题'],
  move: ['Move topics', '移动主题'],
  editReplies: ['Edit replies', '编辑回复'],
  deleteReplies: ['Delete replies', '删除回复'],
  readRestricted: ['View members-only content', '查看会员专属内容'],
  delegate: ['Appoint moderators', '任命版主'],
};
const all = Object.keys(actions);
const base = 'admin/moderators';

function Person({ user }) {
  return (
    <span className="staff-person">
      <Avatar person={user} />
      <span>
        <strong>{user.name}</strong>
        <small>#{user.id}</small>
      </span>
    </span>
  );
}

function Candidates({ categoryId, select }) {
  const { t } = useForum();
  const [value, setValue] = useState('');
  const [composing, compose] = useState(false);
  const [q, search] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (composing || q === value.trim()) return;
    const timer = setTimeout(() => {
      search(value.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [value, composing, q]);
  const params = new URLSearchParams({ category: categoryId, q, page });
  const { data, error } = useLoad(base + '/candidates?' + params);
  return (
    <div className="staff-candidates">
      <label>
        {t('Member', '选择用户')}
        <span className="staff-search">
          <Search size={17} aria-hidden />
          <input
            type="search"
            autoComplete="off"
            placeholder={t('Search by name', '搜索用户名')}
            maxLength={60}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onCompositionStart={() => compose(true)}
            onCompositionEnd={() => compose(false)}
          />
        </span>
      </label>
      {q !== value.trim() || !data ? (
        <Loading error={error} />
      ) : data.users.length ? (
        <>
          <div className="staff-results">
            {data.users.map((user) => (
              <button type="button" key={user.id} onClick={() => select(user)}>
                <Person user={user} />
                <ChevronRight size={17} aria-hidden />
              </button>
            ))}
          </div>
          <Pager result={data} setPage={setPage} />
        </>
      ) : (
        <p role="status">
          {q
            ? t('No eligible members found. Try another name.', '未找到符合条件的用户，请尝试其他名称。')
            : t('No members are available for this category.', '此版块没有可任命的用户。')}
        </p>
      )}
    </div>
  );
}

function Permissions({ allowed, value, change, busy }) {
  const { t } = useForum();
  function toggle(id) {
    change(value.includes(id) ? value.filter((p) => p !== id) : [...value, id]);
  }
  const warnings = {
    readRestricted: t(
      'They can read members-only posts and replies in this category. Their other permissions apply to these posts as well.',
      '可以查看本版块的会员专属主题和回复。其余已授予的管理权限也适用于这些内容。',
    ),
    delegate: t(
      'They can appoint and manage other moderators in this category, up to their own permissions.',
      '可以任命和管理本版块的其他版主，授予的权限不能超出自身范围。',
    ),
  };
  return (
    <fieldset disabled={busy} className="staff-permissions">
      <legend>{t('Permissions', '管理权限')}</legend>
      {allowed.length < all.length && (
        <small>
          {t(
            'Only permissions held by the appointing moderator are available.',
            '仅可分配任命人已拥有的权限。',
          )}
        </small>
      )}
      <div className="staff-options">
        {allowed.map((id) => (
          <label key={id} className={warnings[id] ? 'staff-sensitive' : ''}>
            <input type="checkbox" checked={value.includes(id)} value={id} onChange={() => toggle(id)} />
            <span>
              {t(...actions[id])}
              {warnings[id] && <small>{warnings[id]}</small>}
            </span>
          </label>
        ))}
      </div>
      {value.includes('move') && (
        <small>
          {t(
            'Moving a topic requires this permission in both categories.',
            '移动主题需要同时拥有来源和目标版块的移动权限。',
          )}
        </small>
      )}
    </fieldset>
  );
}

function Appointment({ categories, initialCategory, grant, remove, done }) {
  const { state, t } = useForum();
  const [categoryId, setCategory] = useState(grant?.categoryId || initialCategory || categories[0].id);
  const [user, select] = useState(grant?.user);
  const [permissions, setPermissions] = useState(grant?.permissions || []);
  const [review, confirm] = useState(false);
  const { busy, run, error, setError } = useAction();
  const close = () => {
    if (!busy) done();
  };
  const category = categories.find((c) => c.id === categoryId);
  const allowed = all.filter(
    (p) => canModerate(state, categoryId, p) && (!grant || grant.allowedPermissions.includes(p)),
  );
  const removed = grant?.permissions.filter((p) => !permissions.includes(p)) || [];
  const dirty = !grant || removed.length > 0 || grant.permissions.length !== permissions.length;
  const title = remove
    ? t('Revoke access?', '撤销版主权限？')
    : review
      ? t('Review permission changes', '确认权限变更')
      : grant
        ? t('Edit permissions', '编辑权限')
        : t('Appoint moderator', '任命版主');
  function submit() {
    if (!remove && !review && removed.length && grant.descendants) {
      confirm(true);
      return;
    }
    run(async () => {
      try {
        if (remove) await api(base + '/' + grant.id, 'DELETE');
        else if (grant) await api(base + '/' + grant.id, 'PATCH', { permissions });
        else await api(base, 'POST', { categoryId, userId: user.id, permissions });
      } catch (e) {
        if (e.error === 'moderator_exists')
          return setError(t('Already a moderator in this category.', '该用户已是此版块的版主。'));
        throw e;
      }
      done(
        remove
          ? ['Moderator access revoked.', '已撤销版主权限。']
          : grant
            ? ['Permissions updated.', '已更新权限。']
            : ['Moderator appointed.', '已任命版主。'],
      );
    });
  }
  if (!category || !canModerate(state, categoryId, 'delegate'))
    return (
      <Modal title={title} close={close}>
        <ErrorNote error={t('You no longer have access to this category.', '你已无权管理此版块。')} />
      </Modal>
    );
  const cascade = remove || removed.includes('delegate');
  return (
    <Modal
      title={title}
      close={close}
      className="staff-dialog"
      initialFocus={remove || review ? '.staff-back' : user ? 'input' : 'select'}
    >
      <div className="staff-editor">
        {grant ? (
          <div className="staff-identity">
            <Person user={user} />
            <span className="line">
              <Dot color={category.color} />
              {category.name}
            </span>
          </div>
        ) : (
          <>
            <label>
              {t('Category', '版块')}
              <select
                value={categoryId}
                disabled={busy}
                onChange={(e) => {
                  setCategory(Number(e.target.value));
                  select(null);
                  setPermissions([]);
                  setError('');
                }}
              >
                {categories.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {user ? (
              <div className="staff-identity">
                <Person user={user} />
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    select(null);
                    setPermissions([]);
                    setError('');
                  }}
                >
                  {t('Change member', '更换用户')}
                </button>
              </div>
            ) : (
              <Candidates key={categoryId} categoryId={categoryId} select={select} />
            )}
          </>
        )}
        {remove || review ? (
          <>
            <p>
              {remove
                ? t(
                    'This removes moderator access for this category. Their account and posts stay intact.',
                    '将撤销此用户在本版块的管理权限，账号和帖子不受影响。',
                  )
                : t('Permissions to remove', '将移除的权限') +
                  ' · ' +
                  removed.map((id) => t(...actions[id])).join(t(', ', '、'))}
            </p>
            {grant.descendants > 0 && (
              <p className="staff-notice" role="alert">
                {cascade
                  ? t(
                      'All appointments made through this moderator will also be revoked (' +
                        grant.descendants +
                        ').',
                      '此版主直接或间接任命的 ' + grant.descendants + ' 项下级授权也将被撤销。',
                    )
                  : t(
                      'These permissions will also be removed from all dependent appointments that use them (' +
                        grant.descendants +
                        ' linked). Anyone with no permissions left loses the role.',
                      '系统将同步收回下级对应权限，涉及 ' +
                        grant.descendants +
                        ' 项下级授权。没有剩余权限的用户将失去该版主身份。',
                    )}
              </p>
            )}
          </>
        ) : (
          user && <Permissions allowed={allowed} value={permissions} change={setPermissions} busy={busy} />
        )}
        <ErrorNote error={error} />
      </div>
      <div className="actions">
        <button
          type="button"
          className="outline staff-back"
          disabled={busy}
          onClick={review ? () => confirm(false) : close}
        >
          {review ? t('Back', '返回') : t('Cancel', '取消')}
        </button>
        {user && (
          <button
            type="button"
            className={'primary' + (remove ? ' staff-danger' : '')}
            disabled={
              busy ||
              (!remove && (!dirty || !permissions.length || permissions.some((p) => !allowed.includes(p))))
            }
            onClick={submit}
          >
            {remove
              ? t('Revoke access', '撤销权限')
              : review
                ? t('Confirm changes', '确认变更')
                : grant
                  ? t('Save changes', '保存更改')
                  : t('Appoint moderator', '任命版主')}
          </button>
        )}
      </div>
    </Modal>
  );
}

export function Moderators() {
  const { state } = useForum();
  return <Appointments key={accessKey(state)} />;
}

function Appointments() {
  const { t, state } = useForum();
  const [category, filter] = useState('');
  const [page, setPage] = useState(1);
  const [editor, open] = useState(null);
  const [notice, notify] = useState('');
  const scopes = state.categories.filter((c) => canModerate(state, c.id, 'delegate'));
  const active = scopes.find((c) => c.id === Number(category));
  const params = new URLSearchParams({ page });
  if (active) params.set('category', active.id);
  const { data, error, reload } = useLoad(scopes.length ? base + '?' + params : null);
  useEffect(() => {
    if (data && !data.grants.length && page > 1) setPage(Math.max(1, Math.ceil(data.total / data.pageSize)));
  }, [data, page]);
  function done(result) {
    open(null);
    if (!result) return;
    notify(result);
    if (!editor.grant) setPage(1);
    reload();
  }
  function edit(draft) {
    notify('');
    open(draft);
  }
  if (!scopes.length)
    return <p>{t('No categories available for appointments.', '暂时没有可任命版主的版块。')}</p>;
  return (
    <section className="console-surface staff" aria-label={t('Moderator appointments', '版主任命')}>
      <div className="staff-toolbar">
        <select
          aria-label={t('Filter by category', '筛选版块')}
          value={active?.id || ''}
          onChange={(e) => {
            filter(e.target.value);
            setPage(1);
            notify('');
          }}
        >
          <option value="">{t('All categories', '全部版块')}</option>
          {scopes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button type="button" className="primary" onClick={() => edit({})}>
          <UserRoundPlus size={17} aria-hidden />
          {t('Appoint moderator', '任命版主')}
        </button>
      </div>
      {notice && (
        <div className="staff-success" role="status">
          <Check size={16} aria-hidden />
          {t(...notice)}
        </div>
      )}
      {!data ? (
        <div className="staff-empty">
          <Loading error={error} />
        </div>
      ) : !data.grants.length ? (
        <div className="staff-empty">
          <ShieldCheck size={40} strokeWidth={1.6} aria-hidden />
          <h2>{t('No moderators yet', '尚未任命版主')}</h2>
          <p>
            {t(
              'Choose a member and assign permissions for a single category.',
              '为用户指定一个版块，并设置可执行的管理操作。',
            )}
          </p>
        </div>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>{t('Moderator', '版主')}</th>
                <th>{t('Category', '版块')}</th>
                <th>{t('Permissions', '权限')}</th>
                <th>{t('Appointed by', '任命人')}</th>
                <th>{t('Actions', '操作')}</th>
              </tr>
            </thead>
            <tbody>
              {data.grants.map((grant) => {
                const c = scopes.find((c) => c.id === grant.categoryId);
                const owned = grant.canManage && c;
                return (
                  <tr key={grant.id}>
                    <th scope="row">
                      <Person user={grant.user} />
                    </th>
                    <td>
                      {c && (
                        <span className="line">
                          <Dot color={c.color} />
                          {c.name}
                        </span>
                      )}
                    </td>
                    <td>
                      {all
                        .filter((id) => grant.permissions.includes(id))
                        .map((id) => t(...actions[id]))
                        .join(t(' · ', '、'))}
                      {grant.descendants > 0 && (
                        <small>{t('Linked appointments', '下级授权') + ' · ' + grant.descendants}</small>
                      )}
                    </td>
                    <td>
                      <span>{t('Appointed by', '任命人')} </span>
                      {grant.grantor.name}
                    </td>
                    <td>
                      {owned ? (
                        <div className="staff-manage">
                          <button type="button" className="outline" onClick={() => edit({ grant })}>
                            {t('Edit', '编辑')}
                          </button>
                          <button
                            type="button"
                            className="icon"
                            onClick={() => edit({ grant, remove: true })}
                            title={t('Revoke access', '撤销权限')}
                            aria-label={t('Revoke access for ', '撤销权限 · ') + grant.user.name}
                          >
                            <UserRoundMinus size={17} aria-hidden />
                          </button>
                        </div>
                      ) : (
                        <small>{t('View only', '只读')}</small>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Pager result={data} setPage={setPage} />
        </>
      )}
      {editor && <Appointment {...editor} categories={scopes} initialCategory={active?.id} done={done} />}
    </section>
  );
}

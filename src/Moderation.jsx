import React, { useEffect, useState } from 'react';
import {
  FolderInput,
  Gem,
  LockKeyhole,
  LockKeyholeOpen,
  MessageCircle,
  PenLine,
  Pin,
  Search,
  Trash2,
} from 'lucide-react';
import { api, Avatar, date, Dot, ErrorNote, Loading, Modal, Pager, useAction, useForum, useLoad } from './ui';
import { Composer } from './Discussions';
import { accessKey, canModerate, MoveTopic, topicActions } from './moderatorAccess';
import './moderation.css';

const filters = [
  ['all', 'All topics', '全部主题'],
  ['pinned', 'Pinned', '已置顶'],
  ['locked', 'Locked', '已锁定'],
  ['unanswered', 'Unanswered', '暂无回复'],
  ['members', 'Members only', '会员专属'],
];
const defaults = { filter: 'all', category: '', page: 1, q: '' };

function initialQuery(categories) {
  const params = new URLSearchParams(location.search);
  const filter = params.get('filter');
  const category = params.get('category');
  const page = Number(params.get('page'));
  return {
    ...defaults,
    category: categories.some((c) => String(c.id) === category) ? category : '',
    filter: filters.some(([id]) => id === filter) ? filter : 'all',
    page: Number.isInteger(page) && page > 0 && page <= 1000000 ? page : 1,
  };
}

function TopicActions({ topic, busy, toggle, open }) {
  const { t, state } = useForum();
  const actions = topicActions(state, topic);
  if (topic.restricted) return <small className="mod-read-only">{t('Restricted', '仅限会员')}</small>;
  if (!(actions.pin || actions.lock || actions.edit || actions.destinations.length || actions.remove)) {
    return (
      <a className="link mod-view" href={'/#/topic/' + topic.id}>
        {actions.review && topic.replyCount ? t('Review replies', '管理回复') : t('View topic', '查看主题')}
      </a>
    );
  }
  function action(label, Icon, handle, pressed, remove = false) {
    return (
      <button
        className={remove ? 'icon mod-remove' : 'icon'}
        title={label}
        aria-label={label}
        aria-pressed={pressed}
        disabled={busy}
        onClick={handle}
      >
        <Icon size={17} aria-hidden />
      </button>
    );
  }
  return (
    <div className="mod-actions" role="group" aria-label={topic.title}>
      {actions.pin &&
        action(
          topic.pinned ? t('Unpin', '取消置顶') : t('Pin', '置顶'),
          Pin,
          () => toggle(topic, 'pinned'),
          topic.pinned,
        )}
      {actions.lock &&
        action(
          topic.locked ? t('Unlock', '解除锁定') : t('Lock', '锁定'),
          topic.locked ? LockKeyhole : LockKeyholeOpen,
          () => toggle(topic, 'locked'),
          topic.locked,
        )}
      {actions.edit && action(t('Edit topic', '编辑主题'), PenLine, () => open({ edit: topic }))}
      {actions.destinations.length > 0 &&
        action(t('Move topic', '移动主题'), FolderInput, () => open({ move: topic }))}
      {actions.remove &&
        action(t('Delete topic', '删除主题'), Trash2, () => open({ remove: topic }), undefined, true)}
    </div>
  );
}

function ConfirmRemoval({ topic, done }) {
  const { t } = useForum();
  const { run, busy, error } = useAction();
  const close = () => !busy && done(false);
  return (
    <Modal
      title={t('Delete topic?', '删除主题？')}
      close={close}
      initialFocus=".mod-cancel"
      className="mod-confirm"
    >
      <strong>{topic.title}</strong>
      <p>
        {topic.replyCount
          ? t(
              'This permanently deletes the topic and all its replies. This cannot be undone.',
              '将永久删除该主题及其全部回复。此操作无法撤销。',
            )
          : t(
              'This permanently deletes the topic. This cannot be undone.',
              '将永久删除该主题。此操作无法撤销。',
            )}
      </p>
      <ErrorNote error={error} />
      <div className="actions">
        <button className="outline mod-cancel" disabled={busy} onClick={close}>
          {t('Cancel', '取消')}
        </button>
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await api('topics/' + topic.id, 'DELETE');
              done(true);
            })
          }
        >
          <Trash2 size={16} aria-hidden />
          {t('Delete topic', '删除主题')}
        </button>
      </div>
    </Modal>
  );
}

export function Moderation() {
  const { state, t } = useForum();
  const categories = state.categories.filter((c) => canModerate(state, c.id));
  if (!categories.length) return <p>{t('No categories assigned.', '暂无可管理的版块。')}</p>;
  return <ModerationList key={accessKey(state)} categories={categories} />;
}

function ModerationList({ categories }) {
  const { t, lang, state, refresh } = useForum();
  const [query, setQuery] = useState(() => initialQuery(categories));
  const [search, setSearch] = useState('');
  const [composing, setComposing] = useState(false);
  const [dialog, open] = useState(null);
  const [pending, setPending] = useState(false);
  const { run, busy, error, setError } = useAction();
  const { filter, category, page, q } = query;
  const active = filter !== 'all' || category || search;
  const params = new URLSearchParams({ filter, page, q });
  if (category) params.set('category', category);
  const { data, error: loadError, reload } = useLoad('admin/topics?' + params);

  // Retain the selected category on browser back without putting private search text into the URL.
  useEffect(() => {
    const url = new URL(location.href);
    if (url.pathname !== '/console/discussions') return;
    for (const key of ['category', 'filter', 'page']) {
      if (query[key] === defaults[key] || (key === 'page' && q)) url.searchParams.delete(key);
      else url.searchParams.set(key, query[key]);
    }
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }, [query]);

  // A deletion, move, or status change may remove the last result on this page.
  useEffect(() => {
    if (!data || data.topics.length || page === 1) return;
    setQuery((prev) => ({ ...prev, page: Math.max(1, Math.ceil(data.total / data.pageSize)) }));
  }, [data, page]);

  function apply(changes) {
    setError('');
    setQuery((prev) => ({ ...prev, page: 1, ...changes }));
  }
  useEffect(() => {
    if (composing || search.trim() === q) return;
    const handle = setTimeout(() => apply({ q: search.trim() }), 300);
    return () => clearTimeout(handle);
  }, [composing, search, q]);

  function reset() {
    setSearch('');
    apply(defaults);
  }
  function toggle(topic, key) {
    run(async () => {
      await api('topics/' + topic.id, 'PATCH', { [key]: !topic[key] });
      reload();
    });
  }
  function done(changed, sentForReview = false) {
    open(null);
    if (!changed) return;
    setPending(sentForReview);
    setError('');
    reload();
    if (dialog.remove) run(refresh);
  }
  return (
    <section className="moderation" aria-label={t('Manage discussions', '管理主题')}>
      <form
        role="search"
        className="mod-filters"
        onSubmit={(e) => {
          e.preventDefault();
          if (!composing) apply({ q: search.trim() });
        }}
      >
        <div className="mod-search">
          <Search size={17} aria-hidden />
          <input
            type="search"
            value={search}
            aria-label={t('Search topics', '搜索主题')}
            placeholder={t('Search topics', '搜索主题')}
            maxLength={120}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          aria-label={t('Category', '版块')}
          value={category}
          onChange={(e) => apply({ category: e.target.value })}
        >
          <option value="">
            {state.user.role === 'admin' ? t('All categories', '全部版块') : t('My categories', '我的版块')}
          </option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label={t('Filter topics', '筛选主题')}
          value={filter}
          onChange={(e) => apply({ filter: e.target.value })}
        >
          {filters.map(([key, en, zh]) => (
            <option key={key} value={key}>
              {t(en, zh)}
            </option>
          ))}
        </select>
      </form>
      <ErrorNote error={error} />
      {pending && (
        <p role="status" className="note">
          {t('This topic was sent to an administrator for review.', '此主题已提交管理员审核。')}
        </p>
      )}
      {!data ? (
        <div className="mod-message">
          <Loading error={loadError} />
          {loadError && (
            <button className="outline" onClick={reload}>
              {t('Retry', '重试')}
            </button>
          )}
        </div>
      ) : !data.topics.length ? (
        <div className="mod-message">
          <p role="status">
            {active ? t('No matching topics', '未找到符合条件的主题') : t('No topics yet', '暂时还没有主题')}
          </p>
          {active && (
            <button className="outline" onClick={reset}>
              {t('Clear filters', '清除筛选')}
            </button>
          )}
        </div>
      ) : (
        <>
          <table aria-label={t('Topics', '主题')}>
            <thead>
              <tr>
                <th scope="col" aria-live="polite">
                  {t('Topic', '主题')} ({data.total})
                </th>
                <th scope="col">{t('Category', '版块')}</th>
                <th scope="col">{t('Replies', '回复')}</th>
                <th scope="col">{t('Last activity', '最近动态')}</th>
                <th scope="col">{t('Actions', '操作')}</th>
              </tr>
            </thead>
            <tbody>
              {data.topics.map((topic) => {
                const c = categories.find((entry) => entry.id === topic.categoryId);
                return (
                  <tr key={topic.id}>
                    <th scope="row">
                      <div className="mod-topic">
                        <Avatar person={topic.author} />
                        <div>
                          <a href={'/#/topic/' + topic.id}>{topic.title}</a>
                          <small>
                            {topic.author.name}
                            {topic.membersOnly && (
                              <span className="mod-access">
                                <Gem size={13} aria-hidden />
                                {t('Members only', '会员专属')}
                              </span>
                            )}
                          </small>
                        </div>
                      </div>
                    </th>
                    <td>
                      {c && (
                        <span className="mod-category">
                          <Dot color={c.color} />
                          {c.name}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="mod-count">
                        <MessageCircle aria-label={t('Replies', '回复')} size={15} />
                        {topic.replyCount}
                      </span>
                    </td>
                    <td>
                      <time dateTime={topic.lastActivityAt} title={date(topic.lastActivityAt, lang, true)}>
                        {date(topic.lastActivityAt, lang)}
                      </time>
                    </td>
                    <td>
                      <TopicActions topic={topic} busy={busy} toggle={toggle} open={open} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Pager result={data} setPage={(page) => apply({ page })} />
        </>
      )}
      {dialog?.edit && <Composer topic={dialog.edit} done={done} />}
      {dialog?.move && (
        <MoveTopic
          topic={dialog.move}
          destinations={topicActions(state, dialog.move).destinations}
          done={done}
        />
      )}
      {dialog?.remove && <ConfirmRemoval topic={dialog.remove} done={done} />}
    </section>
  );
}

import React, { useState } from 'react';
import { api, ErrorNote, Modal, useAction, useForum } from './ui';

// The server authorizes each operation. These checks only decide which controls
// to offer for the current viewer and category.
export function canModerate(state, categoryId, permission) {
  if (!state.user) return false;
  if (state.user.role === 'admin') return true;
  const grant = state.moderation?.find((entry) => entry.categoryId === categoryId);
  return permission ? !!grant?.permissions.includes(permission) : !!grant?.permissions.length;
}

// Discard cached rows and any open editor when a role or grant changes.
export function accessKey({ user, moderation }) {
  return JSON.stringify([user?.id, user?.role, !!user?.membership, moderation]);
}

export function topicActions(state, topic, asAuthor = false) {
  if (!state.user || topic.restricted) return { destinations: [] };
  const granted = (permission) => canModerate(state, topic.categoryId, permission);
  const authored = asAuthor && state.user.id === topic.author.id;
  if (topic.reviewStatus === 'pending' || topic.reviewStatus === 'rejected')
    return { remove: authored || state.user.role === 'admin', destinations: [] };
  const owner = authored && !topic.locked;
  const categoryInEditor = state.user.role === 'admin' || (owner && !topic.pinned && !topic.membersOnly);
  return {
    pin: granted('pin'),
    lock: granted('lock'),
    edit: owner || granted('edit'),
    remove: authored || granted('delete'),
    review: granted('editReplies') || granted('deleteReplies'),
    categoryInEditor,
    // Standalone moves never submit a title, body or membership restriction.
    destinations:
      !categoryInEditor && granted('move')
        ? state.categories.filter((c) => c.id !== topic.categoryId && canModerate(state, c.id, 'move'))
        : [],
  };
}

export function MoveTopic({ topic, destinations, done }) {
  const { t } = useForum();
  const { run, busy, error } = useAction();
  const [category, setCategory] = useState('');
  const target = destinations.find((c) => String(c.id) === category);
  const close = () => !busy && done(false);
  function move(e) {
    e.preventDefault();
    if (!target) return;
    run(async () => {
      await api('topics/' + topic.id, 'PATCH', { categoryId: target.id });
      done(true);
    });
  }
  return (
    <Modal title={t('Move topic', '移动主题')} close={close}>
      <form onSubmit={move}>
        <h3>{topic.title}</h3>
        <label>
          {t('Move to', '移至')}
          <select
            name="category"
            required
            value={category}
            onChange={(event) => setCategory(event.target.value)}
          >
            <option disabled value="">
              {t('Select a category', '请选择版块')}
            </option>
            {destinations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <ErrorNote error={error} />
        <div className="actions">
          <button type="button" className="outline" disabled={busy} onClick={close}>
            {t('Cancel', '取消')}
          </button>
          <button className="primary" disabled={busy || !target}>
            {t('Move', '移动')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

import React, { useEffect, useState } from 'react';
import { CheckCircle2, CircleX, Clock3, Trash2 } from 'lucide-react';
import { api, date, ErrorNote, Modal, useAction, useForum } from './ui';
import { MediaList } from './Media';
import './my-reviews.css';

export function useReviewRefresh(watching, reload) {
  useEffect(() => {
    if (!watching) return;
    const update = () => {
      if (!document.hidden && !document.querySelector('dialog[open]')) reload();
    };
    const interval = setInterval(update, 10000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', update);
    };
  }, [watching, reload]);
}

export function ReviewBadge({ status }) {
  const { t } = useForum();
  const [Icon, label] =
    status === 'pending'
      ? [Clock3, t('Pending review', '审核中')]
      : status === 'rejected'
        ? [CircleX, t('Rejected', '已拒绝')]
        : [CheckCircle2, t('Published', '已发布')];
  return (
    <span className="my-review-badge" data-status={status}>
      <Icon size={14} aria-hidden />
      {label}
    </span>
  );
}

export function RemovePost({ item, reply = false, onRemoved, disabled }) {
  const { t, refresh } = useForum();
  const [open, setOpen] = useState(false);
  const { run, busy, error, setError } = useAction();
  const pending = item.reviewStatus === 'pending';
  const record = item.reviewStatus === 'rejected';
  const label = record
    ? t('Delete record', '删除记录')
    : reply
      ? t('Delete reply', '删除回复')
      : t('Delete topic', '删除主题');
  function close() {
    if (!busy) setOpen(false);
  }
  function remove() {
    run(async () => {
      await api((reply ? 'replies/' : 'topics/') + item.id, 'DELETE');
      setOpen(false);
      onRemoved();
      await refresh();
    });
  }
  return (
    <>
      <button
        type="button"
        className="icon my-review-remove"
        title={label}
        aria-label={label}
        disabled={disabled || busy}
        onClick={() => {
          setError('');
          setOpen(true);
        }}
      >
        <Trash2 size={17} aria-hidden />
      </button>
      {open && (
        <Modal title={label} close={close} initialFocus=".cancel-deletion">
          {!reply && <h3>{item.title}</h3>}
          <p>
            {record
              ? t('Remove this rejection from your history?', '确认删除这条拒绝记录？')
              : pending
                ? reply
                  ? t(
                      'Deleting this reply cancels the review. This cannot be undone.',
                      '删除回复后将终止审核，且无法恢复。',
                    )
                  : t(
                      'Deleting this topic also removes all replies and cancels the review. This cannot be undone.',
                      '删除主题后将一并删除全部回复并终止审核，且无法恢复。',
                    )
                : reply
                  ? t('Permanently delete this reply?', '确认永久删除这条回复？')
                  : t('Permanently delete this topic and all its replies?', '确认永久删除此主题及全部回复？')}
          </p>
          <ErrorNote error={error} />
          <div className="actions">
            <button className="outline cancel-deletion" type="button" onClick={close} disabled={busy}>
              {t('Cancel', '取消')}
            </button>
            <button className="primary my-review-confirm" type="button" onClick={remove} disabled={busy}>
              {label}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

export function ReplyReviews({ items, reload, inline = false, submitted }) {
  const { t, lang } = useForum();
  if (!items?.length)
    return inline ? null : (
      <section className="empty">
        <CheckCircle2 size={36} aria-hidden />
        <h2>{t('No pending or rejected replies', '暂无审核中或已拒绝的回复')}</h2>
        <a className="link" href="#/">
          {t('Browse all discussions', '浏览全部讨论')}
        </a>
      </section>
    );
  const sent = inline && items.some((entry) => entry.id === submitted && entry.reviewStatus === 'pending');
  return (
    <section className="my-reply-reviews">
      {inline && (
        <h3 role="status">
          {sent
            ? t('Your reply is awaiting review', '你的回复已提交审核')
            : t('Your reply reviews', '我的回复审核记录')}
        </h3>
      )}
      <small>
        {t(
          'Only you and administrators can see pending replies. Approved replies appear in the discussion.',
          '审核期间仅你和管理员可见，审核通过后回复会出现在讨论中。',
        )}
      </small>
      {items.map((reply) => (
        <div key={reply.id} className="my-reply-entry">
          <div className="my-review-head">
            <ReviewBadge status={reply.reviewStatus} />
            <time dateTime={reply.createdAt}>{date(reply.createdAt, lang, true)}</time>
            <RemovePost item={reply} reply onRemoved={reload} />
          </div>
          {!inline &&
            (reply.topicId ? (
              <h3>
                <a href={'#/topic/' + reply.topicId}>{reply.title}</a>
              </h3>
            ) : (
              <small>{t('Topic unavailable', '主题暂不可见')}</small>
            ))}
          {reply.reviewStatus === 'rejected' ? (
            <small>{t('This reply was rejected and removed.', '此回复未通过审核，内容已删除。')}</small>
          ) : (
            <>
              {reply.body && <p className="body">{reply.body}</p>}
              <MediaList media={reply.media} />
            </>
          )}
        </div>
      ))}
    </section>
  );
}

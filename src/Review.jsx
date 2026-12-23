import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, Inbox, RefreshCw, X } from 'lucide-react';
import { api, Avatar, date, Dot, ErrorNote, Loading, Modal, Pager, useAction, useForum, useLoad } from './ui';
import { MediaList } from './Media';
import './review.css';

const base = 'admin/review';

function KeywordRules({ initial }) {
  const { t } = useForum();
  const [saved, setSaved] = useState(initial);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [text, setText] = useState(initial.keywords.join('\n'));
  const [expanded, expand] = useState(false);
  const [success, setSuccess] = useState(false);
  const { run, busy, error, setError } = useAction();
  const keywords = text
    .split('\n')
    .map((line) => line.trim().normalize('NFC'))
    .filter(Boolean);
  const changed = enabled !== saved.enabled || text !== saved.keywords.join('\n');
  const invalid =
    enabled && !keywords.length
      ? t('Enter at least one keyword to enable review.', '请先添加至少一个关键词再开启审核。')
      : keywords.length > 200
        ? t('Use up to 200 keywords.', '最多可设置 200 个关键词。')
        : keywords.some((word) => word.length > 80)
          ? t('Keep each keyword within 80 characters.', '每个关键词最多 80 个字符。')
          : '';

  function submit(event) {
    event.preventDefault();
    if (!changed || invalid) return;
    run(async () => {
      const result = await api(base + '/settings', 'PUT', { enabled, keywords });
      setSaved(result);
      setEnabled(result.enabled);
      setText(result.keywords.join('\n'));
      setSuccess(true);
    });
  }
  return (
    <form
      className="review-rules"
      onSubmit={submit}
      onChange={() => {
        setError('');
        setSuccess(false);
      }}
    >
      <div className="bar">
        <h2 id="rules-heading">{t('Keyword review', '关键词审核')}</h2>
        <input
          type="checkbox"
          role="switch"
          aria-labelledby="rules-heading"
          checked={enabled}
          disabled={busy}
          onChange={(e) => {
            setEnabled(e.target.checked);
            expand(true);
          }}
        />
      </div>
      <button
        type="button"
        className="plain review-expand"
        aria-expanded={expanded}
        aria-controls="review-fields"
        onClick={() => expand(!expanded)}
      >
        {expanded ? t('Hide settings', '收起设置') : t('Edit keywords', '编辑关键词')}
        <ChevronDown size={16} aria-hidden />
      </button>
      <div id="review-fields" className={expanded ? 'is-expanded' : ''}>
        <p>
          {t(
            'Hold new or edited topics and replies for approval if the title or text contains a keyword.',
            '新发布或编辑的主题和回复，标题或正文含有任一关键词时，须经审核才能公开。',
          )}
        </p>
        <div>
          <div className="bar">
            <label htmlFor="review-words">{t('Keywords', '关键词')}</label>
            <small>{keywords.length} / 200</small>
          </div>
          <textarea
            id="review-words"
            rows={6}
            value={text}
            disabled={busy}
            aria-describedby="review-hint"
            aria-invalid={!!invalid}
            spellCheck={false}
            autoCapitalize="off"
            onChange={(e) => setText(e.target.value)}
          />
          <small id="review-hint">
            {t(
              'One per line, up to 80 characters each. Matching ignores case.',
              '每行一个，最多 80 个字符，不区分大小写。',
            )}
          </small>
        </div>
        {saved.enabled && !enabled && (
          <small>
            {t('Items already in the queue still need a decision.', '已进入队列的内容仍需审核。')}
          </small>
        )}
        <ErrorNote error={invalid || error} />
        <button className="primary" disabled={busy || !changed || !!invalid}>
          {busy ? t('Saving…', '保存中…') : t('Save changes', '保存更改')}
        </button>
      </div>
      {changed && !busy && <small className="review-unsaved">{t('Unsaved changes', '更改尚未保存')}</small>}
      {success && (
        <small role="status" className="review-success">
          <Check size={16} aria-hidden />
          {saved.enabled
            ? t('Saved. Keyword review is on.', '已保存，关键词审核已开启。')
            : t('Saved. Keyword review is off.', '已保存，关键词审核已关闭。')}
        </small>
      )}
    </form>
  );
}

function RequestState({ error, retry }) {
  const { t } = useForum();
  return (
    <div className="review-message">
      <Loading error={error} />
      {error && (
        <button className="outline" onClick={retry}>
          {t('Retry', '重试')}
        </button>
      )}
    </div>
  );
}

function Submission({ item, busy, approve, reject }) {
  const { t, lang, state } = useForum();
  const category = state.categories.find((c) => c.id === item.categoryId);
  const reply = item.kind === 'reply';
  const [full, showFull] = useState(false);
  const [allWords, showAllWords] = useState(false);
  const excerpt = item.body.slice(0, 600).split('\n', 10).join('\n');
  const matches = allWords ? item.matchedKeywords : item.matchedKeywords.slice(0, 3);
  return (
    <article className="review-post">
      <div className="review-byline">
        <Avatar person={item.author} />
        <div>
          <strong>{item.author.name}</strong>
          <small>
            <time dateTime={item.createdAt}>{date(item.createdAt, lang, true)}</time>
          </small>
        </div>
        <div className="review-context">
          <span>{reply ? t('Reply', '回复') : t('Topic', '主题')}</span>
          {category && (
            <span>
              <Dot color={category.color} />
              {category.name}
            </span>
          )}
        </div>
      </div>
      <h3>
        {reply && <span>{t('Reply to ', '回复主题 ')}</span>}
        {item.title}
      </h3>
      {item.body && (
        <p className="review-body" dir="auto">
          {full || item.body === excerpt ? item.body : excerpt + '…'}
        </p>
      )}
      {item.body !== excerpt && (
        <button className="link" aria-expanded={full} onClick={() => showFull(!full)}>
          {full ? t('Show less', '收起正文') : t('Read full text', '展开全文')}
        </button>
      )}
      <MediaList media={item.media} />
      <div className="review-bottom">
        <div className="review-matches">
          <span>{t('Matched', '命中词')}</span>
          {matches.map((word) => (
            <mark key={word}>{word}</mark>
          ))}
          {item.matchedKeywords.length > 3 && (
            <button className="link" aria-expanded={allWords} onClick={() => showAllWords(!allWords)}>
              {allWords
                ? t('Show less', '收起')
                : t('Show all', '全部') + ' (' + item.matchedKeywords.length + ')'}
            </button>
          )}
        </div>
        <div className="actions">
          <button className="outline review-reject" disabled={busy} onClick={reject}>
            <X size={16} aria-hidden />
            {t('Reject', '拒绝')}
          </button>
          <button className="primary" disabled={busy} onClick={approve}>
            <Check size={17} aria-hidden />
            {t('Approve', '通过')}
          </button>
        </div>
      </div>
    </article>
  );
}

function Queue() {
  const { t, refresh } = useForum();
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [rejectId, setRejectId] = useState(null);
  const [notice, setNotice] = useState(null);
  const { run, busy, error, setError } = useAction();
  const { data, error: loadError, reload } = useLoad(base + '?page=' + page, version);
  const selected = data?.items.find((item) => item.reviewId === rejectId);

  // Keep the current page and any media playback intact during background checks.
  useEffect(() => {
    const update = () => {
      if (!document.hidden) reload();
    };
    const timer = setTimeout(update, 8000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [data, loadError, reload]);
  useEffect(() => {
    if (loadError) setRejectId(null);
    if (!data) return;
    if (!data.items.length && page > 1) setPage(Math.max(1, Math.ceil(data.total / data.pageSize)));
    if (rejectId && !selected && !busy) {
      setRejectId(null);
      setNotice(['This submission is no longer pending.', '该内容已不在待审队列。']);
    }
  }, [data, loadError, page, selected, rejectId, busy]);

  function cancel() {
    if (busy) return;
    setError('');
    setRejectId(null);
  }
  function decide(item, decision) {
    run(async () => {
      setNotice(null);
      try {
        await api(base + '/' + item.kind + '/' + item.id, 'POST', { decision, reviewId: item.reviewId });
        setNotice(
          decision === 'approve'
            ? ['Approved.', '审核已通过。']
            : [
                'Rejected and removed. The author can see the decision in My topics.',
                '已拒绝并移除，作者可在「我的主题」查看结果。',
              ],
        );
      } catch (e) {
        if (e.error !== 'review_closed' && e.status !== 404) throw e;
        setNotice(['This submission is no longer pending.', '该内容已不在待审队列。']);
      }
      setRejectId(null);
      setVersion((v) => v + 1);
      await refresh();
    });
  }
  return (
    <section className="console-surface review-queue" aria-labelledby="review-pending">
      <div className="bar review-header">
        <h2 id="review-pending">
          {t('Pending', '待审核')}
          {data && <span aria-live="polite">{data.total}</span>}
        </h2>
        <button className="plain" disabled={busy} onClick={reload}>
          <RefreshCw size={15} aria-hidden />
          {t('Refresh', '刷新')}
        </button>
      </div>
      {notice && (
        <div role="status" className="review-notice">
          {t(...notice)}
        </div>
      )}
      {!selected && <ErrorNote error={error} />}
      {!data ? (
        <RequestState error={loadError} retry={reload} />
      ) : !data.items.length ? (
        <div className="review-message">
          <Inbox size={36} strokeWidth={1.6} aria-hidden />
          <h3>{t('No pending posts', '暂无待审核内容')}</h3>
          <p>
            {t(
              'Topics and replies that match your keywords will appear here.',
              '命中关键词的主题和回复会显示在这里。',
            )}
          </p>
        </div>
      ) : (
        <>
          {data.items.map((item) => (
            <Submission
              key={item.reviewId}
              item={item}
              busy={busy}
              approve={() => decide(item, 'approve')}
              reject={() => {
                setError('');
                setNotice(null);
                setRejectId(item.reviewId);
              }}
            />
          ))}
          <Pager result={data} setPage={setPage} />
        </>
      )}
      {selected && (
        <Modal
          title={
            selected.kind === 'topic'
              ? t('Reject topic?', '拒绝该主题？')
              : t('Reject reply?', '拒绝该回复？')
          }
          initialFocus=".review-cancel"
          className="review-confirm"
          close={cancel}
        >
          <strong>{selected.title}</strong>
          <small>{selected.author.name}</small>
          <p>
            {selected.kind === 'topic'
              ? t(
                  'This permanently deletes the topic, replies and attachments.',
                  '该主题、所有回复和附件都将被永久删除。',
                )
              : t('This permanently deletes the reply and its attachments.', '该回复及其附件将被永久删除。')}
            {t(' The author will see “Rejected” in My topics.', '作者将在「我的主题」中看到「已拒绝」。')}
          </p>
          <ErrorNote error={error} />
          <div className="actions">
            <button className="outline review-cancel" disabled={busy} onClick={cancel}>
              {t('Cancel', '取消')}
            </button>
            <button className="primary" disabled={busy} onClick={() => decide(selected, 'reject')}>
              {t('Reject and delete', '拒绝并删除')}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

export function Review() {
  const { t } = useForum();
  const { data, error, reload } = useLoad(base + '/settings');
  return (
    <div className="review">
      <aside className="console-surface review-settings" aria-label={t('Keyword settings', '关键词设置')}>
        {data ? <KeywordRules initial={data} /> : <RequestState error={error} retry={reload} />}
      </aside>
      <Queue />
    </div>
  );
}

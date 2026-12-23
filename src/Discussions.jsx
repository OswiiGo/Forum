import React, { useEffect, useState } from 'react';
import { MessageCircle, FolderInput, Gem, ArrowLeft, PenLine, Send, MessagesSquare } from 'lucide-react';
import { useForum, api, useAction, useLoad, Loading, ErrorNote, Modal, Pager, date } from './ui';
import { accessKey, canModerate, MoveTopic, topicActions } from './moderatorAccess';
import { MediaList, MediaPicker, useAttachments } from './Media';
import { RemovePost, ReplyReviews, ReviewBadge, useReviewRefresh } from './MyReviews';

import { Category, FeedList, Flags, FollowButton, ProfileLink, PostActions } from './Social';

function MyTopics({ data, reload }) {
  const { t, lang } = useForum();
  return (
    <div className="topics">
      {data.topics.map((topic) => {
        const time = topic.updatedAt ?? topic.createdAt;
        const rejected = topic.reviewStatus === 'rejected';
        return (
          <div key={topic.id} className="my-topic-row">
            <a href={'#/topic/' + topic.id}>
              <div className="my-review-head">
                <ReviewBadge status={topic.reviewStatus} />
                <time dateTime={time}>{date(time, lang, true)}</time>
              </div>
              <h3>{topic.title}</h3>
              {rejected ? (
                <small>
                  {t(
                    'Your topic was rejected. The content has been removed.',
                    '主题未通过审核，内容已删除。',
                  )}
                </small>
              ) : (
                <div className="meta">
                  <Category categoryId={topic.categoryId} />
                  {topic.reviewStatus === 'pending' ? (
                    <span className="my-review-visibility">
                      {t('Visible to you and administrators only', '仅你和管理员可见')}
                    </span>
                  ) : (
                    <span className="line">
                      <MessageCircle size={15} aria-label={t('Replies', '回复')} />
                      {topic.replyCount}
                    </span>
                  )}
                  <Flags topic={topic} />
                </div>
              )}
            </a>
            <RemovePost item={topic} onRemoved={reload} />
          </div>
        );
      })}
    </div>
  );
}

export function Topics() {
  const { state, t, path, id, search, newTopic, login } = useForum();
  const { user, categories } = state;
  const mine = path === 'mine';
  const reviews = mine && id === 'replies';
  const privateList = ['mine', 'saved'].includes(path),
    category = path === 'category' && categories.find((c) => c.id === +id);
  const title =
    category?.name ||
    {
      mine: t('My topics', '我的主题'),
      saved: t('Saved', '我的收藏'),
      search: t('Search results', '搜索结果'),
    }[path] ||
    t('All discussions', '全部讨论');
  const [sort, setSort] = useState(privateList ? path : 'latest'),
    [page, setPage] = useState(1);
  const params = new URLSearchParams({ sort, page, q: search });
  if (category) params.set('category', id);
  const url = reviews ? 'my/reviews?page=' + page : 'topics?' + params;
  const { data, error, reload } = useLoad(privateList && !user ? null : url, user?.id);
  useReviewRefresh(
    mine && (data?.topics ?? data?.items)?.some((item) => item.reviewStatus === 'pending'),
    reload,
  );
  useEffect(() => {
    if (mine && data && page > 1 && (page - 1) * data.pageSize >= data.total)
      setPage(Math.max(1, Math.ceil(data.total / data.pageSize)));
  }, [mine, data, page]);
  return (
    <>
      <div className="bar topic-heading">
        <div>
          <h1>{title}</h1>
          {category?.description && <p>{category.description}</p>}
        </div>
        <div className="topic-actions">
          {!privateList && (
            <select
              className="sort"
              aria-label={t('Sort by', '排序')}
              value={sort}
              onChange={(e) => {
                setPage(1);
                setSort(e.target.value);
              }}
            >
              <option value="latest">{t('Latest', '最新动态')}</option>
              <option value="newest">{t('Newest', '最新发布')}</option>
              <option value="popular">{t('Popular', '热门讨论')}</option>
              <option value="unanswered">{t('Unanswered', '暂无回复')}</option>
            </select>
          )}
          {user?.role !== 'admin' && (
            <button onClick={newTopic} className="primary mobile-new">
              <PenLine size={17} />
              {t('New topic', '发布主题')}
            </button>
          )}
        </div>
      </div>
      {mine && user && (
        <nav className="tabs my-review-tabs" aria-label={title}>
          <a href="#/mine" className={!reviews ? 'active' : ''} aria-current={!reviews ? 'page' : undefined}>
            {t('Topics', '主题')}
          </a>
          <a
            href="#/mine/replies"
            className={reviews ? 'active' : ''}
            aria-current={reviews ? 'page' : undefined}
          >
            {t('Reply reviews', '回复审核记录')}
          </a>
        </nav>
      )}
      {privateList && !user ? (
        <button className="primary" onClick={login}>
          {t('Sign in', '登录')}
        </button>
      ) : !data ? (
        <Loading error={error} />
      ) : (
        <>
          {reviews ? (
            <ReplyReviews items={data.items} reload={reload} />
          ) : mine ? (
            <MyTopics data={data} reload={reload} />
          ) : (
            <FeedList
              topics={data.topics}
              reload={reload}
              compact={path === 'discussions' || !!category}
              showActivity={sort === 'latest'}
            />
          )}
          {!reviews && !data.topics.length && (
            <section className="empty">
              <MessagesSquare size={39} strokeWidth={1.5} />
              <h2>
                {search
                  ? t('No matching topics', '未找到相关主题')
                  : path === 'saved'
                    ? t('Nothing saved yet', '暂无收藏')
                    : t('No discussions yet', '暂时还没有主题')}
              </h2>
              {path === 'saved' || search || user?.role === 'admin' ? (
                <a href="#/discussions" className="link">
                  {t('Browse all discussions', '浏览全部讨论')}
                </a>
              ) : (
                <button className="outline" onClick={newTopic}>
                  {t('Start a discussion', '发起讨论')}
                </button>
              )}
            </section>
          )}
          <Pager result={data} setPage={setPage} />
        </>
      )}
    </>
  );
}
export function Composer({ topic, reply, done, authorMove = false, onQueued }) {
  const {
      t,
      state: { categories, user },
      id,
      path,
      setModal,
      refresh,
      navigate,
    } = useForum(),
    { busy, run, error } = useAction();
  const edit = topic || reply;
  const files = useAttachments(edit?.media);
  const chooseCategory = !topic || user.role === 'admin' || authorMove;
  function close() {
    if (busy) return;
    if (done) done(false);
    else setModal('');
  }
  async function publish(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const input = { body: form.get('body') };
    if (!reply) {
      input.title = form.get('title');
      if (chooseCategory) input.categoryId = Number(form.get('category'));
      if (topic && user.role === 'admin') input.membersOnly = form.has('membersOnly');
    }
    run(async () => {
      const result = await files.save((media) =>
        api(
          reply ? 'replies/' + reply.id : topic ? 'topics/' + topic.id : 'topics',
          edit ? 'PATCH' : 'POST',
          { ...input, media },
        ),
      );
      const pending = (result.topic || result.reply)?.reviewStatus === 'pending';
      if (done) done(true, pending, result.reply?.id);
      else setModal('');
      if (pending && !reply && (!topic || topic.author.id === user.id)) {
        // A submission from My topics itself must return to its first page too.
        if (path === 'mine' && !id) onQueued?.(result.topic.id);
        else navigate('/#/mine');
        window.scrollTo(0, 0);
      } else if (!done) location.hash = '/topic/' + result.topic.id;
      await refresh();
    });
  }
  return (
    <Modal
      title={
        reply ? t('Edit reply', '编辑回复') : topic ? t('Edit topic', '编辑主题') : t('New topic', '发布主题')
      }
      close={close}
    >
      <form onSubmit={publish}>
        {!reply && (
          <>
            <label>
              {t('Title', '标题')}
              <input
                disabled={busy}
                required
                minLength={2}
                maxLength={140}
                name="title"
                defaultValue={topic?.title}
              />
            </label>
            {chooseCategory && (
              <label>
                {t('Category', '版块')}
                <select
                  name="category"
                  disabled={busy}
                  defaultValue={topic?.categoryId || (path === 'category' ? id : categories[0]?.id)}
                >
                  {categories.map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        <label>
          {files.items.length ? t('Message (optional)', '正文（选填）') : t('Message', '正文')}
          <textarea
            required={!files.items.length}
            onPaste={files.paste}
            name="body"
            rows="5"
            maxLength={20000}
            defaultValue={edit?.body}
            disabled={busy}
          />
        </label>
        <MediaPicker picker={files} busy={busy} />
        {topic && user.role === 'admin' && (
          <label className="check">
            <input name="membersOnly" type="checkbox" disabled={busy} defaultChecked={topic.membersOnly} />
            {t('Members only · title stays public', '会员专属 · 标题仍公开')}
          </label>
        )}
        <ErrorNote error={error} />
        <div className="actions">
          <button type="button" className="plain" onClick={close} disabled={busy}>
            {t('Cancel', '取消')}
          </button>
          <button className="primary" disabled={busy}>
            {edit ? t('Save', '保存') : t('Publish', '发布')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Thread() {
  const { state } = useForum();
  return <TopicThread key={accessKey(state)} />;
}
function TopicThread() {
  const { t, lang, state, id, refresh, login, replyRequested } = useForum();
  const { user } = state;
  const [page, setPage] = useState(1),
    [edit, setEdit] = useState(null),
    [reviewNotice, setReviewNotice] = useState('');
  const { data, reload, error: loadError } = useLoad('topics/' + id + '?page=' + page, user?.id);
  const { run, error, busy: changing } = useAction();
  const posting = useAction();
  const busy = changing || posting.busy;
  const replyFiles = useAttachments();
  useReviewRefresh(
    !busy &&
      !edit &&
      (data?.topic.reviewStatus === 'pending' || data?.myReviews?.some((r) => r.reviewStatus === 'pending')),
    reload,
  );
  if (reviewNotice === 'topic')
    return (
      <>
        <a className="line back" href="#/discussions">
          <ArrowLeft size={18} />
          {t('All discussions', '全部讨论')}
        </a>
        <p role="status" className="note">
          {t('This topic was sent to an administrator for review.', '此主题已提交管理员审核。')}
        </p>
      </>
    );
  if (!data) return <Loading error={loadError} />;
  const { topic, replies } = data,
    actions = topicActions(state, topic, true),
    locked = topic.locked,
    pending = topic.reviewStatus === 'pending',
    rejected = topic.reviewStatus === 'rejected';
  const path = 'topics/' + id;
  const change = (action, method = 'POST', body = {}) =>
    user
      ? run(async () => {
          await api(path + action, method, body);
          reload();
        })
      : login();
  function controls(item, reply = false) {
    if (topic.restricted || !user) return null;
    const own = user.id === item.author.id;
    const editable = reply
      ? (own && !topic.locked) || canModerate(state, topic.categoryId, 'editReplies')
      : actions.edit;
    const removable = reply ? own || canModerate(state, topic.categoryId, 'deleteReplies') : actions.remove;
    if (!editable && !removable) return null;
    return (
      <span className="controls">
        {editable && (
          <button
            aria-label={t('Edit', '编辑')}
            className="icon"
            disabled={busy}
            onClick={() => setEdit(reply ? { reply: item } : { topic, authorMove: actions.categoryInEditor })}
          >
            <PenLine size={17} />
          </button>
        )}
        {removable && (
          <RemovePost
            item={item}
            reply={reply}
            disabled={busy}
            onRemoved={() => {
              if (!reply) location.hash = pending || rejected ? '/mine' : '/';
              else if (replies.length === 1 && page > 1) setPage(page - 1);
              else reload();
            }}
          />
        )}
      </span>
    );
  }
  function author(item, reply = false) {
    return (
      <div className="author">
        <ProfileLink person={item.author}>
          <small>{date(item.createdAt, lang, true)}</small>
        </ProfileLink>
        {!reply && !pending && !rejected && <FollowButton person={item.author} onChanged={reload} />}
        {controls(item, reply)}
      </div>
    );
  }
  function reply(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const body = form.body.value;
    posting.run(async () => {
      const result = await replyFiles.save((media) => api(path + '/replies', 'POST', { body, media }));
      form.reset();
      replyFiles.reset();
      setReviewNotice(result.reply.reviewStatus === 'pending' ? result.reply.id : '');
      if (result.reply.reviewStatus !== 'pending')
        setPage(Math.ceil((topic.replyCount + 1) / (data.pageSize || 50)));
      reload();
      await refresh();
    });
  }
  function finishEdit(changed, sentForReview, replyId) {
    setEdit(null);
    if (!changed) return;
    if (sentForReview && (edit.topic || edit.reply)?.author.id !== user.id)
      setReviewNotice(edit.topic ? 'topic' : 'reply');
    else setReviewNotice(sentForReview ? replyId : '');
    reload();
  }
  return (
    <article>
      <a className="line back" href={pending || rejected ? '#/mine' : '#/discussions'}>
        <ArrowLeft size={18} />
        {pending || rejected ? t('My topics', '我的主题') : t('All discussions', '全部讨论')}
      </a>
      <div className="line">
        <Category categoryId={topic.categoryId} />
        <Flags topic={topic} />
      </div>
      <h1>{topic.title}</h1>
      {author(topic)}
      <ErrorNote error={error} />
      {pending || rejected ? (
        <>
          <div className="my-review-note note" role="status">
            <ReviewBadge status={topic.reviewStatus} />
            <span>
              {rejected
                ? t('This topic was rejected and its content was removed.', '此主题未通过审核，内容已删除。')
                : t(
                    'Only the author and administrators can see this topic until it is approved.',
                    '审核通过前，仅作者和管理员可见此主题。',
                  )}
            </span>
          </div>
          {pending && (
            <>
              {topic.body && <p className="body">{topic.body}</p>}
              <MediaList media={topic.media} />
            </>
          )}
        </>
      ) : topic.restricted ? (
        <section className="empty">
          <Gem size={32} />
          <h2>{t('A membership unlocks this conversation.', '拥有会员资格即可阅读此主题和回复。')}</h2>
          <a className="primary" href="#/membership">
            {t('View membership', '查看会员资格')}
          </a>
        </section>
      ) : (
        <>
          {topic.body && <p className="body">{topic.body}</p>}
          <MediaList media={topic.media} />
          <PostActions item={topic} thread disabled={busy} />
          {(actions.pin || actions.lock || actions.destinations.length > 0) && (
            <div className="toolbar">
              {actions.pin && (
                <button
                  className="plain"
                  disabled={busy}
                  onClick={() => change('', 'PATCH', { pinned: !topic.pinned })}
                >
                  {topic.pinned ? t('Unpin', '取消置顶') : t('Pin', '置顶')}
                </button>
              )}
              {actions.lock && (
                <button
                  className="plain"
                  disabled={busy}
                  onClick={() => change('', 'PATCH', { locked: !topic.locked })}
                >
                  {topic.locked ? t('Unlock', '解除锁定') : t('Lock', '锁定')}
                </button>
              )}
              {actions.destinations.length > 0 && (
                <button className="plain" disabled={busy} onClick={() => setEdit({ move: true })}>
                  <FolderInput size={17} aria-hidden />
                  {t('Move topic', '移动主题')}
                </button>
              )}
            </div>
          )}
          <h2>
            {t('Replies', '回复')} · {topic.replyCount}
          </h2>
          {replies.map((r) => (
            <section className="reply" key={r.id}>
              {author(r, true)}
              {r.body && <p className="body">{r.body}</p>}
              <MediaList media={r.media} />
              <PostActions item={r} reply disabled={busy} />
            </section>
          ))}
          <Pager result={data} setPage={setPage} />
          {reviewNotice === 'reply' && (
            <p className="note" role="status">
              {t('This reply was sent to an administrator for review.', '此回复已提交管理员审核。')}
            </p>
          )}
          <ReplyReviews items={data.myReviews} reload={reload} inline submitted={reviewNotice} />
          {user?.role === 'admin' ? null : locked ? (
            <p>{t('This discussion is locked.', '此主题已锁定。')}</p>
          ) : user ? (
            <form onSubmit={reply}>
              <textarea
                rows={4}
                autoFocus={replyRequested}
                disabled={busy}
                required={!replyFiles.items.length}
                onPaste={replyFiles.paste}
                aria-label={t('Reply', '回复')}
                placeholder={t('Write a reply…', '写下你的回复…')}
                name="body"
                maxLength={20000}
              />
              <MediaPicker picker={replyFiles} busy={busy} />
              <ErrorNote error={posting.error} />
              <div className="actions">
                <button disabled={busy} className="primary">
                  <Send size={17} />
                  {t('Reply', '回复')}
                </button>
              </div>
            </form>
          ) : (
            <button className="primary" onClick={login}>
              {t('Sign in to reply', '登录后回复')}
            </button>
          )}
        </>
      )}
      {edit?.move ? (
        <MoveTopic topic={topic} destinations={actions.destinations} done={finishEdit} />
      ) : (
        edit && <Composer {...edit} done={finishEdit} />
      )}
    </article>
  );
}

import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  CalendarDays,
  Check,
  Gem,
  Heart,
  LockKeyhole,
  MessageCircle,
  MessagesSquare,
  Paperclip,
  PenLine,
  Pin,
  Repeat2,
  Share,
  UserRoundPlus,
  UsersRound,
} from 'lucide-react';
import {
  api,
  Avatar,
  date,
  Dot,
  ErrorNote,
  Loading,
  Member,
  Modal,
  Pager,
  useAction,
  useForum,
  useLoad,
} from './ui';
import { MediaList } from './Media';
import { AvatarButton } from './AvatarEditor';
import './social.css';

const profilePath = (id) => '#/profile/' + id;
const topicPath = (id) => '#/topic/' + id;

export function ProfileLink({ person, className = '', children }) {
  return (
    <a className={'profile-link ' + className} href={profilePath(person.id)}>
      <Avatar person={person} />
      <span className="profile-info">
        <Member person={person} />
        {children}
      </span>
    </a>
  );
}

export function FollowButton({ person, onChanged }) {
  const {
    state: { user },
    login,
    t,
  } = useForum();
  const { busy, error, run } = useAction();
  const [change, setChange] = useState();
  if (!person || user?.id === person.id) return null;
  const following = change?.source === person ? change.following : !!person.following;
  const label = following ? t('Unfollow', '取消关注') : t('Follow', '关注');
  function toggle() {
    if (!user) return login();
    run(async () => {
      const { profile } = await api('profiles/' + person.id + '/follow', 'POST');
      setChange({ source: person, following: profile.following });
      onChanged?.();
    });
  }
  return (
    <div className="social-follow">
      <button
        type="button"
        className="follow-button"
        aria-pressed={following}
        disabled={busy}
        aria-label={label + ' ' + person.name}
        title={label}
        onClick={toggle}
      >
        {following ? <Check aria-hidden size={15} /> : <UserRoundPlus aria-hidden size={15} />}
        {following ? t('Following', '已关注') : t('Follow', '关注')}
      </button>
      <ErrorNote error={error} />
    </div>
  );
}

function ShareLink({ topic }) {
  const { t } = useForum();
  const [copied, setCopied] = useState(false),
    [manual, setManual] = useState(false);
  const url = location.origin + '/' + topicPath(topic.id);
  const label = t('Copy link', '复制链接');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setManual(true);
    }
  }
  return (
    <div className="social-share-wrap">
      <button className="social-share" type="button" onClick={copy} aria-label={label} title={label}>
        {copied ? <Check size={18} /> : <Share size={18} />}
      </button>
      {copied && (
        <span className="social-status" role="status">
          {t('Link copied', '链接已复制')}
        </span>
      )}
      {manual && (
        <Modal title={label} className="social-link-copy" close={() => setManual(false)} initialFocus="input">
          <label>
            {t('Topic link', '主题链接')}
            <input
              readOnly
              value={url}
              onClick={(e) => e.target.select()}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <small>
            {t('Select and copy the link to share this topic.', '选中并复制链接，即可分享主题。')}
          </small>
        </Modal>
      )}
    </div>
  );
}

const compactCount = (number, lang) =>
  number < 1000
    ? number
    : new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format(number);

function Reaction({ action, label, active, Icon, count, ...props }) {
  const { lang } = useForum();
  const title = count === undefined ? label : label + ' · ' + count;
  return (
    <button
      type="button"
      className={'social-' + action}
      aria-label={title}
      title={title}
      aria-pressed={!!active}
      {...props}
    >
      <Icon size={18} aria-hidden fill={active && action !== 'repost' ? 'currentColor' : 'none'} />
      {count !== undefined && <span>{compactCount(count, lang)}</span>}
    </button>
  );
}

// Use the mutation's authoritative counts until a fresh server snapshot arrives.
// A change belongs to one post object and never leaks to another identity or tab.
export function PostActions({ item, reply = false, thread = false, onChanged, disabled = false }) {
  const {
    state: { user },
    lang,
    t,
    login,
  } = useForum();
  const { run, busy, error } = useAction();
  const [change, setChange] = useState();
  if (item.reviewStatus && item.reviewStatus !== 'published') return null;
  const current = change?.source === item ? change.value : item;
  const blocked = busy || disabled;
  function toggle(action) {
    if (!user) return login();
    run(async () => {
      const result = await api((reply ? 'replies/' : 'topics/') + item.id + '/' + action, 'POST');
      setChange({ source: item, value: reply ? result.reply : result.topic });
      onChanged?.(action, item);
    });
  }
  const canRespond = !item.locked && user?.role !== 'admin' && !item.restricted;
  const replies = t('Replies', '回复') + ' · ' + item.replyCount;
  return (
    <>
      <div className={'social-actions' + (reply ? ' reply-actions' : '') + (thread ? ' thread-actions' : '')}>
        {!reply && !thread && (
          <a
            href={topicPath(item.id) + (canRespond && user ? '?reply=1' : '')}
            title={replies}
            aria-label={replies}
          >
            <MessageCircle size={18} aria-hidden />
            <span>{compactCount(item.replyCount, lang)}</span>
          </a>
        )}
        {!reply && (!item.restricted || current.reposted) && user?.role !== 'admin' && (
          <Reaction
            action="repost"
            label={current.reposted ? t('Undo repost', '取消转发') : t('Repost', '转发')}
            active={current.reposted}
            Icon={Repeat2}
            count={current.repostCount}
            disabled={blocked}
            onClick={() => toggle('repost')}
          />
        )}
        {!item.restricted && (
          <Reaction
            action="like"
            label={current.liked ? t('Unlike', '取消点赞') : t('Like', '点赞')}
            active={current.liked}
            Icon={Heart}
            count={current.likeCount}
            disabled={blocked}
            onClick={() => toggle('like')}
          />
        )}
        {!reply && (
          <>
            <Reaction
              action="save"
              label={current.saved ? t('Remove bookmark', '取消收藏') : t('Save', '收藏')}
              active={current.saved}
              Icon={Bookmark}
              disabled={blocked}
              onClick={() => toggle('save')}
            />
            <ShareLink topic={item} />
          </>
        )}
      </div>
      <ErrorNote error={error} />
    </>
  );
}

function PostTime({ stamp }) {
  const { lang, t } = useForum();
  const elapsed = Math.max(0, Date.now() - Date.parse(stamp)) / 60000;
  const minutes = Math.floor(elapsed);
  const hours = Math.floor(elapsed / 60);
  return (
    <time dateTime={stamp} title={date(stamp, lang, true)}>
      {elapsed < 1
        ? t('Now', '刚刚')
        : elapsed < 60
          ? minutes + t('m', '分钟前')
          : elapsed < 1440
            ? hours + t('h', '小时前')
            : date(stamp, lang)}
    </time>
  );
}
export function Flags({ topic }) {
  const { t } = useForum();
  return (
    <>
      {topic.pinned && <Pin size={16} aria-label={t('Pinned', '已置顶')} />}{' '}
      {topic.locked && <LockKeyhole size={16} aria-label={t('Locked', '已锁定')} />}{' '}
      {topic.membersOnly && (
        <span className="badge">
          <Gem size={13} />
          {t('Members', '会员专属')}
        </span>
      )}
    </>
  );
}
export function Category({ categoryId }) {
  const {
    state: { categories },
  } = useForum();
  const c = categories.find((x) => x.id === categoryId);
  return (
    c && (
      <span className="line">
        <Dot color={c.color} />
        {c.name}
      </span>
    )
  );
}

export function FeedList({ topics, reload, profileId, compact = false, showActivity = false }) {
  const {
    t,
    path,
    state: { user },
  } = useForum();
  function changed(action, topic) {
    if (
      (path === 'saved' && action === 'save') ||
      (action === 'repost' && (user?.id === profileId || user?.id === topic.repostedBy?.id))
    )
      reload();
  }
  return (
    <div className={compact ? 'feed-list discussion-list' : 'feed-list'}>
      {topics.map((topic) => {
        const { author, repostedBy, restricted } = topic;
        const href = topicPath(topic.id);
        const title = (
          <h3>
            <a className="feed-title" href={href}>
              {topic.title}
            </a>
          </h3>
        );
        const preview = topic.body.length > 420 ? topic.body.slice(0, 420) + '…' : topic.body;
        return (
          <article key={topic.id} className="feed-item" data-topic={topic.id}>
            {repostedBy && (
              <div className="feed-repost">
                <Repeat2 size={15} aria-hidden />
                <a href={profilePath(repostedBy.id)}>{repostedBy.name}</a>
                <span>{t('reposted', '转发了')}</span>
                {topic.repostedAt && <PostTime stamp={topic.repostedAt} />}
              </div>
            )}
            <div className="feed-heading">
              <div className="feed-byline">
                {compact && title}
                <ProfileLink person={author} className="feed-author" />
                <div className="feed-context">
                  {compact && showActivity && topic.replyCount > 0 ? (
                    <span>
                      {t('Last reply ', '最后回复 ')}
                      <PostTime stamp={topic.lastActivityAt} />
                    </span>
                  ) : (
                    <PostTime stamp={topic.createdAt} />
                  )}
                  <span aria-hidden>·</span>
                  <a href={'#/category/' + topic.categoryId}>
                    <Category categoryId={topic.categoryId} />
                  </a>
                  <Flags topic={topic} />
                  {compact && topic.media?.length > 0 && (
                    <Paperclip size={14} aria-label={t('Attachments', '附件')} />
                  )}
                </div>
              </div>
              {profileId !== author.id && <FollowButton person={author} onChanged={reload} />}
            </div>
            <div className="feed-content">
              {!compact && title}
              {restricted ? (
                <a className="feed-restricted" href={href}>
                  <LockKeyhole size={15} aria-hidden />
                  {t('View membership requirements', '查看会员要求')}
                </a>
              ) : (
                !compact && (
                  <>
                    {preview && (
                      <a className="feed-text" href={href}>
                        {preview}
                      </a>
                    )}
                    {topic.media?.length > 0 && (
                      <div className="feed-preview">
                        <MediaList media={topic.media.slice(0, 1)} />
                        {topic.media.length > 1 && (
                          <a href={href} className="link">
                            {t('View all attachments', '查看所有附件')} ({topic.media.length})
                          </a>
                        )}
                      </div>
                    )}
                  </>
                )
              )}
              <PostActions item={topic} onChanged={changed} />
            </div>
          </article>
        );
      })}
    </div>
  );
}

function SocialResults({ source, profile, refreshProfile, people = false, following = false }) {
  const {
    state: { user },
    t,
  } = useForum();
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad(
    source + (source.includes('?') ? '&' : '?') + 'page=' + page,
    user?.id,
  );
  useEffect(() => {
    if (data && page > 1 && data.total <= (page - 1) * data.pageSize)
      setPage(Math.max(1, Math.ceil(data.total / data.pageSize)));
  }, [data, page]);
  const refresh = () => {
    reload();
    refreshProfile?.();
  };
  if (!data) return <Loading error={error} />;
  if (!data.total)
    return (
      <section className="empty social-empty">
        {people || following ? (
          <UsersRound aria-hidden size={32} />
        ) : (
          <MessagesSquare aria-hidden size={32} />
        )}
        <h2>
          {people
            ? source.endsWith('/followers')
              ? t('No followers yet', '还没有粉丝')
              : t('Not following anyone yet', '暂未关注任何人')
            : following
              ? t('See posts from people you follow', '查看关注用户的动态')
              : profile
                ? t('No posts or reposts yet', '还没有发布或转发内容')
                : t('No posts yet', '暂无动态')}
        </h2>
        {following && (
          <p>
            {t(
              'Follow an author to see their topics and reposts here.',
              '关注作者后，就能在这里看到他们的主题和转发。',
            )}
          </p>
        )}
        {(people || profile || following) && (
          <a className="outline" href="#/">
            {t('Explore posts', '浏览动态')}
          </a>
        )}
      </section>
    );
  return (
    <>
      {people ? (
        data.users.map((person) => (
          <div className="profile-row" key={person.id}>
            <ProfileLink person={person} />
            <FollowButton person={person} onChanged={refresh} />
          </div>
        ))
      ) : (
        <FeedList topics={data.topics} reload={refresh} profileId={profile?.id} />
      )}
      <Pager
        result={data}
        setPage={(n) => {
          setPage(n);
          window.scrollTo(0, 0);
        }}
      />
    </>
  );
}

export function HomeFeed() {
  const {
    t,
    path,
    login,
    newTopic,
    state: { user },
  } = useForum();
  const following = path === 'following';
  return (
    <>
      <nav className="feed-tabs" aria-label={t('Home', '首页')}>
        <a href="#/" aria-current={!following ? 'page' : undefined}>
          {t('All posts', '全部动态')}
        </a>
        <a
          href="#/following"
          aria-current={following ? 'page' : undefined}
          onClick={(event) => {
            if (!user) {
              event.preventDefault();
              login();
            }
          }}
        >
          {t('Following', '正在关注')}
        </a>
        {user?.role !== 'admin' && (
          <button
            className="primary mobile-compose"
            type="button"
            onClick={newTopic}
            aria-label={t('New topic', '发布主题')}
          >
            <PenLine size={18} aria-hidden />
          </button>
        )}
      </nav>
      {following && !user ? (
        <section className="empty">
          <h2>{t('Sign in to see posts from people you follow.', '登录后查看关注用户的动态。')}</h2>
          <button type="button" onClick={login} className="primary">
            {t('Sign in', '登录')}
          </button>
        </section>
      ) : (
        <SocialResults following={following} source={'feed?scope=' + (following ? 'following' : 'all')} />
      )}
    </>
  );
}

export function Profile() {
  const {
    t,
    lang,
    id,
    profileView,
    state: { user },
  } = useForum();
  const { data, error, reload } = useLoad('profiles/' + id, user?.id);
  const profile = data?.profile;
  const base = profilePath(id);
  const view = profileView === 'followers' || profileView === 'following' ? profileView : '';
  const source = view ? 'profiles/' + id + '/' + view : 'feed?userId=' + id;
  return (
    <>
      <a href="#/" className="line back">
        <ArrowLeft size={17} aria-hidden />
        {t('Home', '首页')}
      </a>
      {!profile ? (
        <Loading error={error} />
      ) : (
        <>
          <section className="profile-head">
            <div className="profile-identity">
              {user?.id === profile.id ? <AvatarButton /> : <Avatar person={profile} />}
              <div>
                <h1>
                  <Member person={profile} />
                </h1>
                <small>
                  <CalendarDays size={15} aria-hidden />
                  {t('Joined ', '加入于 ')}
                  {date(profile.createdAt, lang)}
                </small>
              </div>
              <FollowButton person={profile} onChanged={reload} />
            </div>
            <nav className="feed-tabs profile-tabs" aria-label={t('Profile', '个人主页')}>
              <a href={base} aria-current={!view ? 'page' : undefined}>
                {t('Posts', '动态')}
              </a>
              <a href={base + '/following'} aria-current={view === 'following' ? 'page' : undefined}>
                <b>{profile.followingCount}</b> {t('Following', '关注')}
              </a>
              <a href={base + '/followers'} aria-current={view === 'followers' ? 'page' : undefined}>
                <b>{profile.followerCount}</b>{' '}
                {t(profile.followerCount === 1 ? 'Follower' : 'Followers', '粉丝')}
              </a>
            </nav>
          </section>
          <SocialResults
            source={source}
            profile={profile}
            people={!!view}
            refreshProfile={reload}
            key={source + (view === 'followers' && profile.following ? ':following' : '')}
          />
        </>
      )}
    </>
  );
}

import React, { useState } from 'react';
import { Users, MessageCircle, Reply, Gem, ArrowRight, RotateCw } from 'lucide-react';
import { Avatar, Dot, date, useForum, useLoad, Loading } from './ui';
import './overview.css';

function Totals({ stats }) {
  const { t } = useForum();
  return (
    <dl className="console-surface overview-stats">
      {[
        ['users', Users, t('Users', '用户')],
        ['topics', MessageCircle, t('Topics', '主题')],
        ['replies', Reply, t('Replies', '回复')],
        ['members', Gem, t('Memberships', '有效会员'), t('Active memberships', '有效会员')],
      ].map(([key, Icon, label, description]) => (
        <div key={key}>
          <dt title={description} aria-label={description}>
            <span>
              <Icon size={25} aria-hidden />
            </span>
            {label}
          </dt>
          <dd>{Number(stats[key]).toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}

function Activity({ activity }) {
  const { t, lang } = useForum();
  const [range, setRange] = useState(14);
  const days = activity.slice(-range);
  const max = Math.max(3, ...days.flatMap((day) => [day.topics, day.replies]));
  const step = Math.ceil(max / 3);
  const label = (value) =>
    new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(value));
  return (
    <section className="console-surface overview-activity">
      <div className="bar">
        <h2>{t('Activity', '社区活跃度')}</h2>
        <select
          aria-label={t('Time range', '统计时间范围')}
          value={range}
          onChange={(e) => setRange(Number(e.target.value))}
        >
          <option value={14}>{t('Last 14 days', '最近 14 天')}</option>
          <option value={7}>{t('Last 7 days', '最近 7 天')}</option>
        </select>
      </div>
      <div className="chart-legend">
        <span>{t('Topics', '主题')}</span>
        <span>{t('Replies', '回复')}</span>
      </div>
      <div className="overview-chart" data-range={range}>
        <div className="chart-rows" aria-hidden>
          {[3, 2, 1, 0].map((x) => (
            <div key={x}>
              <span>{new Intl.NumberFormat(lang, { notation: 'compact' }).format(x * step)}</span>
            </div>
          ))}
        </div>
        {days.map((day) => (
          <div
            key={day.date}
            className="chart-column"
            tabIndex={0}
            role="img"
            aria-label={[
              label(day.date),
              t('Topics', '主题') + ' ' + day.topics,
              t('Replies', '回复') + ' ' + day.replies,
            ].join(', ')}
          >
            <i style={{ height: (100 * day.topics) / (step * 3) + '%' }} />
            <i style={{ height: (100 * day.replies) / (step * 3) + '%' }} />
            <small>{label(day.date)}</small>
            <div className="chart-tip" aria-hidden>
              <strong>{label(day.date)} UTC</strong>
              <span>
                {t('Topics', '主题')} {day.topics}
              </span>
              <span>
                {t('Replies', '回复')} {day.replies}
              </span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
function CategoryCounts({ items, total }) {
  const { t } = useForum();
  return (
    <section className="console-surface overview-categories">
      <h2>{t('Categories', '版块分布')}</h2>
      <div>
        {items.map(({ id, name, color, topics }) => (
          <a key={id} href={'/console/discussions?category=' + id}>
            <Dot color={color} />
            <span>{name}</span>
            <div>
              <i style={{ width: (topics * 100) / Math.max(total, 1) + '%', background: color }} />
            </div>
            <strong>{topics}</strong>
          </a>
        ))}
        {!items.length && (
          <a href="/console/categories">
            {t('Add category', '添加版块')}
            <ArrowRight size={16} />
          </a>
        )}
      </div>
    </section>
  );
}
function Recent({ recent, categories }) {
  const { t, lang } = useForum();
  const lookup = new Map(categories.map((c) => [c.id, c]));
  return (
    <section className="console-surface overview-recent">
      <div className="bar">
        <h2>{t('Recent discussions', '最新讨论')}</h2>
        <a className="link" href="/console/discussions">
          {t('Manage', '管理')}
          <ArrowRight size={16} />
        </a>
      </div>
      {recent.length ? (
        <table>
          <thead>
            <tr>
              <th>{t('Discussion', '主题')}</th>
              <th>{t('Category', '版块')}</th>
              <th>{t('Replies', '回复')}</th>
              <th>{t('Last activity', '最后活跃')}</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((row) => {
              const cat = lookup.get(row.categoryId);
              return (
                <tr key={row.id}>
                  <td>
                    <a href={'/#/topic/' + row.id}>
                      <Avatar person={row.author} />
                      <div>
                        <strong>{row.title}</strong>
                        <small>{row.author.name}</small>
                      </div>
                    </a>
                  </td>
                  <td>
                    {cat && (
                      <span className="line">
                        <Dot color={cat.color} />
                        {cat.name}
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="line">
                      <MessageCircle size={15} />
                      {row.replyCount}
                    </span>
                  </td>
                  <td>
                    <time dateTime={row.lastActivityAt} title={date(row.lastActivityAt, lang, true)}>
                      {date(row.lastActivityAt, lang)}
                    </time>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p>{t('New discussions will appear here.', '发布主题后，此处将显示最新讨论。')}</p>
      )}
    </section>
  );
}
export function Overview() {
  const { t } = useForum();
  const [version, update] = useState(0);
  const { data, error } = useLoad('admin/overview', version);
  return (
    <div className="overview">
      <div className="bar">
        <h1>{t('Overview', '概览')}</h1>
        <button className="outline" onClick={() => update((v) => v + 1)} disabled={!data && !error}>
          <RotateCw size={16} />
          {t('Refresh', '刷新')}
        </button>
      </div>
      {!data ? (
        <Loading error={error} />
      ) : (
        <>
          <Totals stats={data.stats} />
          <div className="overview-pair">
            <Activity activity={data.activity} />
            <CategoryCounts items={data.categories} total={data.stats.topics} />
          </div>
          <Recent recent={data.recent} categories={data.categories} />
        </>
      )}
    </div>
  );
}

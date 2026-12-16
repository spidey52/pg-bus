// Overview: one toolbar line, a row of tiles (each opens the list behind it), the deliveries of the last 24 hours,
// then the subscriptions with their counts and the busiest topics. Fills the page; reloads every 5 s.
import { Alert, Group, Text, Tooltip } from '@mantine/core';
import { get } from './api';
import { fmtHour, fmtInt, zoneLabel } from './format';
import { SubState, Topics } from './status';
import { TableFooter, usePaged } from './TableFooter';
import { Card, Count, ListTable, Refresh, Spacer, Tile, When, useLoad, type Col } from './ui';
import { go } from './url';
import type { Hour, Stats, SubStat } from './types';

export function OverviewPage() {
  const { data, error, loading, updated, reload } = useLoad(() => Promise.all([get<Stats>('/stats'), get<Hour[]>('/stats/hourly')]), 5000, []);
  const [stats, hours] = data ?? [null, null];
  const t = stats?.totals;
  const subs = stats?.subscriptions ?? [];
  const pSubs = usePaged(subs);
  const pTopics = usePaged(stats?.topics ?? []);
  const noConsumer = subs.filter((s) => s.active && !s.consumers_online).length;

  const subCols: Col<SubStat>[] = [
    {
      key: 'name',
      label: 'Subscription',
      cell: (s) => (
        <div>
          <Text size="sm" fw={600}>
            {s.name}
          </Text>
          <Text size="xs" c="dimmed">
            {s.service} · {s.topics.join('  ')}
          </Text>
        </div>
      ),
    },
    { key: 'state', label: 'State', cell: (s) => <SubState s={s} /> },
    { key: 'cons', label: 'Consumers', num: true, cell: (s) => <Count n={s.consumers_online} /> },
    { key: 'wait', label: 'Waiting', num: true, cell: (s) => <Count n={s.pending - s.in_flight} tone={s.due ? 'warn' : undefined} /> },
    { key: 'retry', label: 'Retrying', num: true, cell: (s) => <Count n={s.retrying} tone="warn" /> },
    { key: 'dead', label: 'Dead', num: true, cell: (s) => <Count n={s.dead} tone="bad" /> },
    { key: 'done', label: 'Delivered 24 h', num: true, cell: (s) => fmtInt(s.delivered_24h) },
    { key: 'last', label: 'Last delivered', cell: (s) => <When t={s.last_delivered_at} ago /> },
  ];
  const topicCols: Col<Stats['topics'][number]>[] = [
    { key: 'topic', label: 'Topic', cell: (r) => <span className="mono">{r.topic}</span> },
    { key: 'n', label: 'Events', num: true, cell: (r) => fmtInt(r.n) },
    { key: 'last', label: 'Last', cell: (r) => <When t={r.last_at} ago /> },
  ];

  return (
    <div className="page-fill dash">
      <Group gap="xs" className="toolbar">
        <div className="toolbar-title">Overview</div>
        <Text size="sm" c="dimmed" truncate>
          {t ? `${fmtInt(t.clients)} services · ${subs.length} subscriptions` : ''}
        </Text>
        <Spacer />
        <Refresh loading={loading} at={updated} onClick={reload} every={5} />
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      <div className="tiles">
        <Tile label="Events, last hour" value={t ? fmtInt(t.events_1h) : '–'} onClick={() => go('/events')} />
        <Tile label="Events, 24 h" value={t ? fmtInt(t.events_24h) : '–'} onClick={() => go('/events')} />
        <Tile label="Waiting" value={t ? fmtInt(t.pending) : '–'} tone={t?.pending ? 'warn' : undefined} sub="not done yet" onClick={() => go('/deliveries', { status: 'pending' })} />
        <Tile label="Dead" value={t ? fmtInt(t.dead) : '–'} tone={t?.dead ? 'bad' : undefined} sub="out of tries" onClick={() => go('/deliveries', { status: 'dead' })} />
        <Tile label="Expired" value={t ? fmtInt(t.expired) : '–'} sub="past their deadline" onClick={() => go('/deliveries', { status: 'expired' })} />
        <Tile label="Failed tries, 24 h" value={t ? fmtInt(t.failed_tries_24h) : '–'} tone={t?.failed_tries_24h ? 'warn' : undefined} onClick={() => go('/deliveries', { status: 'retrying' })} />
        <Tile
          label="Consumers online"
          value={t ? fmtInt(t.consumers_online) : '–'}
          tone={noConsumer ? 'bad' : t?.consumers_online ? 'good' : undefined}
          sub={noConsumer ? `${noConsumer} subscription${noConsumer === 1 ? '' : 's'} with none` : 'connected in the last 90 s'}
          onClick={() => go('/subscriptions')}
        />
      </div>
      <div className="ov-grid">
        <Card
          area="chart"
          title={`Tries per hour, last 24 h (${zoneLabel()})`}
          right={
            <span className="legend">
              <span>
                <i style={{ background: 'var(--pb-bar)' }} />
                delivered
              </span>
              <span>
                <i style={{ background: 'var(--pb-bad)' }} />
                failed
              </span>
            </span>
          }
        >
          <HourBars hours={hours ?? []} />
        </Card>
        <Card area="subs" title={`Subscriptions · ${subs.length}`}>
          <ListTable
            cols={subCols}
            rows={pSubs.rows}
            rowKey={(s) => s.id}
            onRow={(s) => go(`/subscriptions/${s.id}`)}
            rowLabel={(s) => `Open ${s.name}`}
            empty={stats ? 'No subscriptions yet: a service declares them with bus.subscribe().' : 'Loading…'}
            footer={<TableFooter paged={pSubs} noun="subscriptions" />}
            dense
          />
        </Card>
        <Card area="topics" title="Topics, last 24 h">
          <ListTable
            cols={topicCols}
            rows={pTopics.rows}
            rowKey={(r) => r.topic}
            onRow={(r) => go('/events', { topic: r.topic })}
            rowLabel={(r) => `Events on ${r.topic}`}
            empty={stats ? 'No events in the last 24 hours.' : 'Loading…'}
            footer={<TableFooter paged={pTopics} noun="topics" />}
            dense
          />
        </Card>
      </div>
    </div>
  );
}

/** delivered and failed tries per hour, stacked; published on hover */
function HourBars({ hours }: { hours: Hour[] }) {
  if (!hours.length) return <Text size="sm" c="dimmed">Loading…</Text>;
  const max = Math.max(1, ...hours.map((h) => h.delivered + h.failed));
  const none = hours.every((h) => !h.delivered && !h.failed);
  const published = hours.reduce((n, h) => n + h.published, 0);
  const Z = zoneLabel();
  return (
    <>
      {none && (
        <Text size="sm" c="dimmed" ta="center" style={{ position: 'absolute', left: 0, right: 0, top: '45%' }}>
          No tries in the last 24 hours{published ? ` (${fmtInt(published)} published)` : ''}.
        </Text>
      )}
      <div className="bars">
        {hours.map((h) => (
          <Tooltip
            key={h.hour}
            label={
              <div>
                <div>
                  {fmtHour(h.hour)} {Z}
                </div>
                <div>published {fmtInt(h.published)}</div>
                <div>delivered {fmtInt(h.delivered)}</div>
                <div>failed {fmtInt(h.failed)}</div>
              </div>
            }
          >
            <div className="col">
              <span className="d" style={{ height: `${(h.delivered / max) * 100}%` }} />
              <span className="f" style={{ height: `${(h.failed / max) * 100}%` }} />
            </div>
          </Tooltip>
        ))}
      </div>
      <div className="bars-axis">
        {hours
          .filter((_, i) => i % 6 === 0)
          .map((h) => (
            <span key={h.hour}>{fmtHour(h.hour)}</span>
          ))}
        <span>now</span>
      </div>
    </>
  );
}

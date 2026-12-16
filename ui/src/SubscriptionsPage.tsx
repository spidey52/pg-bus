// Subscriptions: every subscription with its counts (from /stats) and its rules (from /subscriptions). One toolbar
// line: service, state, filter, reload. A row opens the subscription. Filters live in the URL (?service= ?state= ?q=).
import { useMemo } from 'react';
import { Alert, Group, SegmentedControl, Select, Text, Tooltip } from '@mantine/core';
import { get } from './api';
import { fmtDur, fmtInt } from './format';
import { SubState, Topics } from './status';
import { TableFooter, usePaged } from './TableFooter';
import { Count, Filter, ListTable, Refresh, Spacer, When, matches, useLoad, type Col } from './ui';
import { go, useParam } from './url';
import type { Stats, SubStat, Subscription } from './types';

type Row = SubStat & { rules?: Subscription };

const STATES = [
  { value: '', label: 'All' },
  { value: 'attention', label: 'Needs a look' },
  { value: 'healthy', label: 'Healthy' },
  { value: 'paused', label: 'Paused' },
];
const needsLook = (s: SubStat) => s.active && (!s.consumers_online || s.dead > 0 || s.retrying > 0);

export function SubscriptionsPage() {
  const [service, setService] = useParam('service');
  const [state, setState] = useParam('state');
  const [q, setQ] = useParam('q');
  const { data, error, loading, updated, reload } = useLoad(() => Promise.all([get<Stats>('/stats'), get<Subscription[]>('/subscriptions')]), 5000, []);
  const all = useMemo<Row[]>(() => {
    if (!data) return [];
    const rules = new Map(data[1].map((s) => [s.id, s]));
    return data[0].subscriptions.map((s) => ({ ...s, rules: rules.get(s.id) }));
  }, [data]);
  const rows = useMemo(
    () =>
      all.filter(
        (s) =>
          (!service || s.service === service) &&
          (!state || (state === 'paused' ? !s.active : state === 'attention' ? needsLook(s) : s.active && !needsLook(s))) &&
          matches(q, s.name, s.service, ...s.topics),
      ),
    [all, service, state, q],
  );
  const paged = usePaged(rows, `${service}|${state}|${q}`);
  const services = [...new Set(all.map((s) => s.service))].sort();
  const attention = all.filter(needsLook).length;

  const cols: Col<Row>[] = [
    { key: 'name', label: 'Subscription', cell: (s) => <Text size="sm" fw={600}>{s.name}</Text> },
    { key: 'service', label: 'Service', cell: (s) => s.service },
    { key: 'topics', label: 'Topics', cell: (s) => <Topics list={s.topics} /> },
    { key: 'state', label: 'State', cell: (s) => <SubState s={s} /> },
    { key: 'cons', label: 'Consumers', num: true, cell: (s) => <Count n={s.consumers_online} /> },
    { key: 'wait', label: 'Waiting', num: true, cell: (s) => <Count n={s.pending - s.in_flight} tone={s.due ? 'warn' : undefined} /> },
    { key: 'retry', label: 'Retrying', num: true, cell: (s) => <Count n={s.retrying} tone="warn" /> },
    { key: 'dead', label: 'Dead', num: true, cell: (s) => <Count n={s.dead} tone="bad" /> },
    { key: 'exp', label: 'Expired', num: true, cell: (s) => <Count n={s.expired} /> },
    { key: 'done', label: 'Delivered 24 h', num: true, cell: (s) => fmtInt(s.delivered_24h) },
    { key: 'last', label: 'Last delivered', cell: (s) => <When t={s.last_delivered_at} ago /> },
    {
      key: 'rules',
      label: 'Rules',
      cell: (s) =>
        s.rules ? (
          <Tooltip label={`${s.rules.ordered ? 'In order per key · ' : ''}${s.rules.maxAttempts} tries before dead · at most ${s.rules.maxInFlight} at once · expires ${fmtDur(s.rules.maxAgeSeconds)} after it was due`}>
            <Text size="xs" c="dimmed" className="nowrap">
              {s.rules.ordered ? 'ordered · ' : ''}
              {s.rules.maxAttempts}× · {s.rules.maxInFlight} at once · {fmtDur(s.rules.maxAgeSeconds)}
            </Text>
          </Tooltip>
        ) : null,
    },
  ];

  return (
    <div className="page-fill">
      <Group gap="xs" className="toolbar">
        <div className="toolbar-title">Subscriptions</div>
        <SegmentedControl
          size="xs"
          value={state}
          onChange={(v) => setState(v || null, true)}
          data={STATES.map((s) => (s.value === 'attention' ? { ...s, label: `Needs a look · ${attention}` } : s))}
        />
        <Select size="xs" w={170} placeholder="Every service" clearable searchable value={service || null} onChange={(v) => setService(v)} data={services} aria-label="Service" />
        <Spacer />
        <Filter q={q} setQ={(v) => setQ(v || null)} placeholder="Filter: name, topic" />
        <Refresh loading={loading} at={updated} onClick={reload} every={5} />
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      <ListTable
        cols={cols}
        rows={paged.rows}
        rowKey={(s) => s.id}
        onRow={(s) => go(`/subscriptions/${s.id}`)}
        rowLabel={(s) => `Open ${s.name}`}
        empty={!data ? 'Loading…' : all.length ? 'No subscription matches.' : 'No subscriptions yet: a service declares them in its code with bus.subscribe().'}
        footer={
          <TableFooter paged={paged} noun="subscriptions" of={all.length}>
            <Text size="xs" c="dimmed">
              declared by each service's code · here: pause, replay, send again, delete
            </Text>
          </TableFooter>
        }
      />
    </div>
  );
}

// Deliveries: one row per event per subscription, newest first, 50 at a time. One toolbar line: status, subscription,
// reload. A row opens its event in the drawer; Try now / Send again / Skip on the row. Filters live in the URL
// (?status= ?subscription=).
import { Alert, Button, Group, SegmentedControl, Select, Text, Tooltip } from '@mantine/core';
import { get } from './api';
import { zoneLabel } from './format';
import { DeliveryButtons } from './EventDrawer';
import { DeliveryBadge } from './status';
import { MoreFooter } from './TableFooter';
import { Count, ListTable, Refresh, Spacer, When, useCursorList, useLoad, type Col } from './ui';
import { openDialog, setParams, useParam } from './url';
import type { DeliveryRow, Subscription } from './types';

export const STATUSES = [
  { value: '', label: 'All' },
  { value: 'pending', label: 'Not done' },
  { value: 'leased', label: 'Handling' },
  { value: 'retrying', label: 'Retrying' },
  { value: 'dead', label: 'Dead' },
  { value: 'expired', label: 'Expired' },
  { value: 'delivered', label: 'Delivered' },
];

/** the columns both this page and a subscription's page show */
export function deliveryCols(after: () => void, withSub: boolean): Col<DeliveryRow>[] {
  return [
    { key: 'at', label: `Queued (${zoneLabel()})`, w: 170, cell: (d) => <When t={d.createdAt} /> },
    {
      key: 'topic',
      label: 'Topic · key',
      cell: (d) => (
        <div>
          <span className="mono">{d.topic}</span>
          {d.key && (
            <Text size="xs" c="dimmed" className="mono">
              {d.key}
            </Text>
          )}
        </div>
      ),
    },
    ...(withSub ? [{ key: 'sub', label: 'Subscription', cell: (d: DeliveryRow) => d.subscription }] : []),
    { key: 'status', label: 'Status', cell: (d) => <DeliveryBadge status={d.status} attempts={d.attempts} claimedBy={d.claimedBy} /> },
    { key: 'tries', label: 'Tries', num: true, cell: (d) => <Count n={d.attempts} /> },
    {
      key: 'next',
      label: 'Next try / done',
      cell: (d) =>
        d.status === 'pending' ? (
          d.claimedBy ? (
            <Text size="xs" className="mono" c="dimmed">
              {d.claimedBy}
            </Text>
          ) : Date.parse(d.nextAttemptAt) > Date.now() ? (
            <When t={d.nextAttemptAt} ago />
          ) : (
            <Text span size="sm" c="orange">
              due now
            </Text>
          )
        ) : d.status === 'delivered' ? (
          <When t={d.deliveredAt} ago dim />
        ) : (
          <span className="zero">—</span>
        ),
    },
    {
      key: 'error',
      label: 'Last error',
      className: 'clip-cell',
      title: (d) => d.lastError ?? undefined,
      cell: (d) => (
        <Text span size="xs" c="dimmed">
          {d.lastError ?? ''}
        </Text>
      ),
    },
    { key: 'act', label: '', num: true, cell: (d) => <DeliveryButtons d={d} after={after} compact /> },
  ];
}

export function DeliveriesPage() {
  const [status, setStatus] = useParam('status');
  const [sub, setSub] = useParam('subscription');
  const subs = useLoad(() => get<Subscription[]>('/subscriptions'), 60_000, []);
  const q = new URLSearchParams();
  if (status) q.set('status', status);
  if (sub) q.set('subscription', sub);
  const list = useCursorList<DeliveryRow>(`/deliveries${q.size ? `?${q}` : ''}`);

  return (
    <div className="page-fill">
      <Group gap="xs" className="toolbar">
        <div className="toolbar-title">Deliveries</div>
        <SegmentedControl size="xs" value={status} onChange={(v) => setStatus(v || null, true)} data={STATUSES} />
        <Select
          size="xs"
          w={210}
          placeholder="Every subscription"
          clearable
          searchable
          value={sub || null}
          onChange={(v) => setSub(v)}
          data={(subs.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
          aria-label="Subscription"
        />
        {(status || sub) && (
          <Button size="xs" variant="subtle" color="gray" onClick={() => setParams({ status: null, subscription: null })}>
            Clear
          </Button>
        )}
        <Spacer />
        <Refresh loading={list.loading} at={list.updated} onClick={list.reload} every={5} />
      </Group>
      {list.error && <Alert color="red">{list.error}</Alert>}
      <ListTable
        cols={deliveryCols(list.reload, true)}
        rows={list.rows}
        rowKey={(d) => d.id}
        onRow={(d) => openDialog({ event: d.eventId })}
        rowLabel={(d) => `Open the event ${d.topic}`}
        empty={!list.loaded ? 'Loading…' : status || sub ? 'No delivery matches these filters.' : 'No deliveries yet.'}
        footer={
          <MoreFooter count={list.rows.length} noun="deliveries" hasMore={!!list.next} loading={list.loading} onMore={list.loadMore}>
            <Tooltip label="Each subscription gets its own delivery of every matching event, and retries it on its own">
              <Text size="xs" c="dimmed">
                one row per event per subscription · newest first
              </Text>
            </Tooltip>
          </MoreFooter>
        }
      />
    </div>
  );
}

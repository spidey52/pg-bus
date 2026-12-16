// One subscription. One toolbar line: back, its name and state, the view (deliveries · consumers · settings), then
// what can be done here (send dead / expired again, pause, replay, delete) and reload. A row of tiles, then the view.
// The view, the status filter and the replay dialog live in the URL (?view= ?status= ?replay=1).
import { useState } from 'react';
import { ActionIcon, Alert, Button, Group, Menu, Modal, Paper, SegmentedControl, Select, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { IconArrowLeft, IconDots, IconHistory, IconPlayerPause, IconPlayerPlay, IconRefresh, IconTrash } from '@tabler/icons-react';
import { useParams } from '@tanstack/react-router';
import { get, send } from './api';
import { fmtDur, fmtInt, fmtWhen, fromInput, toInput, zoneLabel } from './format';
import { deliveryCols, STATUSES } from './DeliveriesPage';
import { SubState, Topics } from './status';
import { MoreFooter, TableFooter, usePaged } from './TableFooter';
import { act, confirm, ListTable, Refresh, Spacer, Tile, When, useCursorList, useLoad, type Col } from './ui';
import { closeDialog, go, openDialog, useParam } from './url';
import type { Consumer, DeliveryRow, Stats, SubStat, Subscription } from './types';

type Detail = Subscription & { consumers: Consumer[] };
const online = (k: Consumer) => Date.now() - Date.parse(k.lastSeenAt) < 90_000;

export function SubscriptionPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const [view, setView] = useParam('view', 'deliveries');
  const [status, setStatus] = useParam('status');
  const [replayP] = useParam('replay');
  const { data, error, loading, updated, reload } = useLoad(() => Promise.all([get<Detail>(`/subscriptions/${id}`), get<Stats>('/stats')]), 5000, [id]);
  const s = data?.[0];
  const st: Partial<SubStat> = data?.[1].subscriptions.find((x) => x.id === id) ?? {};
  const list = useCursorList<DeliveryRow>(`/deliveries?subscription=${id}${status ? `&status=${status}` : ''}`);
  const consumers = s?.consumers ?? [];
  const pCons = usePaged(consumers);
  const reloadAll = () => {
    void reload();
    void list.reload();
  };

  if (error && !s)
    return (
      <Alert color="red" title="Could not load this subscription">
        {error}
      </Alert>
    );

  const consCols: Col<Consumer>[] = [
    { key: 'id', label: 'Consumer', cell: (k) => <span className="mono">{k.consumerId}</span> },
    { key: 'host', label: 'Host', cell: (k) => k.host || <span className="zero">—</span> },
    {
      key: 'state',
      label: 'State',
      cell: (k) => (
        <Text size="sm" c={online(k) ? 'teal' : 'dimmed'} fw={online(k) ? 600 : undefined}>
          {online(k) ? 'Online' : 'Gone'}
        </Text>
      ),
    },
    { key: 'last', label: 'Last seen', cell: (k) => <When t={k.lastSeenAt} ago /> },
    { key: 'first', label: `First seen (${zoneLabel()})`, cell: (k) => <When t={k.firstSeenAt} /> },
    { key: 'sdk', label: 'SDK', cell: (k) => k.sdkVersion || <span className="zero">—</span> },
  ];

  const pause = async () => {
    if (!s) return;
    if (await act(() => send('PATCH', `/subscriptions/${id}`, { active: !s.active }), s.active ? 'Paused: nothing is handed out until you resume' : 'Resumed')) reload();
  };
  const sendAgain = async (what: 'dead' | 'expired', n: number) => {
    if (!s) return;
    if (what === 'expired') {
      const ok = await confirm({ title: `Send ${n} expired again?`, body: `They get a fresh deadline of ${fmtDur(s.maxAgeSeconds)} and a fresh count of tries.`, label: 'Send again' });
      if (!ok) return;
    }
    if (await act(() => send<{ queued: number }>('POST', `/subscriptions/${id}/retry-${what}`), (r) => `${r.queued} queued again`)) reloadAll();
  };
  const remove = async () => {
    if (!s) return;
    const ok = await confirm({
      title: `Delete ${s.name}?`,
      body: 'It goes with all its deliveries. Events stay. If the service still runs, its next start declares it again, empty.',
      label: 'Delete',
      danger: true,
    });
    if (ok && (await act(() => send('DELETE', `/subscriptions/${id}`), `Deleted ${s.name}`))) go('/subscriptions');
  };

  return (
    <div className="page-fill">
      <Group gap="xs" className="toolbar">
        <Tooltip label="All subscriptions">
          <ActionIcon variant="subtle" color="gray" onClick={() => go('/subscriptions')} aria-label="All subscriptions">
            <IconArrowLeft size={18} />
          </ActionIcon>
        </Tooltip>
        <div className="toolbar-title">{s?.name ?? '…'}</div>
        {s && <SubState s={{ active: s.active, consumers_online: st.consumers_online ?? 0, last_seen_at: st.last_seen_at ?? null, dead: st.dead ?? 0, retrying: st.retrying ?? 0 }} />}
        <SegmentedControl
          size="xs"
          ml="xs"
          value={view}
          onChange={(v) => setView(v, true)}
          data={[
            { value: 'deliveries', label: 'Deliveries' },
            { value: 'consumers', label: `Consumers · ${consumers.filter(online).length}/${consumers.length}` },
            { value: 'settings', label: 'Settings' },
          ]}
        />
        {view === 'deliveries' && (
          <Select size="xs" w={130} value={status} onChange={(v) => setStatus(v || null)} data={STATUSES.map((x) => (x.value ? x : { value: '', label: 'Any status' }))} allowDeselect={false} aria-label="Status" />
        )}
        <Spacer />
        {!!st.dead && (
          <Button size="xs" variant="light" color="red" leftSection={<IconRefresh size={14} />} onClick={() => sendAgain('dead', st.dead!)}>
            Send {st.dead} dead again
          </Button>
        )}
        {!!st.expired && (
          <Button size="xs" variant="light" color="gray" leftSection={<IconRefresh size={14} />} onClick={() => sendAgain('expired', st.expired!)}>
            Send {st.expired} expired again
          </Button>
        )}
        {s && (
          <Button size="xs" variant="default" leftSection={s.active ? <IconPlayerPause size={14} /> : <IconPlayerPlay size={14} />} onClick={pause}>
            {s.active ? 'Pause' : 'Resume'}
          </Button>
        )}
        <Button size="xs" variant="default" leftSection={<IconHistory size={14} />} onClick={() => openDialog({ replay: '1' })} disabled={!s}>
          Replay…
        </Button>
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon variant="default" aria-label="More">
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={remove}>
              Delete this subscription
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
        <Refresh loading={loading || list.loading} at={updated} onClick={reloadAll} every={5} />
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      <div className="tiles">
        <Tile label="Consumers online" value={fmtInt(st.consumers_online ?? 0)} tone={s?.active && !st.consumers_online ? 'bad' : st.consumers_online ? 'good' : undefined} onClick={() => setView('consumers', true)} />
        <Tile label="Waiting" value={fmtInt((st.pending ?? 0) - (st.in_flight ?? 0))} tone={st.due ? 'warn' : undefined} sub={st.due ? `${st.due} due now` : 'none due'} onClick={() => setStatus('pending')} />
        <Tile label="Being handled" value={fmtInt(st.in_flight ?? 0)} sub={s ? `at most ${s.maxInFlight} at once` : ''} onClick={() => setStatus('leased')} />
        <Tile label="Retrying" value={fmtInt(st.retrying ?? 0)} tone={st.retrying ? 'warn' : undefined} onClick={() => setStatus('retrying')} />
        <Tile label="Dead" value={fmtInt(st.dead ?? 0)} tone={st.dead ? 'bad' : undefined} sub={s ? `after ${s.maxAttempts} tries` : ''} onClick={() => setStatus('dead')} />
        <Tile label="Expired" value={fmtInt(st.expired ?? 0)} sub={s ? `max age ${fmtDur(s.maxAgeSeconds)}` : ''} onClick={() => setStatus('expired')} />
        <Tile label="Delivered, 24 h" value={fmtInt(st.delivered_24h ?? 0)} sub={st.last_delivered_at ? `last ${fmtWhen(st.last_delivered_at)}` : 'none yet'} onClick={() => setStatus('delivered')} />
      </div>

      {view === 'deliveries' && (
        <ListTable
          cols={deliveryCols(reloadAll, false)}
          rows={list.rows}
          rowKey={(d) => d.id}
          onRow={(d) => openDialog({ event: d.eventId })}
          rowLabel={(d) => `Open the event ${d.topic}`}
          empty={!list.loaded ? 'Loading…' : status ? 'No delivery with this status.' : 'Nothing delivered to this subscription yet.'}
          footer={<MoreFooter count={list.rows.length} noun="deliveries" hasMore={!!list.next} loading={list.loading} onMore={list.loadMore} />}
        />
      )}
      {view === 'consumers' && (
        <ListTable
          cols={consCols}
          rows={pCons.rows}
          rowKey={(k) => k.consumerId}
          empty={s ? 'No process has connected for this subscription yet.' : 'Loading…'}
          footer={
            <TableFooter paged={pCons} noun="consumers">
              <Text size="xs" c="dimmed">
                online = seen in the last 90 s · processes with the same subscription share its events
              </Text>
            </TableFooter>
          }
        />
      )}
      {view === 'settings' && s && <Settings s={s} />}
      {replayP && s && (
        <ReplayDialog
          s={s}
          onClose={() => closeDialog({ replay: null })}
          onDone={() => {
            closeDialog({ replay: null });
            reloadAll();
          }}
        />
      )}
    </div>
  );
}

function Settings({ s }: { s: Detail }) {
  const rows: [string, React.ReactNode, string?][] = [
    ['Service', s.service],
    ['Topics', <Topics list={s.topics} />, '* = one word, # = any number of words'],
    ['Tries before dead', s.maxAttempts, 'waits 10 s, 20 s, 40 s … up to 1 h between tries'],
    ['At once (max)', s.maxInFlight, 'across all its consumers'],
    ['Lease', `${s.leaseSeconds} s`, 'renewed while a handler runs; a consumer that dies loses it after this'],
    ['In order per key', s.ordered ? 'Yes' : 'No', s.ordered ? 'events with the same key go one at a time, in publish order' : 'events are handled in parallel, keys or not'],
    ['Max age', fmtDur(s.maxAgeSeconds), "an event not handled this long after it was due expires; an event's own expiry can be sooner"],
    ['Declared', `${fmtWhen(s.createdAt)} ${zoneLabel()}`],
    ['Last declared', `${fmtWhen(s.updatedAt)} ${zoneLabel()}`, 'every start of the service declares it again'],
    ['Id', <span className="mono">{s.id}</span>],
  ];
  return (
    <div className="page-scroll">
      <Paper withBorder>
        <Table fz="sm" verticalSpacing={8}>
          <Table.Tbody>
            {rows.map(([k, v, hint]) => (
              <Table.Tr key={k}>
                <Table.Td w={180} c="dimmed">
                  {k}
                </Table.Td>
                <Table.Td>{v}</Table.Td>
                <Table.Td c="dimmed" fz="xs">
                  {hint}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Paper>
      <Text size="xs" c="dimmed" mt="xs">
        These come from the service's code (<code>bus.subscribe(name, options, handler)</code>) and change when it is deployed. Here you can only pause it, replay, send
        again or delete it.
      </Text>
    </div>
  );
}

const SINCE = [
  { value: '1', label: '1 h' },
  { value: '6', label: '6 h' },
  { value: '24', label: '24 h' },
  { value: '168', label: '7 days' },
];

function ReplayDialog({ s, onClose, onDone }: { s: Detail; onClose: () => void; onDone: () => void }) {
  const [since, setSince] = useState(() => toInput(new Date(Date.now() - 3600_000)));
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const Z = zoneLabel();
  const go = async () => {
    setBusy(true);
    const body: Record<string, string> = { since: fromInput(since).toISOString() };
    if (until) body.until = fromInput(until).toISOString();
    const r = await act(() => send<{ queued: number }>('POST', `/subscriptions/${s.id}/replay`, body), (r) => (r.queued ? `${r.queued} events queued again` : 'No stored event in that time matches its topics'));
    setBusy(false);
    if (r) onDone();
  };
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>Replay to {s.name}</Text>} centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            Every stored event in this time that matches <b>{s.topics.join(' ')}</b> is handed to this subscription again, delivered ones too, with a fresh count of tries.
          </Text>
          <Group gap={6}>
            <Text size="xs" c="dimmed">
              From the last
            </Text>
            {SINCE.map((x) => (
              <Button
                key={x.value}
                size="compact-xs"
                variant="default"
                onClick={() => {
                  setSince(toInput(new Date(Date.now() - Number(x.value) * 3600_000)));
                  setUntil('');
                }}
              >
                {x.label}
              </Button>
            ))}
          </Group>
          <Group grow align="flex-start">
            <TextInput type="datetime-local" label={`From (${Z})`} description="Published at or after" value={since} onChange={(e) => setSince(e.currentTarget.value)} required />
            <TextInput type="datetime-local" label={`Until (${Z})`} description="Empty = now" value={until} onChange={(e) => setUntil(e.currentTarget.value)} />
          </Group>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!since} leftSection={<IconHistory size={14} />}>
              Replay
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

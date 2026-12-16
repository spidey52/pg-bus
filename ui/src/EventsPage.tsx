// Events: newest first, 50 at a time. One toolbar line: topic (a pattern like orders.# works), publisher, key, then
// Publish a test event and reload. A row opens the event in the drawer. Filters and the publish dialog live in the
// URL (?topic= ?source= ?key= ?publish=1).
import { useState } from 'react';
import { Alert, Button, Group, JsonInput, Modal, NumberInput, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconSend } from '@tabler/icons-react';
import { get, send } from './api';
import { zoneLabel } from './format';
import { DeliveriesSummary } from './status';
import { MoreFooter } from './TableFooter';
import { act, Filter, ListTable, Refresh, Spacer, When, useCursorList, useLoad, type Col } from './ui';
import { closeDialog, openDialog, setParams, useParam } from './url';
import type { Client, EventRow } from './types';

export function EventsPage() {
  const [topic, setTopic] = useParam('topic');
  const [source, setSource] = useParam('source');
  const [key, setKey] = useParam('key');
  const [publishP] = useParam('publish');
  const services = useLoad(() => get<Client[]>('/clients'), 60_000, []);
  const q = new URLSearchParams();
  if (topic) q.set('topic', topic);
  if (source) q.set('source', source);
  if (key) q.set('key', key);
  const list = useCursorList<EventRow>(`/events${q.size ? `?${q}` : ''}`);
  const filtered = !!(topic || source || key);
  const publishers = [...new Set([...(services.data ?? []).map((c) => c.name), 'admin', ...(source ? [source] : [])])].sort();

  const cols: Col<EventRow>[] = [
    { key: 'at', label: `Published (${zoneLabel()})`, w: 170, cell: (e) => <When t={e.createdAt} /> },
    { key: 'topic', label: 'Topic', cell: (e) => <span className="mono">{e.topic}</span> },
    { key: 'key', label: 'Key', cell: (e) => (e.key ? <span className="mono">{e.key}</span> : <span className="zero">—</span>) },
    { key: 'source', label: 'Publisher', cell: (e) => e.source },
    { key: 'deliveries', label: 'Deliveries', cell: (e) => <DeliveriesSummary e={e} /> },
  ];

  return (
    <div className="page-fill">
      <Group gap="xs" className="toolbar">
        <div className="toolbar-title">Events</div>
        <Filter q={topic} setQ={(v) => setTopic(v || null)} placeholder="Topic or pattern: orders.#" w={230} mono />
        <Select
          size="xs"
          w={170}
          placeholder="Any publisher"
          clearable
          searchable
          value={source || null}
          onChange={(v) => setSource(v)}
          data={publishers}
          aria-label="Publisher"
        />
        <Filter q={key} setQ={(v) => setKey(v || null)} placeholder="Key: an order id…" w={200} mono slash={false} />
        {filtered && (
          <Button size="xs" variant="subtle" color="gray" onClick={() => setParams({ topic: null, source: null, key: null })}>
            Clear
          </Button>
        )}
        <Spacer />
        <Button size="xs" leftSection={<IconSend size={14} />} onClick={() => openDialog({ publish: '1' })}>
          Publish a test event
        </Button>
        <Refresh loading={list.loading} at={list.updated} onClick={list.reload} every={5} />
      </Group>
      {list.error && <Alert color="red">{list.error}</Alert>}
      <ListTable
        cols={cols}
        rows={list.rows}
        rowKey={(e) => e.id}
        onRow={(e) => openDialog({ event: e.id })}
        rowLabel={(e) => `Open ${e.topic} ${e.key ?? ''}`}
        empty={!list.loaded ? 'Loading…' : filtered ? 'No event matches these filters.' : 'No events yet.'}
        footer={
          <MoreFooter count={list.rows.length} noun="events" hasMore={!!list.next} loading={list.loading} onMore={list.loadMore}>
            <Text size="xs" c="dimmed">
              newest first · a topic pattern (<code>*</code> one word, <code>#</code> any) matches many
            </Text>
          </MoreFooter>
        }
      />
      {publishP && (
        <PublishDialog
          onClose={() => closeDialog({ publish: null })}
          onDone={(id) => {
            setParams({ publish: null, event: id });
            void list.reload();
          }}
        />
      )}
    </div>
  );
}

/** Publish an event as source "admin" to every subscription whose topics match. */
function PublishDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [topic, setTopic] = useState('');
  const [key, setKey] = useState('');
  const [delay, setDelay] = useState<number | string>('');
  const [expires, setExpires] = useState<number | string>('');
  const [payload, setPayload] = useState('{\n  "hello": "world"\n}');
  const [busy, setBusy] = useState(false);
  let jsonError = '';
  try {
    JSON.parse(payload || '{}');
  } catch (e) {
    jsonError = (e as Error).message;
  }
  // the server checks the rest; a pattern character is the usual slip
  const topicError = /[*#]/.test(topic) ? 'A published topic is plain words joined by dots (test.hello); * and # are for subscriptions' : '';

  const submit = async () => {
    if (!topic || topicError || jsonError) return;
    setBusy(true);
    const body: Record<string, unknown> = { topic, payload: JSON.parse(payload || '{}') };
    if (key.trim()) body.key = key.trim();
    if (delay !== '' && Number(delay) > 0) body.delaySeconds = Number(delay);
    if (expires !== '' && Number(expires) > 0) body.expiresIn = Number(expires);
    const r = await act(() => send<{ id: string; deliveries: number }>('POST', '/events', body), (r) => `Published to ${r.deliveries} subscription${r.deliveries === 1 ? '' : 's'}`);
    setBusy(false);
    if (r) onDone(r.id);
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>Publish a test event</Text>} size="lg" centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Stack gap="sm">
          <Group grow align="flex-start">
            <TextInput label="Topic" placeholder="test.hello" value={topic} onChange={(e) => setTopic(e.currentTarget.value.trim())} required data-autofocus error={topicError || undefined} classNames={{ input: 'mono' }} />
            <TextInput label="Key" description="Optional: keeps order on ordered subscriptions" placeholder="an order id" value={key} onChange={(e) => setKey(e.currentTarget.value)} classNames={{ input: 'mono' }} />
          </Group>
          <Group grow align="flex-start">
            <NumberInput label="Delay" description="Seconds before it is handed out" placeholder="0" min={0} value={delay} onChange={setDelay} suffix=" s" allowDecimal={false} />
            <NumberInput label="Expires in" description="Seconds; useless to subscribers after" placeholder="no limit" min={1} value={expires} onChange={setExpires} suffix=" s" allowDecimal={false} />
          </Group>
          <JsonInput label="Payload (JSON)" value={payload} onChange={setPayload} autosize minRows={5} maxRows={16} formatOnBlur error={jsonError || undefined} classNames={{ input: 'mono' }} />
          <Text size="xs" c="dimmed">
            Published as source <code>admin</code>, to every subscription whose topics match. It opens when it is stored.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!topic || !!topicError || !!jsonError} leftSection={<IconSend size={14} />}>
              Publish
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

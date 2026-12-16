// One event, in a drawer over any page (?event=<id>): what it is, its payload, and every delivery with its tries and
// the buttons for it (try now / send again / skip). Reloads every 5 s while open.
import { Alert, Anchor, Badge, Button, Drawer, Group, Loader, Paper, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { IconPlayerPlay, IconPlayerSkipForward, IconRefresh } from '@tabler/icons-react';
import { Link } from '@tanstack/react-router';
import { get, send } from './api';
import { fmtAgo, fmtWhen, zoneLabel } from './format';
import { DeliveryBadge } from './status';
import { act, confirm, Copy, Refresh, useLoad } from './ui';
import type { EventDelivery, EventDetail } from './types';

export function EventDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error, loading, updated, reload } = useLoad(() => get<EventDetail>(`/events/${id}`), 5000, [id]);
  const e = data?.event;
  const Z = zoneLabel();
  return (
    <Drawer
      opened
      onClose={onClose}
      position="right"
      size="xl"
      title={
        <Group gap="xs" wrap="nowrap">
          <Text fw={650} className="mono" fz={15}>
            {e?.topic ?? 'Event'}
          </Text>
          {e && <Badge variant="light" color="gray" tt="none">from {e.source}</Badge>}
        </Group>
      }
      styles={{ body: { paddingTop: 4 } }}
    >
      {error && (
        <Alert color="red" mb="sm">
          {error}
        </Alert>
      )}
      {!e && !error && (
        <Group justify="center" py="xl">
          <Loader size="sm" />
        </Group>
      )}
      {e && data && (
        <Stack gap="md">
          <dl className="kv">
            <dt>Event id</dt>
            <dd>
              <Group gap={4} wrap="nowrap">
                <span className="mono">{e.id}</span>
                <Copy value={e.id} label="Copy the id" />
              </Group>
            </dd>
            <dt>Key</dt>
            <dd>
              {e.key ? (
                <Anchor component={Link} to="/events" search={{ key: e.key } as never} className="mono" onClick={onClose}>
                  {e.key}
                </Anchor>
              ) : (
                <Text span c="dimmed" size="sm">none (no order kept)</Text>
              )}
            </dd>
            <dt>Publisher</dt>
            <dd>{e.source}</dd>
            <dt>Dedupe key</dt>
            <dd className="mono">{e.dedupeKey || '—'}</dd>
            <dt>Published</dt>
            <dd>
              {fmtWhen(e.createdAt)} {Z} <Text span c="dimmed" size="xs">({fmtAgo(e.createdAt)})</Text>
            </dd>
            <dt>Deliver from</dt>
            <dd>
              {fmtWhen(e.deliverAt)} {Z}
              {Date.parse(e.deliverAt) > Date.now() && <Text span c="orange" size="xs"> · delayed, {fmtAgo(e.deliverAt)}</Text>}
            </dd>
            <dt>Expires</dt>
            <dd>
              {e.expiresAt ? (
                <>
                  {fmtWhen(e.expiresAt)} {Z} <Text span c="dimmed" size="xs">set by the publisher: useless to every subscriber after this</Text>
                </>
              ) : (
                <Text span c="dimmed" size="sm">no limit of its own (each subscription's max age applies)</Text>
              )}
            </dd>
          </dl>

          <div>
            <Group justify="space-between" mb={4}>
              <Text fw={600} size="sm">
                Payload
              </Text>
              <Copy value={JSON.stringify(e.payload, null, 2)} label="Copy the payload" />
            </Group>
            <pre className="code-block">{JSON.stringify(e.payload, null, 2)}</pre>
          </div>

          <div>
            <Group justify="space-between" mb={6}>
              <Title order={5}>Deliveries · {data.deliveries.length}</Title>
              <Refresh loading={loading} at={updated} onClick={reload} every={5} />
            </Group>
            {!data.deliveries.length && (
              <Paper withBorder p="md">
                <Text size="sm" c="dimmed" ta="center">
                  No subscription matched this topic when it was published.
                </Text>
              </Paper>
            )}
            <Stack gap="sm">
              {data.deliveries.map((d) => (
                <DeliveryCard key={d.id} d={d} after={reload} onOpen={onClose} />
              ))}
            </Stack>
          </div>
        </Stack>
      )}
    </Drawer>
  );
}

const OUTCOME: Record<string, { label: string; color: string }> = {
  ack: { label: 'Done', color: 'teal' },
  nack: { label: 'Failed', color: 'red' },
  timeout: { label: 'Lease ran out', color: 'orange' },
};

function DeliveryCard({ d, after, onOpen }: { d: EventDelivery; after: () => void; onOpen: () => void }) {
  const Z = zoneLabel();
  const pending = d.status === 'pending';
  return (
    <Paper withBorder>
      <Group gap="xs" px="sm" py={8} wrap="nowrap" style={{ borderBottom: d.tries.length ? '1px solid var(--mantine-color-default-border)' : undefined }}>
        <Anchor component={Link} to="/subscriptions/$id" params={{ id: d.subscriptionId } as never} fw={600} size="sm" onClick={onOpen} className="nowrap">
          {d.subscription}
        </Anchor>
        <DeliveryBadge status={d.status} attempts={d.attempts} claimedBy={d.claimedBy} />
        <Text size="xs" c="dimmed" style={{ flex: 1, minWidth: 0 }}>
          {d.attempts} {d.attempts === 1 ? 'try' : 'tries'}
          {pending && d.claimedBy && <> · leased by <span className="mono">{d.claimedBy}</span></>}
          {pending && !d.claimedBy && (Date.parse(d.nextAttemptAt) > Date.now() ? <> · next try {fmtAgo(d.nextAttemptAt)}</> : <> · due now (waits for a free handler, or on an ordered subscription for this key's earlier events)</>)}
          {d.status === 'delivered' && <> · at {fmtWhen(d.deliveredAt)} {Z}</>}
          {pending && (
            <Tooltip label={`${fmtWhen(d.expiresAt)} ${Z}`}>
              <span> · expires {fmtAgo(d.expiresAt)}</span>
            </Tooltip>
          )}
          {d.status === 'expired' && <> · deadline was {fmtWhen(d.expiresAt)} {Z}</>}
        </Text>
        <DeliveryButtons d={d} after={after} />
      </Group>
      {d.tries.length > 0 && (
        <Table fz="xs" verticalSpacing={4} horizontalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Time ({Z})</Table.Th>
              <Table.Th>Consumer</Table.Th>
              <Table.Th>Outcome</Table.Th>
              <Table.Th className="num">Took</Table.Th>
              <Table.Th>Error</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {d.tries.map((t, i) => (
              <Table.Tr key={t.id ?? i}>
                <Table.Td className="nowrap">{fmtWhen(t.at)}</Table.Td>
                <Table.Td className="mono">{t.consumer}</Table.Td>
                <Table.Td>
                  <Badge size="xs" variant="light" color={OUTCOME[t.outcome]?.color ?? 'gray'}>
                    {OUTCOME[t.outcome]?.label ?? t.outcome}
                  </Badge>
                </Table.Td>
                <Table.Td className="num">{t.durationMs == null ? '—' : `${t.durationMs} ms`}</Table.Td>
                <Table.Td className="wrap-cell">{t.error ?? ''}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {!d.tries.length && (
        <Text size="xs" c="dimmed" px="sm" pb={8}>
          {d.claimedBy ? 'Being handled now.' : 'Not handed out yet.'}
        </Text>
      )}
    </Paper>
  );
}

/** try now / send again, and skip; nothing while a consumer holds it */
export function DeliveryButtons({ d, after, compact }: { d: Pick<EventDelivery, 'id' | 'status' | 'claimedBy'>; after: () => void; compact?: boolean }) {
  if (d.status === 'delivered' || (d.status === 'pending' && d.claimedBy)) return null;
  const again = d.status === 'dead' || d.status === 'expired';
  const size = compact ? 'compact-xs' : 'xs';
  return (
    <Group gap={6} wrap="nowrap">
      <Tooltip label={again ? 'Back to waiting, with a fresh count of tries and a fresh deadline' : 'Hand it out now instead of waiting for the next try'}>
        <Button
          size={size}
          variant="default"
          leftSection={again ? <IconRefresh size={13} /> : <IconPlayerPlay size={13} />}
          onClick={async () => {
            if (await act(() => send('POST', `/deliveries/${d.id}/retry`), 'Queued to try now')) after();
          }}
        >
          {again ? 'Send again' : 'Try now'}
        </Button>
      </Tooltip>
      {d.status === 'pending' && (
        <Button
          size={size}
          variant="subtle"
          color="red"
          leftSection={<IconPlayerSkipForward size={13} />}
          onClick={async () => {
            const ok = await confirm({ title: 'Skip this delivery?', body: 'It becomes dead and is not tried again (unless you send it again). An ordered key waiting behind it moves on.', label: 'Skip it', danger: true });
            if (ok && (await act(() => send('POST', `/deliveries/${d.id}/skip`), 'Skipped'))) after();
          }}
        >
          Skip
        </Button>
      )}
    </Group>
  );
}

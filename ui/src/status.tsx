// Status badges: one delivery, one event's deliveries, one subscription, topic patterns.
import { Badge, Group, Text, Tooltip } from '@mantine/core';
import type { EventRow, Status, SubStat } from './types';
import { fmtWhen, zoneLabel } from './format';

export function DeliveryBadge({ status, attempts, claimedBy }: { status: Status; attempts: number; claimedBy?: string | null }) {
  if (status === 'delivered') return <Badge size="sm" variant="light" color="teal">Delivered</Badge>;
  if (status === 'dead') return <Badge size="sm" variant="light" color="red">Dead</Badge>;
  if (status === 'expired')
    return (
      <Tooltip label="Not handled before its deadline; not sent any more">
        <Badge size="sm" variant="light" color="gray">Expired</Badge>
      </Tooltip>
    );
  if (claimedBy)
    return (
      <Tooltip label={`Leased by ${claimedBy}`}>
        <Badge size="sm" variant="light" color="blue">Handling</Badge>
      </Tooltip>
    );
  if (attempts > 0) return <Badge size="sm" variant="light" color="orange">Retrying</Badge>;
  return <Badge size="sm" variant="light" color="gray">Waiting</Badge>;
}

/** an event's deliveries, counted by status */
export function DeliveriesSummary({ e }: { e: Pick<EventRow, 'deliveries' | 'deliverAt'> }) {
  const d = e.deliveries;
  const later = Date.parse(e.deliverAt) > Date.now();
  const parts = [
    d.delivered ? <Badge key="d" size="sm" variant="light" color="teal">{d.delivered} delivered</Badge> : null,
    d.pending ? <Badge key="p" size="sm" variant="light" color="orange">{d.pending} waiting</Badge> : null,
    d.dead ? <Badge key="x" size="sm" variant="light" color="red">{d.dead} dead</Badge> : null,
    d.expired ? <Badge key="e" size="sm" variant="light" color="gray">{d.expired} expired</Badge> : null,
  ].filter(Boolean);
  return (
    <Group gap={4} wrap="nowrap">
      {parts.length ? parts : <Text size="xs" c="dimmed">No subscriber</Text>}
      {later && (
        <Text size="xs" c="dimmed" className="nowrap">
          from {fmtWhen(e.deliverAt)} {zoneLabel()}
        </Text>
      )}
    </Group>
  );
}

/** a subscription nobody has run for this many days is probably abandoned: say so */
const IDLE_DAYS = 3;

export function SubState({ s }: { s: Pick<SubStat, 'active' | 'consumers_online' | 'last_seen_at' | 'dead' | 'retrying'> }) {
  if (!s.active) return <Badge size="sm" variant="light" color="gray">Paused</Badge>;
  if (!s.consumers_online) {
    const days = s.last_seen_at ? (Date.now() - Date.parse(s.last_seen_at)) / 86_400_000 : null;
    if (days == null)
      return (
        <Tooltip label="No process has ever connected for it">
          <Badge size="sm" variant="light" color="red">Never connected</Badge>
        </Tooltip>
      );
    if (days >= IDLE_DAYS)
      return (
        <Tooltip label="No process connected for days: still needed? Pause or delete it">
          <Badge size="sm" variant="light" color="red">No consumer for {Math.floor(days)} days</Badge>
        </Tooltip>
      );
    return (
      <Tooltip label="No process connected for this subscription in the last 90 s">
        <Badge size="sm" variant="light" color="red">No consumer</Badge>
      </Tooltip>
    );
  }
  if (s.dead > 0) return <Badge size="sm" variant="light" color="red">Has dead</Badge>;
  if (s.retrying > 0) return <Badge size="sm" variant="light" color="orange">Retrying</Badge>;
  return <Badge size="sm" variant="light" color="teal">Healthy</Badge>;
}

export function Topics({ list, empty = '—' }: { list: string[]; empty?: string }) {
  if (!list.length) return <Text size="sm" c="dimmed">{empty}</Text>;
  return (
    <Group gap={4} wrap="nowrap">
      {list.map((t) => (
        <Badge key={t} size="sm" variant="outline" color="gray" tt="none" className="mono" fw={500}>
          {t}
        </Badge>
      ))}
    </Group>
  );
}

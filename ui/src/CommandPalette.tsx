// ⌘K (Ctrl+K): one box to go anywhere. Pages, a subscription or a service by name, a few actions, and what was typed
// as an event id, a key or a topic; type to narrow, ↑ ↓ to pick, Enter to open, Esc to close.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Group, Kbd, Modal, ScrollArea, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconBook, IconBroadcast, IconChecklist, IconDashboard, IconKey, IconMoon, IconPlugConnected, IconPlus, IconSearch, IconSend, IconTruckDelivery } from '@tabler/icons-react';
import { get } from './api';
import { go } from './url';
import type { Client, Subscription } from './types';

interface Item {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon: ReactNode;
  run: () => void;
  /** always shown (built from what was typed) */
  typed?: boolean;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const CMD_KEY = isMac ? '⌘K' : 'Ctrl K';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function CommandPalette({ opened, onClose, onTheme }: { opened: boolean; onClose: () => void; onTheme: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [services, setServices] = useState<Client[]>([]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!opened) return;
    setQ('');
    setAt(0);
    get<Subscription[]>('/subscriptions').then(setSubs).catch(() => {});
    get<Client[]>('/clients').then(setServices).catch(() => {});
  }, [opened]);

  const items = useMemo<Item[]>(() => {
    const t = q.trim();
    const typed: Item[] = [];
    if (UUID.test(t)) typed.push({ id: 'event', group: 'Typed', label: `Open event ${t}`, icon: <IconBroadcast size={16} />, run: () => go('/events', { event: t }), typed: true });
    else if (t && !/\s/.test(t)) {
      typed.push({ id: 'key', group: 'Typed', label: `Events with key ${t}`, icon: <IconKey size={16} />, run: () => go('/events', { key: t }), typed: true });
      if (/^[\w*#-]+(\.[\w*#-]+)+$/.test(t)) typed.push({ id: 'topic', group: 'Typed', label: `Events on topic ${t}`, icon: <IconBroadcast size={16} />, run: () => go('/events', { topic: t }), typed: true });
    }
    const out: Item[] = [
      { id: 'ov', group: 'Pages', label: 'Overview', icon: <IconDashboard size={16} />, run: () => go('/') },
      { id: 'ev', group: 'Pages', label: 'Events', icon: <IconBroadcast size={16} />, run: () => go('/events') },
      { id: 'dl', group: 'Pages', label: 'Deliveries', icon: <IconTruckDelivery size={16} />, run: () => go('/deliveries') },
      { id: 'dl-dead', group: 'Pages', label: 'Deliveries · Dead', icon: <IconTruckDelivery size={16} />, run: () => go('/deliveries', { status: 'dead' }) },
      { id: 'dl-retry', group: 'Pages', label: 'Deliveries · Retrying', icon: <IconTruckDelivery size={16} />, run: () => go('/deliveries', { status: 'retrying' }) },
      { id: 'sb', group: 'Pages', label: 'Subscriptions', icon: <IconChecklist size={16} />, run: () => go('/subscriptions') },
      { id: 'sv', group: 'Pages', label: 'Services', icon: <IconPlugConnected size={16} />, run: () => go('/services') },
      { id: 'gd', group: 'Pages', label: 'Guide', icon: <IconBook size={16} />, run: () => go('/guide') },
      { id: 'pub', group: 'Actions', label: 'Publish a test event', icon: <IconSend size={16} />, run: () => go('/events', { publish: '1' }) },
      { id: 'new', group: 'Actions', label: 'New service', icon: <IconPlus size={16} />, run: () => go('/services', { new: '1' }) },
      { id: 'theme', group: 'Actions', label: 'Light or dark', icon: <IconMoon size={16} />, run: onTheme },
      ...subs.map((s) => ({ id: `sub:${s.id}`, group: 'Subscriptions', label: s.name, sub: `${s.service} · ${s.topics.join(' ')}`, icon: <IconChecklist size={16} />, run: () => go(`/subscriptions/${s.id}`) })),
      ...services.map((c) => ({ id: `svc:${c.id}`, group: 'Services', label: c.name, sub: c.note ?? undefined, icon: <IconPlugConnected size={16} />, run: () => go('/services', { service: c.id }) })),
    ];
    const words = t.toLowerCase().split(/\s+/).filter(Boolean);
    return [...out.filter((i) => words.every((w) => `${i.label} ${i.sub ?? ''} ${i.group}`.toLowerCase().includes(w))), ...typed];
  }, [q, subs, services, onTheme]);

  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    list.current?.querySelector('.cmd-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const run = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    i.run();
  };

  let lastGroup = '';
  return (
    <Modal opened={opened} onClose={onClose} withCloseButton={false} size="lg" padding={0} yOffset="12vh" trapFocus>
      <TextInput
        size="md"
        variant="unstyled"
        px="md"
        py={6}
        leftSection={<IconSearch size={16} />}
        placeholder="Go to a page, a subscription, a service; or type an event id, a key, a topic…"
        value={q}
        onChange={(e) => setQ(e.currentTarget.value)}
        data-autofocus
        aria-label="Search"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setAt((a) => Math.min(items.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setAt((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            run(items[at]);
          }
        }}
        style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
      />
      <ScrollArea.Autosize mah="55vh" p={6} viewportRef={list}>
        {!items.length && (
          <Text size="sm" c="dimmed" p="md" ta="center">
            Nothing matches.
          </Text>
        )}
        {items.map((i, n) => {
          const head = i.group !== lastGroup ? (lastGroup = i.group) : null;
          return (
            <div key={i.id}>
              {head && (
                <Text size="xs" c="dimmed" fw={600} px={10} pt={8} pb={2}>
                  {head}
                </Text>
              )}
              <UnstyledButton className={`cmd-item${n === at ? ' active' : ''}`} onMouseMove={() => setAt(n)} onClick={() => run(i)}>
                <Group gap={10} wrap="nowrap">
                  <span className="cmd-ic">{i.icon}</span>
                  <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
                    {i.label}
                  </Text>
                  {i.sub && (
                    <Text size="xs" c="dimmed" truncate maw="45%">
                      {i.sub}
                    </Text>
                  )}
                </Group>
              </UnstyledButton>
            </div>
          );
        })}
      </ScrollArea.Autosize>
      <Group gap="md" px="md" py={6} style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
        <Text size="xs" c="dimmed">
          <Kbd size="xs">↑</Kbd> <Kbd size="xs">↓</Kbd> pick · <Kbd size="xs">Enter</Kbd> open · <Kbd size="xs">Esc</Kbd> close
        </Text>
      </Group>
    </Modal>
  );
}

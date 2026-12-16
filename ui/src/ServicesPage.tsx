// Services: each has its own key for the SDK (PG_BUS_KEY); it publishes with it and receives its own subscriptions.
// One toolbar line: filter, New service, reload. A row opens it to edit; the menu on a row gives a new key, turns it
// off or deletes it. A new key is shown once, in a dialog, and never in the URL. The open dialog lives in the URL
// (?service=<id> ?new=1).
import { useMemo, useState } from 'react';
import { ActionIcon, Alert, Badge, Button, Code, Group, Menu, Modal, Stack, TagsInput, Text, TextInput } from '@mantine/core';
import { IconDots, IconKey, IconPencil, IconPlayerPause, IconPlayerPlay, IconPlus, IconTrash } from '@tabler/icons-react';
import { get, send } from './api';
import { zoneLabel } from './format';
import { Topics } from './status';
import { TableFooter, usePaged } from './TableFooter';
import { act, confirm, Copy, Filter, ListTable, Refresh, Spacer, When, matches, useLoad, type Col } from './ui';
import { closeDialog, openDialog, setParams, useParam } from './url';
import type { Client } from './types';

interface WithKey extends Client {
  key: string;
}

export function ServicesPage() {
  const [q, setQ] = useParam('q');
  const [serviceP] = useParam('service');
  const [newP] = useParam('new');
  const [shown, setShown] = useState<{ title: string; c: WithKey } | null>(null);
  const { data, error, loading, updated, reload } = useLoad(() => get<Client[]>('/clients'), 15_000, []);
  const all = data ?? [];
  const rows = useMemo(() => all.filter((c) => matches(q, c.name, c.note, ...c.publishTopics)), [all, q]);
  const paged = usePaged(rows, q);
  const editing = serviceP ? all.find((c) => c.id === serviceP) : undefined;

  const newKey = async (c: Client) => {
    const ok = await confirm({ title: `New key for ${c.name}?`, body: 'The old key stops working at once: every process of this service needs the new one.', label: 'Make a new key', danger: true });
    if (!ok) return;
    const r = await act(() => send<WithKey>('POST', `/clients/${c.id}/rotate`));
    if (r) {
      reload();
      setShown({ title: `New key for ${r.name}`, c: r });
    }
  };
  const toggle = async (c: Client) => {
    if (c.active) {
      const ok = await confirm({ title: `Turn ${c.name} off?`, body: 'Its key stops working: it can not publish, and its processes are turned away when they connect. Its subscriptions keep their events.', label: 'Turn off', danger: true });
      if (!ok) return;
    }
    if (await act(() => send('PATCH', `/clients/${c.id}`, { active: !c.active }), c.active ? `${c.name} turned off` : `${c.name} turned on`)) reload();
  };
  const remove = async (c: Client) => {
    const ok = await confirm({ title: `Delete ${c.name}?`, body: 'Its key stops working and its subscriptions go with it. Its events stay.', label: 'Delete', danger: true });
    if (ok && (await act(() => send('DELETE', `/clients/${c.id}`), `Deleted ${c.name}`))) reload();
  };

  const cols: Col<Client>[] = [
    {
      key: 'name',
      label: 'Service',
      cell: (c) => (
        <Text size="sm" fw={600}>
          {c.name}
        </Text>
      ),
    },
    { key: 'pub', label: 'May publish', cell: (c) => <Topics list={c.publishTopics} empty="any topic" /> },
    { key: 'key', label: 'Key', cell: (c) => <span className="mono">pgb_…{c.keyHint}</span> },
    {
      key: 'state',
      label: 'State',
      cell: (c) => (
        <Badge size="sm" variant="light" color={c.active ? 'teal' : 'red'}>
          {c.active ? 'On' : 'Off'}
        </Badge>
      ),
    },
    { key: 'used', label: 'Last used', cell: (c) => (c.lastUsedAt ? <When t={c.lastUsedAt} ago /> : <Text size="sm" c="dimmed">never</Text>) },
    { key: 'made', label: `Made (${zoneLabel()})`, cell: (c) => <When t={c.createdAt} /> },
    { key: 'note', label: 'Note', className: 'clip-cell', title: (c) => c.note ?? undefined, cell: (c) => <Text span size="sm" c="dimmed">{c.note ?? ''}</Text> },
    {
      key: 'act',
      label: '',
      num: true,
      w: 40,
      cell: (c) => (
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${c.name}`}>
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => openDialog({ service: c.id })}>
              Edit
            </Menu.Item>
            <Menu.Item leftSection={<IconKey size={14} />} onClick={() => newKey(c)}>
              New key…
            </Menu.Item>
            <Menu.Item leftSection={c.active ? <IconPlayerPause size={14} /> : <IconPlayerPlay size={14} />} onClick={() => toggle(c)}>
              {c.active ? 'Turn off…' : 'Turn on'}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => remove(c)}>
              Delete…
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      ),
    },
  ];

  return (
    <div className="page-fill">
      <Group gap="xs" className="toolbar">
        <div className="toolbar-title">Services</div>
        <Text size="sm" c="dimmed" truncate>
          one key each (PG_BUS_KEY): it publishes with it and receives its own subscriptions
        </Text>
        <Spacer />
        <Filter q={q} setQ={(v) => setQ(v || null)} placeholder="Filter: name, topic, note" />
        <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => openDialog({ new: '1' })}>
          New service
        </Button>
        <Refresh loading={loading} at={updated} onClick={reload} />
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      <ListTable
        cols={cols}
        rows={paged.rows}
        rowKey={(c) => c.id}
        onRow={(c) => openDialog({ service: c.id })}
        rowLabel={(c) => `Edit ${c.name}`}
        empty={!data ? 'Loading…' : all.length ? 'No service matches.' : 'No services yet: New service makes one and shows its key.'}
        footer={<TableFooter paged={paged} noun="services" of={all.length} />}
      />
      {(newP || editing) && (
        <ServiceDialog
          c={editing}
          onClose={() => closeDialog({ new: null, service: null })}
          onSaved={(made) => {
            reload();
            if (made) {
              setParams({ new: null });
              setShown({ title: `Key for ${made.name}`, c: made });
            } else closeDialog({ new: null, service: null });
          }}
        />
      )}
      {shown && <KeyDialog title={shown.title} c={shown.c} onClose={() => setShown(null)} />}
    </div>
  );
}

const NAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;

function ServiceDialog({ c, onClose, onSaved }: { c?: Client; onClose: () => void; onSaved: (made?: WithKey) => void }) {
  const [name, setName] = useState(c?.name ?? '');
  const [topics, setTopics] = useState<string[]>(c?.publishTopics ?? []);
  const [note, setNote] = useState(c?.note ?? '');
  const [busy, setBusy] = useState(false);
  const nameError = name && !NAME.test(name) ? '2–63 characters: a-z, 0-9, . _ -, starting with a letter or digit' : '';
  const save = async () => {
    if (!c && (!name || nameError)) return;
    setBusy(true);
    const body = { publishTopics: topics, note: note.trim() };
    if (c) {
      const r = await act(() => send('PATCH', `/clients/${c.id}`, body), `Saved ${c.name}`);
      setBusy(false);
      if (r) onSaved();
    } else {
      const r = await act(() => send<WithKey>('POST', '/clients', { ...body, name }));
      setBusy(false);
      if (r) onSaved(r);
    }
  };
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{c ? `Edit ${c.name}` : 'New service'}</Text>} centered size="md">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Stack gap="sm">
          <TextInput
            label="Name"
            description="Shown as the publisher of its events, e.g. orders or billing. Can't be changed later."
            placeholder="orders"
            value={name}
            onChange={(e) => setName(e.currentTarget.value.trim().toLowerCase())}
            disabled={!!c}
            required={!c}
            data-autofocus={!c || undefined}
            error={nameError || undefined}
            classNames={{ input: 'mono' }}
          />
          <TagsInput
            label="May publish"
            description="Topic patterns it may publish, Enter after each (orders.#). Empty = any topic. Subscribing is never limited."
            placeholder={topics.length ? '' : 'any topic'}
            value={topics}
            // a pasted "orders.# billing.*" becomes two tags
            onChange={(v) => setTopics([...new Set(v.flatMap((t) => t.split(/[\s,]+/)).filter(Boolean))])}
            splitChars={[' ', ',']}
            clearable
            data-autofocus={c ? true : undefined}
            classNames={{ input: 'mono' }}
          />
          <TextInput label="Note" placeholder="What it is, who runs it" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          {!c && (
            <Text size="xs" c="dimmed">
              Its key is shown once, right after saving.
            </Text>
          )}
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!c && (!name || !!nameError)}>
              {c ? 'Save' : 'Make it'}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

/** A new key, shown once: the key, and the two lines for the service's .env. */
function KeyDialog({ title, c, onClose }: { title: string; c: WithKey; onClose: () => void }) {
  const env = `PG_BUS_URL=${location.origin}\nPG_BUS_KEY=${c.key}`;
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{title}</Text>} centered size="lg" closeOnClickOutside={false}>
      <Stack gap="sm">
        <Alert color="yellow" icon={<IconKey size={16} />}>
          Copy it now: it is not shown again. Only its last 4 characters are kept here.
        </Alert>
        <Group gap="xs" wrap="nowrap">
          <Code block style={{ flex: 1, wordBreak: 'break-all', whiteSpace: 'normal' }}>
            {c.key}
          </Code>
          <Copy value={c.key} label="Copy the key" />
        </Group>
        <Text size="sm">For the service's .env:</Text>
        <Group gap="xs" wrap="nowrap" align="flex-start">
          <pre className="code-block" style={{ flex: 1 }}>
            {env}
          </pre>
          <Copy value={env} label="Copy both lines" />
        </Group>
        <Group justify="flex-end">
          <Button onClick={onClose}>I copied it</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

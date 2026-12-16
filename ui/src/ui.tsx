// Building blocks shared by the pages, after the user's Hostlens / db-watch rules: one toolbar line, tiles, cards
// that fill the page, and tables whose box scrolls (tinted sticky header, footer).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionIcon, CloseButton, CopyButton, Paper, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconRefresh, IconSearch } from '@tabler/icons-react';
import { AuthError, page } from './api';
import { fmtAgo, fmtWhen, zoneLabel } from './format';

/** One figure in the row of tiles; with onClick it is a button (a tile that opens the list behind it). */
export function Tile({ label, value, sub, tone, title, onClick }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'bad' | 'warn' | 'good'; title?: string; onClick?: () => void }) {
  const body = (
    <>
      <div className="t-label">{label}</div>
      <div className="t-value">{value}</div>
      {sub != null && sub !== '' && <div className="t-sub">{sub}</div>}
    </>
  );
  const cls = `tile${tone ? ` ${tone}` : ''}`;
  return onClick ? (
    <button type="button" className={cls} title={title} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={cls} title={title}>
      {body}
    </div>
  );
}

/** A card on a page that fills the screen: a title line, then a body that takes the rest. */
export function Card({ title, right, area, children }: { title: ReactNode; right?: ReactNode; area?: string; children: ReactNode }) {
  return (
    <Paper withBorder p="sm" className="card" style={area ? { gridArea: area } : undefined}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, minWidth: 0 }}>
        <div className="card-title" style={{ flex: 1, minWidth: 0 }}>
          {title}
        </div>
        {right}
      </div>
      <div className="card-body">{children}</div>
    </Paper>
  );
}

/**
 * A search box for the toolbar. It types freely and writes to the URL a moment after typing stops (setQ), and
 * follows the URL when that changes (Back, a link). `/` focuses the first one on the page.
 */
export function Filter({ q, setQ, placeholder = 'Filter', w = 220, mono, slash = true }: { q: string; setQ: (v: string) => void; placeholder?: string; w?: number; mono?: boolean; slash?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [v, setV] = useState(q);
  const last = useRef(q);
  useEffect(() => {
    if (q !== last.current) setV(q);
    last.current = q;
  }, [q]);
  useEffect(() => {
    if (v === last.current) return;
    const t = setTimeout(() => {
      last.current = v.trim();
      setQ(v.trim());
    }, 350);
    return () => clearTimeout(t);
  }, [v, setQ]);
  useEffect(() => {
    if (!slash) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      e.preventDefault();
      ref.current?.focus();
      ref.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [slash]);
  return (
    <TextInput
      ref={ref}
      size="xs"
      placeholder={placeholder}
      aria-label={placeholder}
      style={{ flex: `0 1 ${w}px`, minWidth: 100 }}
      classNames={mono ? { input: 'mono' } : undefined}
      leftSection={<IconSearch size={14} />}
      rightSection={v ? <CloseButton size="xs" onClick={() => setV('')} aria-label="Clear" /> : null}
      value={v}
      onChange={(e) => setV(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          last.current = v.trim();
          setQ(v.trim());
        }
        if (e.key === 'Escape') e.currentTarget.blur();
      }}
    />
  );
}

/** Reload now; spins while loading, says when it last loaded. */
export function Refresh({ loading, at, onClick, every }: { loading: boolean; at: number | null; onClick: () => void; every?: number }) {
  const when = at ? `Updated ${fmtWhen(at)} ${zoneLabel()}` : 'Not loaded yet';
  return (
    <Tooltip label={`${when}${every ? ` · again every ${every} s` : ''} · reload now`}>
      <ActionIcon variant="default" onClick={() => onClick()} loading={loading} aria-label="Reload">
        <IconRefresh size={16} />
      </ActionIcon>
    </Tooltip>
  );
}

export const Spacer = () => <div style={{ flex: 1 }} />;

/** A time: the full time, and how long ago (or how far ahead) on hover. */
export function When({ t, ago, dim }: { t: string | number | null | undefined; ago?: boolean; dim?: boolean }) {
  if (!t) return <span className="zero">—</span>;
  return (
    <Tooltip label={ago ? `${fmtWhen(t)} ${zoneLabel()}` : fmtAgo(t)} openDelay={300}>
      <Text span size="sm" c={dim ? 'dimmed' : undefined} className="nowrap">
        {ago ? fmtAgo(t) : fmtWhen(t)}
      </Text>
    </Tooltip>
  );
}

/** A count that stands out only when it matters (0 is grey). */
export const Count = ({ n, tone }: { n: number | null | undefined; tone?: 'bad' | 'warn' }) => <span className={!n ? 'zero' : tone === 'bad' ? 'bad-num' : tone === 'warn' ? 'warn-num' : undefined}>{n ?? 0}</span>;

/** A small copy button. */
export function Copy({ value, label = 'Copy' }: { value: string; label?: string }) {
  return (
    <CopyButton value={value} timeout={1500}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied' : label}>
          <ActionIcon
            size="sm"
            variant="subtle"
            color={copied ? 'teal' : 'gray'}
            onClick={(e) => {
              e.stopPropagation();
              copy();
            }}
            aria-label={label}
          >
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}

export interface Col<T> {
  key: string;
  label: ReactNode;
  num?: boolean;
  w?: number | string;
  cell: (r: T) => ReactNode;
  className?: string | ((r: T) => string);
  title?: (r: T) => string | undefined;
}

/** A page's table: its box scrolls, the header stays at the top, the footer at the bottom. */
export function ListTable<T>({
  cols,
  rows,
  rowKey,
  onRow,
  rowLabel,
  empty,
  footer,
  dense,
}: {
  cols: Col<T>[];
  rows: T[];
  rowKey: (r: T) => string;
  onRow?: (r: T) => void;
  rowLabel?: (r: T) => string;
  empty: ReactNode;
  footer?: ReactNode;
  dense?: boolean;
}) {
  return (
    <Paper withBorder className="table-fill">
      <Table stickyHeader highlightOnHover verticalSpacing={dense ? 4 : 6} fz="sm">
        <Table.Thead>
          <Table.Tr>
            {cols.map((c) => (
              <Table.Th key={c.key} className={c.num ? 'num' : undefined} w={c.w}>
                {c.label}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr
              key={rowKey(r)}
              className={onRow ? 'row-click' : undefined}
              onClick={
                onRow
                  ? (e) => {
                      // a button or link in the row does its own thing
                      if (!(e.target as HTMLElement).closest('button, a, [role="menu"]')) onRow(r);
                    }
                  : undefined
              }
              tabIndex={onRow ? 0 : undefined}
              aria-label={onRow && rowLabel ? rowLabel(r) : undefined}
              onKeyDown={
                onRow
                  ? (e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        onRow(r);
                      }
                    }
                  : undefined
              }
            >
              {cols.map((c) => {
                const extra = typeof c.className === 'function' ? c.className(r) : c.className;
                return (
                  <Table.Td key={c.key} className={[c.num ? 'num' : '', extra ?? ''].join(' ').trim() || undefined} title={c.title?.(r)}>
                    {c.cell(r)}
                  </Table.Td>
                );
              })}
            </Table.Tr>
          ))}
          {!rows.length && (
            <Table.Tr>
              <Table.Td colSpan={cols.length}>
                <Text size="sm" c="dimmed" ta="center" py="md">
                  {empty}
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      {footer}
    </Paper>
  );
}

/** Run fn now and every ms while the page is visible; again at once when deps change. */
export function usePoll(fn: () => void | Promise<unknown>, ms: number, deps: unknown[]) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    void ref.current();
    const id = setInterval(() => {
      if (!document.hidden) void ref.current();
    }, ms);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}

/** One thing loaded from the API and reloaded every `ms`: { data, error, loading, updated, reload }. */
export function useLoad<T>(fn: () => Promise<T>, ms: number, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [updated, setUpdated] = useState<number | null>(null);
  const ref = useRef(fn);
  ref.current = fn;
  const gen = useRef(0);
  /** quiet = a background poll: no spinner */
  const reload = useCallback(async (quiet = false) => {
    const my = ++gen.current;
    if (!quiet) setLoading(true);
    try {
      const d = await ref.current();
      if (my !== gen.current) return;
      setData(d);
      setError('');
      setUpdated(Date.now());
    } catch (e) {
      if (my === gen.current && !(e instanceof AuthError)) setError((e as Error).message);
    } finally {
      if (my === gen.current) setLoading(false);
    }
  }, []);
  usePoll(() => reload(true), ms, deps);
  return { data, error, loading, updated, reload: () => reload(), setData };
}

/**
 * A list the server sends newest first, 50 at a time (a `next` cursor). The first page reloads every `ms`; once
 * more pages are loaded it stops reloading (rows would jump), until Reload.
 */
export function useCursorList<T extends { id: string }>(path: string, ms = 5000) {
  const [rows, setRows] = useState<T[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [updated, setUpdated] = useState<number | null>(null);
  const gen = useRef(0);
  const sep = path.includes('?') ? '&' : '?';
  const first = useCallback(async (quiet = false) => {
    const my = ++gen.current;
    if (!quiet) setLoading(true);
    try {
      const r = await page<T>(`${path}${sep}limit=50`);
      if (my !== gen.current) return;
      setRows(r.rows);
      setNext(r.next);
      setMore(false);
      setError('');
      setUpdated(Date.now());
    } catch (e) {
      if (my === gen.current && !(e instanceof AuthError)) setError((e as Error).message);
    } finally {
      if (my === gen.current) setLoading(false);
    }
  }, [path, sep]);
  // a new filter: start again from the newest
  useEffect(() => {
    setRows([]);
    setNext(null);
    setUpdated(null);
    setMore(false);
  }, [path]);
  usePoll(() => (more ? undefined : first(true)), ms, [path, more]);
  const loadMore = async () => {
    if (!next) return;
    const my = ++gen.current;
    setLoading(true);
    try {
      const r = await page<T>(`${path}${sep}limit=50&before=${encodeURIComponent(next)}`);
      if (my !== gen.current) return;
      setRows((x) => [...x, ...r.rows]);
      setNext(r.next);
      setMore(true);
    } catch (e) {
      if (!(e instanceof AuthError)) fail(e);
    } finally {
      if (my === gen.current) setLoading(false);
    }
  };
  return { rows, next, error, loading, updated, loaded: updated != null, reload: () => first(), loadMore };
}

// ---------------------------------------------------------------- messages

export const done = (message: string) => notifications.show({ message, color: 'teal', icon: <IconCheck size={16} />, autoClose: 2500 });
export const fail = (e: unknown) => {
  if (e instanceof AuthError) return;
  notifications.show({ title: 'Not done', message: (e as Error)?.message ?? String(e), color: 'red', autoClose: 7000 });
};

/** Run an action: a green note with `ok` when it worked, a red one with the server's message when not. */
export async function act<T>(fn: () => Promise<T>, ok?: string | ((r: T) => string)): Promise<T | undefined> {
  try {
    const r = await fn();
    if (ok) done(typeof ok === 'function' ? ok(r) : ok);
    return r;
  } catch (e) {
    fail(e);
    return undefined;
  }
}

/** Ask before an action: resolves true when confirmed. */
export function confirm({ title, body, label, danger }: { title: string; body: ReactNode; label: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) => {
    modals.openConfirmModal({
      title: <Text fw={600}>{title}</Text>,
      children: <Text size="sm">{body}</Text>,
      labels: { confirm: label, cancel: 'Cancel' },
      confirmProps: { color: danger ? 'red' : undefined },
      centered: true,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
      onClose: () => resolve(false),
    });
  });
}

/** a case-insensitive match of every word of q in any of the texts */
export const matches = (q: string, ...texts: (string | null | undefined)[]) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = texts.filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
};

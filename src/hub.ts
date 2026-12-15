/**
 * The open sockets and what each wants. One socket per SDK process; on it, one SLOT per subscription that process
 * receives. A slot has CREDIT: how many more events the process can take now (its free handlers). The hub leases up to
 * that many due deliveries and sends them; every ack or nack gives one credit back and the hub sends more.
 *
 * When to look for events, per subscription:
 *  - at once: a publish through this API process (wake), an ack/nack, a subscribe, a resume or replay in the UI;
 *  - for what this process cannot see (a publish through another API process, a delayed event coming due, a retry
 *    after its backoff, an expired lease): ONE query per API process every POLL_CHECK_MS asks which subscriptions
 *    with free credit here have something due, and those are woken.
 * Every 20 s each socket gets a `tick` (the SDK reconnects when it hears nothing for 45 s) and consumers.last_seen_at
 * is refreshed for every slot (the UI's "online").
 */
import type { ServerWebSocket } from "bun";
import { sql } from "drizzle-orm";
import type { Client } from "./auth";
import { config } from "./config";
import { db, pool } from "./db/client";
import { consumers } from "./db/schema";
import { lease } from "./queue";

export type ConnData = {
  id: string;
  client?: Client;
  consumer?: string;
  host?: string | null;
  sdk?: string | null;
  slots: Map<string, Slot>;
  helloTimer?: ReturnType<typeof setTimeout>;
  closed?: boolean;
};
export type Conn = ServerWebSocket<ConnData>;

export type Slot = {
  conn: Conn;
  subscriptionId: string;
  name: string;
  /** the handlers the process runs at once for this subscription */
  max: number;
  credit: number;
  busy: boolean;
  again: boolean;
};

const bySubscription = new Map<string, Set<Slot>>();
const conns = new Set<Conn>();

export function send(ws: Conn, msg: unknown) {
  if (ws.data.closed) return;
  ws.send(JSON.stringify(msg));
}

export function addConn(ws: Conn) {
  conns.add(ws);
  ensureTimers();
}

export function removeConn(ws: Conn) {
  ws.data.closed = true;
  conns.delete(ws);
  for (const slot of ws.data.slots.values()) removeSlot(slot);
  ws.data.slots.clear();
}

export function addSlot(slot: Slot) {
  const old = slot.conn.data.slots.get(slot.name);
  if (old) removeSlot(old);
  slot.conn.data.slots.set(slot.name, slot);
  let set = bySubscription.get(slot.subscriptionId);
  if (!set) bySubscription.set(slot.subscriptionId, (set = new Set()));
  set.add(slot);
  void touch(slot);
  pump(slot);
}

export function removeSlot(slot: Slot) {
  slot.credit = 0;
  const set = bySubscription.get(slot.subscriptionId);
  set?.delete(slot);
  if (set && !set.size) bySubscription.delete(slot.subscriptionId);
  if (slot.conn.data.slots.get(slot.name) === slot) slot.conn.data.slots.delete(slot.name);
}

/** the process finished `n` events of this subscription: give the credit back and send more */
export function giveCredit(slot: Slot, n: number) {
  slot.credit = Math.min(slot.max, slot.credit + n);
  pump(slot);
}

/** look for due events for every slot of this subscription (in this process) */
export function wake(subscriptionId: string) {
  const set = bySubscription.get(subscriptionId);
  if (set) for (const slot of set) pump(slot);
}

const open = (slot: Slot) => !slot.conn.data.closed && slot.conn.data.slots.get(slot.name) === slot;

/** leases and sends while the slot has credit; one run at a time per slot (a wake meanwhile runs it again) */
async function pump(slot: Slot): Promise<void> {
  if (slot.busy) {
    slot.again = true;
    return;
  }
  slot.busy = true;
  try {
    do {
      slot.again = false;
      while (slot.credit > 0 && open(slot)) {
        const events = await lease(slot.subscriptionId, slot.conn.data.consumer!, Math.min(slot.credit, 100));
        if (!events.length) break;
        // a socket that closed meanwhile: these leases run out and the events are handed out again
        if (!open(slot)) break;
        slot.credit -= events.length;
        send(slot.conn, { type: "events", name: slot.name, events });
      }
    } while (slot.again && slot.credit > 0 && open(slot));
  } catch (err) {
    console.error(`[hub] ${slot.name}: lease failed:`, (err as Error).message);
  } finally {
    slot.busy = false;
  }
}

async function touch(slot: Slot) {
  const d = slot.conn.data;
  await db
    .insert(consumers)
    .values({ subscriptionId: slot.subscriptionId, consumerId: d.consumer!, host: d.host ?? null, sdkVersion: d.sdk ?? null })
    .onConflictDoUpdate({
      target: [consumers.subscriptionId, consumers.consumerId],
      set: { lastSeenAt: sql`now()`, host: sql`excluded.host`, sdkVersion: sql`excluded.sdk_version` },
    })
    .catch((err) => console.error("[hub] consumer seen:", err.message));
}

let checking = false;
async function checkDue() {
  if (checking) return;
  const ids = [...bySubscription.entries()].filter(([, set]) => [...set].some((s) => s.credit > 0)).map(([id]) => id);
  if (!ids.length) return;
  checking = true;
  try {
    const r = await pool.query(
      `select distinct subscription_id from deliveries
        where subscription_id = any($1::uuid[]) and status = 'pending'
          and ((claimed_by is null and next_attempt_at <= now() and expires_at > now()) or (claimed_by is not null and claimed_until <= now()))`,
      [ids],
    );
    for (const row of r.rows) wake(row.subscription_id);
  } catch (err) {
    console.error("[hub] due check failed:", (err as Error).message);
  } finally {
    checking = false;
  }
}

let timers: ReturnType<typeof setInterval>[] = [];
function ensureTimers() {
  if (timers.length) return;
  timers = [
    setInterval(checkDue, Math.max(100, config.pollCheckMs)),
    setInterval(() => {
      for (const ws of conns) if (ws.data.consumer) send(ws, { type: "tick" });
      for (const set of bySubscription.values()) for (const slot of set) void touch(slot);
    }, 20_000),
  ];
  for (const t of timers) t.unref?.();
}

export const hubStats = () => ({ sockets: conns.size, slots: [...bySubscription.values()].reduce((n, s) => n + s.size, 0) });

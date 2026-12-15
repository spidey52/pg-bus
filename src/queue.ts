/**
 * The queue is the `deliveries` table (no queue library). Consumers pull:
 *
 *   lease    a consumer takes up to N due deliveries of ITS subscription for lease_seconds (claimed_by/claimed_until),
 *            attempts + 1. One round trip under a transaction advisory lock, so max_in_flight holds across consumers;
 *            for an `ordered` subscription only the oldest pending delivery of each key may be leased.
 *   ack      done: delivered.
 *   nack     failed: back to pending after a backoff (10 s, 20 s, 40 s … 1 h), or dead after max_attempts.
 *   extend   the handler is still running: the lease is renewed (the SDK does this by itself).
 *   timeout  a lease that ran out without an answer (the consumer died) counts as a failed try, like a nack.
 *   expire   a pending delivery past its deadline (expires_at) is never leased; the sweep marks it expired. A nack
 *            or timeout after the deadline makes it expired instead of trying again. An ack after it still counts.
 *
 * Every ack / nack / extend applies only to a delivery the consumer still holds (claimed_by), so a late answer after
 * its lease was taken over never overwrites the newer try.
 */
import { pool } from "./db/client";

export type Leased = {
  deliveryId: string;
  attempt: number;
  leaseUntil: string;
  id: string;
  topic: string;
  key: string | null;
  source: string;
  createdAt: string;
  /** not handed out after this */
  expiresAt: string;
  payload: unknown;
};

const int = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0);

/** the backoff after try number `attempts`, in SQL: 10 s doubling, at most 1 hour, ±15 % */
const BACKOFF = (attempts: string) => `make_interval(secs => (least(3600, 10 * power(2, greatest(${attempts} - 1, 0))) * (0.85 + random() * 0.3))::int)`;

/**
 * Leases that ran out without an answer: a failed try each (a `timeout` attempt row), then pending after a backoff,
 * dead after max_attempts, or expired past the deadline. `subscriptionId` null = every subscription (the periodic sweep).
 */
export function reapSql(subscriptionId: string | null, q: (s: string) => string): string {
  const only = subscriptionId ? `and d.subscription_id = ${q(subscriptionId)}` : "";
  return `with expired as (
  select d.id, d.claimed_by, d.claimed_at from deliveries d
   where d.status = 'pending' and d.claimed_by is not null and d.claimed_until <= now() ${only}
   for update of d skip locked
), upd as (
  update deliveries d
     set status = case when d.expires_at <= now() then 'expired' when d.attempts >= s.max_attempts then 'dead' else 'pending' end,
         next_attempt_at = now() + ${BACKOFF("d.attempts")},
         claimed_by = null, claimed_until = null,
         last_error = 'lease ran out without an answer (consumer ' || expired.claimed_by || ')'
    from expired, subscriptions s
   where d.id = expired.id and s.id = d.subscription_id
  returning d.id
)
insert into attempts (delivery_id, consumer, outcome, duration_ms, error)
select e.id, e.claimed_by, 'timeout', (extract(epoch from now() - e.claimed_at) * 1000)::int, 'lease ran out without an answer'
  from expired e join upd on upd.id = e.id`;
}

/** the periodic sweep: every subscription's leases that ran out */
export async function reapTimedOut(): Promise<number> {
  const c = await pool.connect();
  try {
    const r = await c.query(reapSql(null, (s) => c.escapeLiteral(s)));
    return r.rowCount ?? 0;
  } finally {
    c.release();
  }
}

/**
 * The periodic sweep: pending deliveries past their deadline and not being handled become expired (in batches).
 * Returns how many.
 */
export async function expireDue(batch = 5000): Promise<number> {
  let total = 0;
  for (;;) {
    const r = await pool.query(
      `update deliveries set status = 'expired'
        where id in (select id from deliveries
                      where status = 'pending' and claimed_by is null and expires_at <= now()
                      limit $1 for update skip locked)`,
      [batch],
    );
    total += r.rowCount ?? 0;
    if ((r.rowCount ?? 0) < batch) return total;
  }
}

/** leases up to `want` due deliveries of one subscription to `consumer` (none when the subscription is paused) */
export async function lease(subscriptionId: string, consumer: string, want: number): Promise<Leased[]> {
  const w = int(want);
  if (w <= 0) return [];
  const client = await pool.connect();
  try {
    const q = (s: string) => client.escapeLiteral(s);
    const sub = q(subscriptionId);
    const text = `begin;
select pg_advisory_xact_lock(hashtext('pg-bus:lease'));
${reapSql(subscriptionId, q)};
with sub as (
  select id, max_in_flight, lease_seconds, ordered from subscriptions where id = ${sub} and active
), held as (
  select count(*)::int as n from deliveries where subscription_id = ${sub} and status = 'pending' and claimed_by is not null
), room as (
  select greatest(0, least(${w}, sub.max_in_flight - held.n))::int as n from sub, held
), picked as (
  select d.id from deliveries d, sub
   where d.subscription_id = sub.id and d.status = 'pending' and d.claimed_by is null and d.next_attempt_at <= now()
     and d.expires_at > now()
     and (not sub.ordered or d.key is null or not exists (
           select 1 from deliveries e
            where e.subscription_id = d.subscription_id and e.key = d.key and e.status = 'pending' and e.id < d.id
              and e.expires_at > now()))
   order by d.next_attempt_at, d.id
   limit (select n from room)
), leased as (
  update deliveries d
     set claimed_by = ${q(consumer)}, claimed_at = now(), attempts = d.attempts + 1,
         claimed_until = now() + make_interval(secs => sub.lease_seconds)
    from picked, sub
   where d.id = picked.id
  returning d.id, d.attempts, d.claimed_until, d.event_id, d.next_attempt_at, d.expires_at
)
select l.id as delivery_id, l.attempts, l.claimed_until, l.expires_at, e.id, e.topic, e.key, e.source, e.payload, e.created_at
  from leased l join events e on e.id = l.event_id
 order by l.next_attempt_at, l.id;
commit;`;
    const results = (await client.query(text)) as unknown as Array<{ rows: any[] }>;
    return results[3]!.rows.map((r) => ({
      deliveryId: r.delivery_id,
      attempt: Number(r.attempts),
      leaseUntil: new Date(r.claimed_until).toISOString(),
      id: r.id,
      topic: r.topic,
      key: r.key,
      source: r.source,
      createdAt: new Date(r.created_at).toISOString(),
      expiresAt: new Date(r.expires_at).toISOString(),
      payload: r.payload,
    }));
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** done: the ids this consumer still held are delivered; returns those */
export async function ack(subscriptionId: string, consumer: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const r = await pool.query(
    `with upd as (
       update deliveries
          set status = 'delivered', delivered_at = now(), claimed_by = null, claimed_until = null, last_error = null
        where id = any($1::uuid[]) and subscription_id = $2 and claimed_by = $3 and status = 'pending'
       returning id, claimed_at
     )
     insert into attempts (delivery_id, consumer, outcome, duration_ms)
     select id, $3, 'ack', (extract(epoch from now() - claimed_at) * 1000)::int from upd
     returning delivery_id`,
    [ids, subscriptionId, consumer],
  );
  return r.rows.map((x) => x.delivery_id);
}

export type NackItem = { id: string; error?: string | null; retryInSeconds?: number | null };

/**
 * failed: each held delivery goes back to pending after a backoff (or `retryInSeconds`), dead after max_attempts, or
 * expired when its deadline has passed (one whose next try would come after the deadline is expired by the sweep)
 */
export async function nack(subscriptionId: string, consumer: string, items: NackItem[]): Promise<{ id: string; status: "pending" | "dead" | "expired" }[]> {
  if (!items.length) return [];
  const r = await pool.query(
    `with input as (
       select * from unnest($1::uuid[], $2::text[], $3::int[]) as t(id, error, retry_in)
     ), upd as (
       update deliveries d
          set status = case when d.expires_at <= now() then 'expired' when d.attempts >= s.max_attempts then 'dead' else 'pending' end,
              next_attempt_at = now() + coalesce(make_interval(secs => input.retry_in), ${BACKOFF("d.attempts")}),
              claimed_by = null, claimed_until = null,
              last_error = coalesce(input.error, 'failed')
         from input, subscriptions s
        where d.id = input.id and s.id = d.subscription_id
          and d.subscription_id = $4 and d.claimed_by = $5 and d.status = 'pending'
       returning d.id, d.status, d.claimed_at, d.last_error
     ), log as (
       insert into attempts (delivery_id, consumer, outcome, duration_ms, error)
       select id, $5, 'nack', (extract(epoch from now() - claimed_at) * 1000)::int, last_error from upd
     )
     select id, status from upd`,
    [
      items.map((i) => i.id),
      items.map((i) => (i.error == null ? null : String(i.error).slice(0, 2000))),
      items.map((i) => (i.retryInSeconds == null ? null : Math.min(86_400 * 7, int(i.retryInSeconds)))),
      subscriptionId,
      consumer,
    ],
  );
  return r.rows.map((x) => ({ id: x.id, status: x.status }));
}

/** renews the leases this consumer still holds; returns those ids */
export async function extend(subscriptionId: string, consumer: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const r = await pool.query(
    `update deliveries d set claimed_until = now() + make_interval(secs => s.lease_seconds)
       from subscriptions s
      where s.id = d.subscription_id and d.id = any($1::uuid[]) and d.subscription_id = $2 and d.claimed_by = $3 and d.status = 'pending'
     returning d.id`,
    [ids, subscriptionId, consumer],
  );
  return r.rows.map((x) => x.id);
}

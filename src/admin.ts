/**
 * The admin API (Authorization: Bearer ADMIN_TOKEN), used by the UI: services (clients), subscriptions (declared by
 * the services' SDKs; here pause, replay, send dead or expired again, delete), events, deliveries, and the overview numbers.
 */
import { and, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { newClientKey, requireAdmin, sha256 } from "./auth";
import { config, VERSION } from "./config";
import { db, pool } from "./db/client";
import { attempts, clients, consumers, deliveries, events, subscriptions } from "./db/schema";
import { parseInput, publish, PublishError } from "./publish";
import { matchesAny, patternError } from "./topics";
import { wake } from "./hub";

export const admin = new Hono();
admin.use("*", requireAdmin);

class Bad extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

admin.onError((err, c) => {
  if (err instanceof Bad) return c.json({ success: false, message: err.message }, err.status);
  if (err instanceof PublishError) return c.json({ success: false, message: err.message }, err.status);
  // Drizzle wraps the driver's error: the Postgres code is on it or on its cause
  const e = err as { code?: string; cause?: { code?: string } };
  const code = e.code ?? e.cause?.code;
  if (code === "23505") return c.json({ success: false, message: "That name is taken" }, 409);
  if (code === "22P02") return c.json({ success: false, message: "Not a valid id" }, 400);
  console.error("[admin]", err);
  return c.json({ success: false, message: (err as Error).message }, 500);
});

const body = async (c: { req: { json: () => Promise<unknown> } }) => {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new Bad("Body must be a JSON object");
  return b as Record<string, unknown>;
};

const NAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;
const nameOf = (v: unknown) => {
  if (typeof v !== "string" || !NAME.test(v)) throw new Bad("name: 2–63 characters of a-z, 0-9, . _ -, starting with a letter or digit");
  return v;
};
const patterns = (v: unknown, field: string, allowEmpty: boolean) => {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : null;
  if (!list) throw new Bad(`${field}: a list of topic patterns`);
  const clean = [...new Set(list.map((p) => String(p).trim()).filter(Boolean))];
  if (!clean.length && !allowEmpty) throw new Bad(`${field}: at least one topic pattern`);
  for (const p of clean) {
    const e = patternError(p);
    if (e) throw new Bad(`${field}: ${e}`);
  }
  return clean;
};
const limitOf = (v: string | undefined, d = 50) => Math.min(500, Math.max(1, Number(v) || d));
const optText = (v: unknown) => (v == null || v === "" ? null : String(v).slice(0, 500));

// ---------------------------------------------------------------- overview

admin.get("/stats", async (c) => {
  const [subs, totals, topics] = await Promise.all([
    pool.query(`
      select s.id, s.name, s.active, s.topics, s.ordered, s.max_in_flight, s.max_age_seconds, cl.name as service,
             count(d.*) filter (where d.status = 'pending')::int as pending,
             count(d.*) filter (where d.status = 'pending' and d.claimed_by is null and d.next_attempt_at <= now())::int as due,
             count(d.*) filter (where d.status = 'pending' and d.claimed_by is not null)::int as in_flight,
             count(d.*) filter (where d.status = 'pending' and d.claimed_by is null and d.attempts > 0)::int as retrying,
             count(d.*) filter (where d.status = 'dead')::int as dead,
             count(d.*) filter (where d.status = 'expired')::int as expired,
             count(d.*) filter (where d.status = 'delivered' and d.delivered_at > now() - interval '24 hours')::int as delivered_24h,
             min(d.created_at) filter (where d.status = 'pending' and d.claimed_by is null and d.next_attempt_at <= now()) as oldest_due,
             max(d.delivered_at) as last_delivered_at,
             (select count(*)::int from consumers k where k.subscription_id = s.id and k.last_seen_at > now() - interval '90 seconds') as consumers_online,
             (select max(k.last_seen_at) from consumers k where k.subscription_id = s.id) as last_seen_at,
             (select a.error from attempts a join deliveries x on x.id = a.delivery_id
               where x.subscription_id = s.id and a.outcome <> 'ack' order by a.at desc limit 1) as last_error
        from subscriptions s
        join clients cl on cl.id = s.client_id
        left join deliveries d on d.subscription_id = s.id
       group by s.id, cl.name
       order by s.name`),
    pool.query(`
      select (select count(*)::int from events where created_at > now() - interval '24 hours') as events_24h,
             (select count(*)::int from events where created_at > now() - interval '1 hour') as events_1h,
             (select count(*)::int from deliveries where status = 'pending') as pending,
             (select count(*)::int from deliveries where status = 'dead') as dead,
             (select count(*)::int from deliveries where status = 'expired') as expired,
             (select count(*)::int from attempts where outcome <> 'ack' and at > now() - interval '24 hours') as failed_tries_24h,
             (select count(*)::int from consumers where last_seen_at > now() - interval '90 seconds') as consumers_online,
             (select count(*)::int from clients) as clients`),
    pool.query(`
      select topic, count(*)::int as n, max(created_at) as last_at
        from events where created_at > now() - interval '24 hours'
       group by topic order by n desc limit 30`),
  ]);
  return c.json({ success: true, data: { totals: totals.rows[0], subscriptions: subs.rows, topics: topics.rows } });
});

/** what the UI needs to know about this server: its time zone (TIMEZONE) and version */
admin.get("/info", (c) => c.json({ success: true, data: { timezone: config.timezone, version: VERSION } }));

/** events per hour for the last 24 hours, in TIMEZONE's hours (published, and delivered/failed tries) */
admin.get("/stats/hourly", async (c) => {
  const r = await pool.query(`
    with h as (select generate_series(date_trunc('hour', now(), $1) - interval '23 hours', date_trunc('hour', now(), $1), interval '1 hour') as hour)
    select h.hour,
           (select count(*)::int from events e where e.created_at >= h.hour and e.created_at < h.hour + interval '1 hour') as published,
           (select count(*)::int from attempts a where a.outcome = 'ack' and a.at >= h.hour and a.at < h.hour + interval '1 hour') as delivered,
           (select count(*)::int from attempts a where a.outcome <> 'ack' and a.at >= h.hour and a.at < h.hour + interval '1 hour') as failed
      from h order by h.hour`,
    [config.timezone],
  );
  return c.json({ success: true, data: r.rows });
});

// ---------------------------------------------------------------- clients

const clientView = (r: typeof clients.$inferSelect) => {
  const { keyHash: _h, ...rest } = r;
  return rest;
};

admin.get("/clients", async (c) => {
  const rows = await db.select().from(clients).orderBy(clients.name);
  return c.json({ success: true, data: rows.map(clientView) });
});

admin.post("/clients", async (c) => {
  const b = await body(c);
  const key = newClientKey();
  const [row] = await db
    .insert(clients)
    .values({
      name: nameOf(b.name),
      keyHash: sha256(key),
      keyHint: key.slice(-4),
      publishTopics: patterns(b.publishTopics ?? [], "publishTopics", true),
      note: optText(b.note),
    })
    .returning();
  return c.json({ success: true, data: { ...clientView(row!), key } }, 201);
});

admin.patch("/clients/:id", async (c) => {
  const b = await body(c);
  const set: Partial<typeof clients.$inferInsert> = {};
  if (b.publishTopics !== undefined) set.publishTopics = patterns(b.publishTopics, "publishTopics", true);
  if (b.active !== undefined) set.active = !!b.active;
  if (b.note !== undefined) set.note = optText(b.note);
  if (!Object.keys(set).length) throw new Bad("Nothing to change");
  const [row] = await db.update(clients).set(set).where(eq(clients.id, c.req.param("id"))).returning();
  if (!row) throw new Bad("No such client", 404);
  return c.json({ success: true, data: clientView(row) });
});

admin.post("/clients/:id/rotate", async (c) => {
  const key = newClientKey();
  const [row] = await db
    .update(clients)
    .set({ keyHash: sha256(key), keyHint: key.slice(-4) })
    .where(eq(clients.id, c.req.param("id")))
    .returning();
  if (!row) throw new Bad("No such client", 404);
  return c.json({ success: true, data: { ...clientView(row), key } });
});

admin.delete("/clients/:id", async (c) => {
  const [row] = await db.delete(clients).where(eq(clients.id, c.req.param("id"))).returning({ id: clients.id });
  if (!row) throw new Bad("No such client", 404);
  return c.json({ success: true, data: row });
});

// ---------------------------------------------------------------- subscriptions

const subscriptionList = () =>
  db
    .select({ subscription: subscriptions, service: clients.name })
    .from(subscriptions)
    .innerJoin(clients, eq(clients.id, subscriptions.clientId))
    .orderBy(subscriptions.name);

admin.get("/subscriptions", async (c) => {
  const rows = await subscriptionList();
  return c.json({ success: true, data: rows.map((r) => ({ ...r.subscription, service: r.service })) });
});

admin.get("/subscriptions/:id", async (c) => {
  const [row] = await db
    .select({ subscription: subscriptions, service: clients.name })
    .from(subscriptions)
    .innerJoin(clients, eq(clients.id, subscriptions.clientId))
    .where(eq(subscriptions.id, c.req.param("id")));
  if (!row) throw new Bad("No such subscription", 404);
  const ks = await db.select().from(consumers).where(eq(consumers.subscriptionId, row.subscription.id)).orderBy(desc(consumers.lastSeenAt)).limit(50);
  return c.json({ success: true, data: { ...row.subscription, service: row.service, consumers: ks } });
});

/** topics and delivery rules come from the service's code (the SDK declares them); here only pause/resume and the note */
admin.patch("/subscriptions/:id", async (c) => {
  const b = await body(c);
  const set: Partial<typeof subscriptions.$inferInsert> = {};
  if (b.active !== undefined) set.active = !!b.active;
  if (b.note !== undefined) set.note = optText(b.note);
  if (!Object.keys(set).length) throw new Bad("Only active and note can be changed here; the rest comes from the service's code");
  const [row] = await db
    .update(subscriptions)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(subscriptions.id, c.req.param("id")))
    .returning();
  if (!row) throw new Bad("No such subscription", 404);
  if (row.active) wake(row.id);
  return c.json({ success: true, data: row });
});

admin.delete("/subscriptions/:id", async (c) => {
  const [row] = await db.delete(subscriptions).where(eq(subscriptions.id, c.req.param("id"))).returning({ id: subscriptions.id });
  if (!row) throw new Bad("No such subscription", 404);
  return c.json({ success: true, data: row });
});

/**
 * Queues the stored events from `since` (and up to `until`) that match this subscription again: missing deliveries
 * are made, existing ones are reset to pending with a fresh count of tries (one being handled right now is left
 * alone). `dryRun: true` changes nothing and answers what it would do, so the UI can warn before delivered events
 * run through the handler again.
 */
admin.post("/subscriptions/:id/replay", async (c) => {
  const b = await body(c);
  const since = new Date(String(b.since ?? ""));
  const until = b.until ? new Date(String(b.until)) : new Date();
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())) throw new Bad("since (and until): ISO 8601 times");
  if (since > until) throw new Bad("since is after until");
  const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, c.req.param("id")));
  if (!s) throw new Bad("No such subscription", 404);
  const topics = await pool.query(`select distinct topic from events where created_at >= $1 and created_at <= $2`, [since, until]);
  const matching = topics.rows.map((r) => r.topic as string).filter((t) => matchesAny(s.topics, t));

  if (b.dryRun === true) {
    const zero = { events: 0, fresh: 0, delivered: 0, failed: 0, waiting: 0, handling: 0, queuedNow: 0 };
    const backlog = await pool.query(`select count(*)::int as n from deliveries where subscription_id = $1 and status = 'pending'`, [s.id]);
    if (!matching.length) return c.json({ success: true, data: { ...zero, queuedNow: backlog.rows[0].n } });
    const r = await pool.query(
      `select count(*)::int as events,
              count(*) filter (where d.id is null)::int as fresh,
              count(*) filter (where d.status = 'delivered')::int as delivered,
              count(*) filter (where d.status in ('dead', 'expired'))::int as failed,
              count(*) filter (where d.status = 'pending' and d.claimed_by is null)::int as waiting,
              count(*) filter (where d.status = 'pending' and d.claimed_by is not null)::int as handling
         from events e
         left join deliveries d on d.event_id = e.id and d.subscription_id = $1
        where e.created_at >= $2 and e.created_at <= $3 and e.topic = any($4::text[])`,
      [s.id, since, until, matching],
    );
    return c.json({ success: true, data: { ...r.rows[0], queuedNow: backlog.rows[0].n } });
  }

  if (!matching.length) return c.json({ success: true, data: { queued: 0 } });
  const r = await pool.query(
    `insert into deliveries (event_id, subscription_id, key, next_attempt_at, expires_at)
     select e.id, $1, e.key, now(), now() + make_interval(secs => $5) from events e
      where e.created_at >= $2 and e.created_at <= $3 and e.topic = any($4::text[])
      order by e.created_at, e.id
     on conflict (event_id, subscription_id) do update
        set status = 'pending', attempts = 0, next_attempt_at = now(), claimed_by = null, claimed_until = null,
            last_error = null, delivered_at = null, expires_at = excluded.expires_at
      where deliveries.claimed_by is null
     returning id`,
    [s.id, since, until, matching, s.maxAgeSeconds],
  );
  wake(s.id);
  return c.json({ success: true, data: { queued: r.rowCount ?? 0 } });
});

/**
 * Every dead (or expired) delivery of this subscription back to pending, with a fresh count of tries and a fresh
 * deadline (now + the subscription's max age: sending it again is the admin's choice, the event's own expiry is not
 * applied again).
 */
const again = (status: "dead" | "expired") => async (c: Context) => {
  const r = await pool.query(
    `update deliveries d
        set status = 'pending', attempts = 0, next_attempt_at = now(), claimed_by = null, claimed_until = null,
            expires_at = now() + make_interval(secs => s.max_age_seconds)
       from subscriptions s
      where s.id = d.subscription_id and d.subscription_id = $1 and d.status = $2 returning d.id`,
    [c.req.param("id"), status],
  );
  wake(c.req.param("id")!);
  return c.json({ success: true, data: { queued: r.rowCount ?? 0 } });
};
admin.post("/subscriptions/:id/retry-dead", again("dead"));
admin.post("/subscriptions/:id/retry-expired", again("expired"));

// ---------------------------------------------------------------- events

/** an event from the UI: source "admin" */
admin.post("/events", async (c) => {
  const out = await publish("admin", parseInput(await c.req.json().catch(() => null)));
  return c.json({ success: true, data: out }, out.duplicate ? 200 : 201);
});

admin.get("/events", async (c) => {
  const q = c.req.query();
  const where: SQL[] = [];
  if (q.topic) where.push(q.topic.includes("*") || q.topic.includes("#") ? sql`true` : eq(events.topic, q.topic));
  if (q.source) where.push(eq(events.source, q.source));
  if (q.key) where.push(eq(events.key, q.key));
  if (q.before) where.push(lt(events.id, q.before));
  const limit = limitOf(q.limit);
  let rows = await db
    .select()
    .from(events)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(events.id))
    .limit(q.topic && (q.topic.includes("*") || q.topic.includes("#")) ? 2000 : limit);
  if (q.topic && (q.topic.includes("*") || q.topic.includes("#"))) rows = rows.filter((r) => matchesAny([q.topic!], r.topic)).slice(0, limit);
  const ids = rows.map((r) => r.id);
  const counts = ids.length
    ? await db
        .select({ eventId: deliveries.eventId, status: deliveries.status, n: sql<number>`count(*)::int` })
        .from(deliveries)
        .where(inArray(deliveries.eventId, ids))
        .groupBy(deliveries.eventId, deliveries.status)
    : [];
  const byEvent = new Map<string, Record<string, number>>();
  for (const r of counts) byEvent.set(r.eventId, { ...(byEvent.get(r.eventId) ?? {}), [r.status]: r.n });
  return c.json({
    success: true,
    data: rows.map((r) => ({ ...r, deliveries: byEvent.get(r.id) ?? {} })),
    next: rows.length === limit ? rows[rows.length - 1]!.id : null,
  });
});

admin.get("/events/:id", async (c) => {
  const [ev] = await db.select().from(events).where(eq(events.id, c.req.param("id")));
  if (!ev) throw new Bad("No such event", 404);
  const ds = await db
    .select({
      id: deliveries.id,
      subscriptionId: deliveries.subscriptionId,
      subscription: subscriptions.name,
      status: deliveries.status,
      attempts: deliveries.attempts,
      nextAttemptAt: deliveries.nextAttemptAt,
      claimedBy: deliveries.claimedBy,
      claimedUntil: deliveries.claimedUntil,
      lastError: deliveries.lastError,
      deliveredAt: deliveries.deliveredAt,
      expiresAt: deliveries.expiresAt,
    })
    .from(deliveries)
    .innerJoin(subscriptions, eq(subscriptions.id, deliveries.subscriptionId))
    .where(eq(deliveries.eventId, ev.id))
    .orderBy(subscriptions.name);
  const tries = ds.length
    ? await db
        .select()
        .from(attempts)
        .where(
          inArray(
            attempts.deliveryId,
            ds.map((d) => d.id),
          ),
        )
        .orderBy(attempts.at)
    : [];
  return c.json({ success: true, data: { event: ev, deliveries: ds.map((d) => ({ ...d, tries: tries.filter((t) => t.deliveryId === d.id) })) } });
});

// ---------------------------------------------------------------- deliveries

admin.get("/deliveries", async (c) => {
  const q = c.req.query();
  const where: SQL[] = [];
  if (q.status === "retrying") where.push(sql`${deliveries.status} = 'pending' and ${deliveries.claimedBy} is null and ${deliveries.attempts} > 0`);
  else if (q.status === "leased") where.push(sql`${deliveries.status} = 'pending' and ${deliveries.claimedBy} is not null`);
  else if (q.status) where.push(eq(deliveries.status, q.status));
  if (q.subscription) where.push(eq(deliveries.subscriptionId, q.subscription));
  if (q.before) where.push(lt(deliveries.id, q.before));
  const limit = limitOf(q.limit);
  const rows = await db
    .select({
      id: deliveries.id,
      eventId: deliveries.eventId,
      topic: events.topic,
      key: deliveries.key,
      source: events.source,
      subscriptionId: deliveries.subscriptionId,
      subscription: subscriptions.name,
      status: deliveries.status,
      attempts: deliveries.attempts,
      nextAttemptAt: deliveries.nextAttemptAt,
      claimedBy: deliveries.claimedBy,
      claimedUntil: deliveries.claimedUntil,
      lastError: deliveries.lastError,
      deliveredAt: deliveries.deliveredAt,
      createdAt: deliveries.createdAt,
      expiresAt: deliveries.expiresAt,
    })
    .from(deliveries)
    .innerJoin(events, eq(events.id, deliveries.eventId))
    .innerJoin(subscriptions, eq(subscriptions.id, deliveries.subscriptionId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(deliveries.id))
    .limit(limit);
  return c.json({ success: true, data: rows, next: rows.length === limit ? rows[rows.length - 1]!.id : null });
});

/** a dead, expired or waiting delivery: try now, with a fresh count of tries and a fresh deadline */
admin.post("/deliveries/:id/retry", async (c) => {
  const r = await pool.query(
    `update deliveries d
        set status = 'pending', attempts = 0, next_attempt_at = now(), claimed_by = null, claimed_until = null,
            expires_at = now() + make_interval(secs => s.max_age_seconds)
       from subscriptions s
      where s.id = d.subscription_id and d.id = $1 and d.status <> 'delivered' and d.claimed_by is null
     returning d.subscription_id`,
    [c.req.param("id")],
  );
  if (!r.rowCount) throw new Bad("Not found, already delivered, or leased by a consumer right now", 409);
  wake(r.rows[0].subscription_id);
  return c.json({ success: true, data: { id: c.req.param("id") } });
});

/** gives up on a pending delivery (e.g. an ordered key held back by one that can never succeed) */
admin.post("/deliveries/:id/skip", async (c) => {
  const r = await pool.query(
    `update deliveries set status = 'dead', last_error = 'skipped by admin', claimed_by = null, claimed_until = null
      where id = $1 and status = 'pending' and claimed_by is null returning id`,
    [c.req.param("id")],
  );
  if (!r.rowCount) throw new Bad("Not pending, or leased by a consumer right now", 409);
  return c.json({ success: true, data: { id: c.req.param("id") } });
});

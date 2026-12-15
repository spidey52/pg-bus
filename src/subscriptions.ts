/**
 * Declaring a subscription from a service's code (the SDK's `subscribe`, on every connect): created the first time,
 * its topics and rules updated after that. A subscription belongs to the service that declared it first; another
 * service's key may neither change nor receive it. `active` (pause) and `note` stay as the UI set them.
 */
import { and, eq } from "drizzle-orm";
import type { Client } from "./auth";
import { config } from "./config";
import { db, pool } from "./db/client";
import { subscriptions } from "./db/schema";
import { patternError } from "./topics";

export type Subscription = typeof subscriptions.$inferSelect;

export class DeclareError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404,
  ) {
    super(message);
  }
}

const NAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;

const intIn = (v: unknown, field: string, min: number, max: number, d: number) => {
  if (v === undefined || v === null) return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new DeclareError(`${field}: a whole number ${min} … ${max}`, 400);
  return n;
};

export async function declareSubscription(client: Client, name: unknown, b: Record<string, unknown>): Promise<Subscription> {
  if (typeof name !== "string" || !NAME.test(name)) throw new DeclareError("name: 2–63 characters of a-z, 0-9, . _ -, starting with a letter or digit", 400);
  const list = Array.isArray(b.topics) ? b.topics.map((t) => String(t).trim()).filter(Boolean) : [];
  if (!list.length) throw new DeclareError("topics: at least one topic pattern", 400);
  for (const p of list) {
    const e = patternError(p);
    if (e) throw new DeclareError(`topics: ${e}`, 400);
  }
  const fields = {
    topics: [...new Set(list)],
    maxAttempts: intIn(b.maxAttempts, "maxAttempts", 1, 100, 12),
    maxInFlight: intIn(b.maxInFlight, "maxInFlight", 1, 1000, 50),
    leaseSeconds: intIn(b.leaseSeconds, "leaseSeconds", 5, 3600, 60),
    ordered: !!b.ordered,
    // the subscriber's limit; without one, the safety net (DEFAULT_MAX_AGE_DAYS, 7)
    maxAgeSeconds: intIn(b.maxAge, "maxAge", 60, 30 * 86_400, Math.round(config.defaultMaxAgeDays * 86_400)),
  };
  const [old] = await db.select().from(subscriptions).where(eq(subscriptions.name, name)).limit(1);
  if (old && old.clientId !== client.id) throw new DeclareError(`Subscription ${name} belongs to another service`, 403);
  const [row] = old
    ? await db
        .update(subscriptions)
        .set({ ...fields, updatedAt: new Date() })
        .where(and(eq(subscriptions.id, old.id), eq(subscriptions.clientId, client.id)))
        .returning()
    : await db
        .insert(subscriptions)
        .values({ name, clientId: client.id, ...fields })
        .onConflictDoNothing({ target: subscriptions.name })
        .returning();
  if (!row) throw new DeclareError(`Subscription ${name} was just declared by another service`, 403);
  if (old && old.maxAgeSeconds !== row.maxAgeSeconds) {
    // a new max age applies to what is still waiting too: from when each became due (or was sent again)
    await pool.query(
      `update deliveries d
          set expires_at = least(coalesce(e.expires_at, 'infinity'), greatest(e.deliver_at, d.created_at) + make_interval(secs => $2))
         from events e
        where e.id = d.event_id and d.subscription_id = $1 and d.status = 'pending' and d.claimed_by is null`,
      [row.id, row.maxAgeSeconds],
    );
  }
  return row;
}

/** this service's subscription by name */
export async function ownSubscription(client: Client, name: string): Promise<Subscription> {
  const [s] = await db.select().from(subscriptions).where(eq(subscriptions.name, name)).limit(1);
  if (!s) throw new DeclareError(`No subscription ${name}`, 404);
  if (s.clientId !== client.id) throw new DeclareError(`Subscription ${name} belongs to another service`, 403);
  return s;
}

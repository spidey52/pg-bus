/**
 * Publishing: the event and one delivery per matching subscription are written in ONE transaction, so a stored event
 * always has its deliveries. A paused subscription still gets its delivery (it waits until resumed); a subscription
 * made later does not see older events unless replayed (src/admin.ts). After the commit, the sockets in this
 * process waiting for those subscriptions are sent the event at once.
 *
 * Each delivery's deadline (expires_at) = the earliest of the event's own expiry (expiresIn / expiresAt) and the moment
 * the event is due (deliver_at) + the subscription's max age.
 */
import { and, eq, sql } from "drizzle-orm";
import { config } from "./config";
import { db } from "./db/client";
import { deliveries, events, subscriptions } from "./db/schema";
import { matchesAny, topicError } from "./topics";
import { wake } from "./hub";

export const MAX_KEY_LENGTH = 200;
export const MAX_DELAY_SECONDS = 30 * 24 * 3600;

export class PublishError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 413 = 400,
  ) {
    super(message);
  }
}

export type PublishInput = {
  topic: string;
  key?: string | null;
  payload?: unknown;
  /** the publisher's own id for this event: the same one twice is stored once */
  dedupeKey?: string | null;
  /** not delivered before this many seconds from now */
  delaySeconds?: number;
  /** or not before this time (ISO 8601) */
  deliverAt?: string;
  /** useless to every subscriber this many seconds from now: not handed out after that (at most 30 days) */
  expiresIn?: number;
  /** or after this time (ISO 8601) */
  expiresAt?: string;
};

export type Published = { id: string; duplicate: boolean; deliveries: number; deliverAt: string };

/** checks a request body; throws PublishError with what is wrong */
export function parseInput(body: unknown): PublishInput & { deliverAtDate: Date; expiresAtDate: Date | null } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new PublishError("body must be a JSON object");
  const b = body as Record<string, unknown>;
  const terr = topicError(b.topic);
  if (terr) throw new PublishError(terr);
  for (const f of ["key", "dedupeKey"] as const) {
    const v = b[f];
    if (v != null && (typeof v !== "string" || v.length > MAX_KEY_LENGTH)) throw new PublishError(`${f} must be a string of at most ${MAX_KEY_LENGTH} characters`);
  }
  const payload = b.payload === undefined ? {} : b.payload;
  const size = Buffer.byteLength(JSON.stringify(payload));
  if (size > config.maxPayloadBytes) throw new PublishError(`payload is ${size} bytes, more than ${config.maxPayloadBytes}`, 413);

  let deliverAtDate = new Date();
  if (b.delaySeconds != null && b.deliverAt != null) throw new PublishError("give delaySeconds or deliverAt, not both");
  if (b.delaySeconds != null) {
    const d = Number(b.delaySeconds);
    if (!Number.isFinite(d) || d < 0 || d > MAX_DELAY_SECONDS) throw new PublishError(`delaySeconds must be 0 … ${MAX_DELAY_SECONDS}`);
    deliverAtDate = new Date(Date.now() + d * 1000);
  } else if (b.deliverAt != null) {
    const t = typeof b.deliverAt === "string" ? new Date(b.deliverAt) : new Date(NaN);
    if (Number.isNaN(t.getTime())) throw new PublishError("deliverAt must be an ISO 8601 time");
    if (t.getTime() - Date.now() > MAX_DELAY_SECONDS * 1000) throw new PublishError("deliverAt is more than 30 days ahead");
    deliverAtDate = t;
  }
  let expiresAtDate: Date | null = null;
  if (b.expiresIn != null && b.expiresAt != null) throw new PublishError("give expiresIn or expiresAt, not both");
  if (b.expiresIn != null) {
    const d = Number(b.expiresIn);
    if (!Number.isFinite(d) || d <= 0 || d > MAX_DELAY_SECONDS) throw new PublishError(`expiresIn must be more than 0 and at most ${MAX_DELAY_SECONDS} seconds`);
    expiresAtDate = new Date(Date.now() + d * 1000);
  } else if (b.expiresAt != null) {
    const t = typeof b.expiresAt === "string" ? new Date(b.expiresAt) : new Date(NaN);
    if (Number.isNaN(t.getTime())) throw new PublishError("expiresAt must be an ISO 8601 time");
    if (t.getTime() - Date.now() > MAX_DELAY_SECONDS * 1000) throw new PublishError("expiresAt is more than 30 days ahead");
    expiresAtDate = t;
  }
  if (expiresAtDate && expiresAtDate.getTime() <= Math.max(Date.now(), deliverAtDate.getTime())) {
    throw new PublishError("the event would expire before it is due");
  }
  return {
    topic: b.topic as string,
    key: (b.key as string | undefined) ?? null,
    payload,
    dedupeKey: (b.dedupeKey as string | undefined) ?? null,
    deliverAtDate,
    expiresAtDate,
  };
}

/** stores an event from `source` and queues its deliveries */
export async function publish(source: string, input: ReturnType<typeof parseInput>): Promise<Published> {
  let woken: string[] = [];
  const out = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(events)
      .values({
        topic: input.topic,
        key: input.key ?? null,
        payload: input.payload ?? {},
        source,
        dedupeKey: input.dedupeKey ?? null,
        deliverAt: input.deliverAtDate,
        expiresAt: input.expiresAtDate,
      })
      .onConflictDoNothing({ target: [events.source, events.dedupeKey], where: sql`dedupe_key is not null` })
      .returning({ id: events.id, deliverAt: events.deliverAt });

    if (!row) {
      // the same source + dedupe key was published before: answer with that event, queue nothing
      const [old] = await tx
        .select({ id: events.id, deliverAt: events.deliverAt })
        .from(events)
        .where(and(eq(events.source, source), eq(events.dedupeKey, input.dedupeKey!)))
        .limit(1);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(deliveries).where(eq(deliveries.eventId, old!.id));
      return { id: old!.id, duplicate: true, deliveries: n, deliverAt: old!.deliverAt.toISOString() };
    }

    const subs = await tx.select({ id: subscriptions.id, topics: subscriptions.topics, maxAge: subscriptions.maxAgeSeconds }).from(subscriptions);
    const targets = subs.filter((s) => matchesAny(s.topics, input.topic));
    if (targets.length) {
      const due = Math.max(Date.now(), row.deliverAt.getTime());
      await tx.insert(deliveries).values(
        targets.map((s) => {
          const age = new Date(due + s.maxAge * 1000);
          const expiresAt = input.expiresAtDate && input.expiresAtDate < age ? input.expiresAtDate : age;
          return { eventId: row.id, subscriptionId: s.id, key: input.key ?? null, nextAttemptAt: row.deliverAt, expiresAt };
        }),
      );
    }
    if (row.deliverAt.getTime() <= Date.now()) woken = targets.map((t) => t.id);
    return { id: row.id, duplicate: false, deliveries: targets.length, deliverAt: row.deliverAt.toISOString() };
  });
  for (const id of woken) wake(id);
  return out;
}

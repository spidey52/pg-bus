/**
 * pg-bus's own tables (Drizzle defaults: schema `public`, every id uuidv7()).
 *
 *   clients        services: each has a key (only its sha256 is kept), publishes, and owns its subscriptions
 *   subscriptions  a named stream of events for one service: topic patterns + delivery rules (declared by the SDK)
 *   consumers      the SDK processes pulling a subscription right now (which VM, last seen), for the UI
 *   events         what was published (append-only, kept RETENTION_DAYS)
 *   deliveries     one row per event per matching subscription: THE QUEUE (pending → delivered | dead | expired)
 *   attempts       every outcome of a lease (ack, nack, timeout = the lease ran out), for the UI
 *
 * Pull, not push: a consumer (the SDK on a VM) leases deliveries (claimed_by / claimed_until), handles them and acks;
 * a nack or a lease that runs out is tried again later, until max_attempts, then dead.
 *
 * Deadlines: every delivery has expires_at = the earliest of the event's own expiry (publisher's expiresIn) and the
 * delivery's creation + the subscription's max_age_seconds (the subscriber's maxAge; default 7 days = the safety net).
 * A delivery past it is never handed out; the sweep marks it expired. A handler already running may finish.
 */
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const id = () => uuid().primaryKey().default(sql`uuidv7()`);
const at = (name: string) => timestamp(name, { withTimezone: true });

export const clients = pgTable("clients", {
  id: id(),
  name: text().notNull().unique(),
  /** sha256 hex of the key; the key itself is shown once, when made or rotated */
  keyHash: text("key_hash").notNull().unique(),
  /** the key's last 4 characters, to tell keys apart in the UI */
  keyHint: text("key_hint").notNull(),
  /** topic patterns this service may publish; empty = any topic */
  publishTopics: text("publish_topics").array().notNull().default(sql`'{}'::text[]`),
  active: boolean().notNull().default(true),
  note: text(),
  createdAt: at("created_at").notNull().defaultNow(),
  lastUsedAt: at("last_used_at"),
});

export const subscriptions = pgTable("subscriptions", {
  id: id(),
  /** e.g. hrms.attendance; unique across services */
  name: text().notNull().unique(),
  /** the service that declared it; only that service's key may pull from it or change it */
  clientId: uuid("client_id")
    .notNull()
    .references(() => clients.id, { onDelete: "cascade" }),
  /** topic patterns: `*` = one word, `#` = any number of words (orders.trip.* , hrms.#) */
  topics: text().array().notNull(),
  /** paused (from the UI) = deliveries still queue up, nobody gets them until resumed */
  active: boolean().notNull().default(true),
  /** tries (leases) before a delivery is dead */
  maxAttempts: integer("max_attempts").notNull().default(12),
  /** deliveries leased at once, across all consumers of this subscription */
  maxInFlight: integer("max_in_flight").notNull().default(50),
  /** how long a lease lasts; the SDK extends it while a handler is still running */
  leaseSeconds: integer("lease_seconds").notNull().default(60),
  /** one at a time per event key, in publish order (a failing one holds back the later ones of that key) */
  ordered: boolean().notNull().default(false),
  /** an event not handled this long after it was queued for this subscription is expired (the subscriber's maxAge) */
  maxAgeSeconds: integer("max_age_seconds").notNull().default(604800),
  note: text(),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const consumers = pgTable(
  "consumers",
  {
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    /** the SDK process: host-pid-random */
    consumerId: text("consumer_id").notNull(),
    host: text(),
    sdkVersion: text("sdk_version"),
    firstSeenAt: at("first_seen_at").notNull().defaultNow(),
    lastSeenAt: at("last_seen_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.subscriptionId, t.consumerId] }), index("consumers_last_seen").on(t.lastSeenAt)],
);

export const events = pgTable(
  "events",
  {
    id: id(),
    topic: text().notNull(),
    /** what the event is about (a trip id, a driver id): ordering for `ordered` subscriptions, and a search field */
    key: text(),
    payload: jsonb().notNull(),
    /** the publishing service's name ("admin" for one sent from the UI) */
    source: text().notNull(),
    /** a publisher's own id for the event: the same source + dedupe key is stored once */
    dedupeKey: text("dedupe_key"),
    createdAt: at("created_at").notNull().defaultNow(),
    /** not delivered before this (delayed events) */
    deliverAt: at("deliver_at").notNull().defaultNow(),
    /** useless to everyone after this (the publisher's expiresIn); null = no limit of its own */
    expiresAt: at("expires_at"),
  },
  (t) => [
    uniqueIndex("events_source_dedupe_key").on(t.source, t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
    index("events_created_at").on(t.createdAt),
    index("events_topic_created_at").on(t.topic, t.createdAt),
    index("events_key").on(t.key).where(sql`${t.key} is not null`),
  ],
);

export const deliveries = pgTable(
  "deliveries",
  {
    id: id(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    /** the event's key, copied for the ordered check */
    key: text(),
    /** pending | delivered | dead | expired */
    status: text().notNull().default("pending"),
    /** leases handed out so far */
    attempts: integer().notNull().default(0),
    nextAttemptAt: at("next_attempt_at").notNull().defaultNow(),
    /** the consumer holding the lease, and until when */
    claimedBy: text("claimed_by"),
    claimedUntil: at("claimed_until"),
    claimedAt: at("claimed_at"),
    lastError: text("last_error"),
    deliveredAt: at("delivered_at"),
    createdAt: at("created_at").notNull().defaultNow(),
    /** never handed out after this; then marked expired (see the top of this file) */
    expiresAt: at("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("deliveries_event_subscription").on(t.eventId, t.subscriptionId),
    index("deliveries_due").on(t.subscriptionId, t.nextAttemptAt, t.id).where(sql`${t.status} = 'pending' and ${t.claimedBy} is null`),
    index("deliveries_leased").on(t.claimedUntil).where(sql`${t.status} = 'pending' and ${t.claimedBy} is not null`),
    index("deliveries_pending_key").on(t.subscriptionId, t.key, t.id).where(sql`${t.status} = 'pending'`),
    index("deliveries_subscription_status").on(t.subscriptionId, t.status, t.createdAt),
    index("deliveries_pending_expiry").on(t.expiresAt).where(sql`${t.status} = 'pending'`),
  ],
);

export const attempts = pgTable(
  "attempts",
  {
    id: id(),
    deliveryId: uuid("delivery_id")
      .notNull()
      .references(() => deliveries.id, { onDelete: "cascade" }),
    at: at("at").notNull().defaultNow(),
    consumer: text().notNull(),
    /** ack | nack | timeout (the lease ran out without an answer) */
    outcome: text().notNull(),
    /** from the lease to the answer */
    durationMs: integer("duration_ms"),
    error: text(),
  },
  (t) => [index("attempts_delivery_at").on(t.deliveryId, t.at), index("attempts_at").on(t.at)],
);

export const STATUS = { pending: "pending", delivered: "delivered", dead: "dead", expired: "expired" } as const;

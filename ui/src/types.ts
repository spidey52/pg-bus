// What the admin API answers (src/admin.ts). Times are ISO strings.

export interface Info {
  timezone: string;
  version: string;
}

export interface Totals {
  events_1h: number;
  events_24h: number;
  pending: number;
  dead: number;
  expired: number;
  failed_tries_24h: number;
  consumers_online: number;
  clients: number;
}

/** a subscription with its counts (GET /stats) */
export interface SubStat {
  id: string;
  name: string;
  service: string;
  active: boolean;
  topics: string[];
  ordered: boolean;
  max_in_flight: number;
  max_age_seconds: number;
  pending: number;
  due: number;
  in_flight: number;
  retrying: number;
  dead: number;
  expired: number;
  delivered_24h: number;
  oldest_due: string | null;
  last_delivered_at: string | null;
  consumers_online: number;
  last_seen_at: string | null;
  last_error: string | null;
}

export interface Stats {
  totals: Totals;
  subscriptions: SubStat[];
  topics: { topic: string; n: number; last_at: string }[];
}

export interface Hour {
  hour: string;
  published: number;
  delivered: number;
  failed: number;
}

/** a service (the API calls it a client) */
export interface Client {
  id: string;
  name: string;
  keyHint: string;
  publishTopics: string[];
  active: boolean;
  note: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Subscription {
  id: string;
  name: string;
  clientId: string;
  service: string;
  topics: string[];
  active: boolean;
  maxAttempts: number;
  maxInFlight: number;
  leaseSeconds: number;
  ordered: boolean;
  maxAgeSeconds: number;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Consumer {
  subscriptionId: string;
  consumerId: string;
  host: string | null;
  sdkVersion: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export type Status = 'pending' | 'delivered' | 'dead' | 'expired';

export interface EventRow {
  id: string;
  topic: string;
  key: string | null;
  payload: unknown;
  source: string;
  dedupeKey: string | null;
  createdAt: string;
  deliverAt: string;
  expiresAt: string | null;
  /** how many deliveries of this event are in each status */
  deliveries: Partial<Record<Status, number>>;
}

export interface Attempt {
  id: string;
  deliveryId: string;
  consumer: string;
  outcome: 'ack' | 'nack' | 'timeout' | string;
  durationMs: number | null;
  error: string | null;
  at: string;
}

export interface EventDelivery {
  id: string;
  subscriptionId: string;
  subscription: string;
  status: Status;
  attempts: number;
  nextAttemptAt: string;
  claimedBy: string | null;
  claimedUntil: string | null;
  lastError: string | null;
  deliveredAt: string | null;
  expiresAt: string;
  tries: Attempt[];
}

export interface EventDetail {
  event: Omit<EventRow, 'deliveries'>;
  deliveries: EventDelivery[];
}

export interface DeliveryRow {
  id: string;
  eventId: string;
  topic: string;
  key: string | null;
  source: string;
  subscriptionId: string;
  subscription: string;
  status: Status;
  attempts: number;
  nextAttemptAt: string;
  claimedBy: string | null;
  claimedUntil: string | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
  expiresAt: string;
}

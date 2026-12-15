/**
 * @spidey52/pg-bus: publish and subscribe to pg-bus events. No dependencies; Bun, or Node 22+ (global WebSocket).
 *
 *   import { createEvents, RetryLater } from "@spidey52/pg-bus";
 *
 *   const bus = createEvents({ url: process.env.PG_BUS_URL!, key: process.env.PG_BUS_KEY! });
 *
 *   await bus.publish("orders.shipped", { orderId, customerId }, { key: orderId });
 *
 *   await bus.subscribe("billing.invoices", { topics: ["orders.*"] }, async (event) => {
 *     await createInvoice(event.payload.orderId);   // return = done; throw = tried again later
 *   });
 *
 *   process.on("SIGTERM", () => bus.close());   // finish what is running, then stop
 *
 * ONE connection per process. The first subscribe() opens a WebSocket to the pg-bus server; every subscription of
 * this process, and its acks, lease renewals and publishes, go over it. The service sends events the moment they are
 * there, never more than the free handlers (`concurrency`). The socket reconnects by itself (and declares the
 * subscriptions again). A process that only publishes never opens a socket: each publish is one HTTP request.
 *
 * Each event is leased to this process while its handler runs (the SDK renews the lease), then acked, or nacked when
 * the handler throws. An event whose handler never answers (the process died) is handed out again after its lease. So
 * handlers run AT LEAST once: make them safe to repeat (use event.id).
 */
import { hostname } from "node:os";

export const SDK_VERSION = "0.1.0";

export type Logger = {
  info: (msg: string, extra?: Record<string, unknown>) => void;
  warn: (msg: string, extra?: Record<string, unknown>) => void;
  error: (msg: string, extra?: Record<string, unknown>) => void;
};

export type EventsOptions = {
  /** the pg-bus server, e.g. https://bus.example.com */
  url: string;
  /** this service's key (pgb_…), made in the pg-bus UI under Services */
  key: string;
  /** names this process in the pg-bus UI (default: host-pid-random) */
  consumerId?: string;
  /** default: console */
  logger?: Logger;
  /** per publish, default 10 s */
  timeoutMs?: number;
  /** a connection not signed in within this long is dropped and tried again (default 15 s) */
  connectTimeoutMs?: number;
};

export type PublishOptions = {
  /** what the event is about (a trip id): search field, and the order key for ordered subscriptions */
  key?: string;
  /** your own id for this event: the same one published again is stored once. Default: a fresh id per publish() call, so the SDK's own retries never store it twice. */
  dedupeKey?: string;
  /** deliver no earlier than this many seconds from now (at most 30 days) */
  delaySeconds?: number;
  /** or no earlier than this time */
  deliverAt?: Date;
  /**
   * the event is useless to EVERY subscriber this many seconds from now: not handed out after that, marked expired
   * (at most 30 days). For "useless to me after X", use the subscriber's maxAge instead.
   */
  expiresIn?: number;
  /** or after this time */
  expiresAt?: Date;
};

export type Published = { id: string; duplicate: boolean; deliveries: number; deliverAt: string };

export type Event<P = unknown> = {
  /** the event's id: the same for every subscription and every retry (use it to skip repeats) */
  id: string;
  topic: string;
  key: string | null;
  /** the publishing service */
  source: string;
  createdAt: Date;
  payload: P;
  /** 1 on the first try */
  attempt: number;
  /** this subscription's copy of the event */
  deliveryId: string;
  /** the deadline for this subscription's copy (the event's expiry or this subscription's maxAge, whichever is first) */
  expiresAt: Date;
};

export type SubscribeOptions = {
  /** topic patterns: `*` = one word, `#` = any number of words, e.g. ["orders.*", "billing.#"] */
  topics: string[];
  /** handlers running at once in this process (default 10) */
  concurrency?: number;
  /** tries before an event is dead (default 12; waits 10 s, 20 s, 40 s … 1 h between tries) */
  maxAttempts?: number;
  /** events being handled at once across ALL processes of this subscription (default 50) */
  maxInFlight?: number;
  /** lease length, renewed while the handler runs (default 60) */
  leaseSeconds?: number;
  /** one at a time per event key, in publish order (default false) */
  ordered?: boolean;
  /**
   * seconds: an event not handled this long after it was due is useless to THIS subscriber and is marked expired
   * (60 … 30 days). Default: the service's safety net, 7 days.
   */
  maxAge?: number;
};

export type Handler<P = unknown> = (event: Event<P>) => unknown | Promise<unknown>;

export type SubscriptionStats = {
  handled: number;
  failed: number;
  running: number;
  lastEventAt: Date | null;
  lastError: string | null;
};

export type Subscription = {
  readonly name: string;
  readonly stats: SubscriptionStats;
  /** stops receiving, waits (up to graceMs, default 30 s) for the handlers running now and reports them */
  stop(graceMs?: number): Promise<void>;
};

/** throw from a handler to be tried again after `seconds` (instead of the usual backoff) */
export class RetryLater extends Error {
  constructor(
    readonly seconds: number,
    message = `retry in ${seconds} s`,
  ) {
    super(message);
    this.name = "RetryLater";
  }
}

export class EventsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "EventsError";
  }
}

class ConnectionLost extends Error {
  constructor() {
    super("connection to the pg-bus server lost");
  }
}

export type Events = {
  /** stores the event; resolves once it is queued for every matching subscription. Retried on network errors. */
  publish<P>(topic: string, payload: P, options?: PublishOptions): Promise<Published>;
  /** declares the subscription (topics and rules from this code) and handles its events in the background */
  subscribe<P = any>(name: string, options: SubscribeOptions, handler: Handler<P>): Promise<Subscription>;
  /** stops every subscription (see Subscription.stop) and closes the connection */
  close(graceMs?: number): Promise<void>;
  /** true while the socket is open and signed in */
  readonly connected: boolean;
  readonly consumerId: string;
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** p, or `fallback` after ms; the timer is cleared as soon as p settles, so it never keeps the process alive */
function within<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<F>((r) => (timer = setTimeout(() => r(fallback), ms)));
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const consoleLogger: Logger = {
  info: (m, x) => console.log(`[pg-bus] ${m}`, x ?? ""),
  warn: (m, x) => console.warn(`[pg-bus] ${m}`, x ?? ""),
  error: (m, x) => console.error(`[pg-bus] ${m}`, x ?? ""),
};

type SubState = {
  name: string;
  declare: Record<string, unknown>;
  concurrency: number;
  leaseSeconds: number;
  handler: Handler<any>;
  running: Map<string, Promise<void>>;
  acks: string[];
  nacks: { id: string; error: string; retryInSeconds?: number }[];
  stats: SubscriptionStats;
  stopping: boolean;
  /** set while subscribe() waits for the first answer */
  first?: { resolve: () => void; reject: (e: Error) => void };
};

export function createEvents(options: EventsOptions): Events {
  const base = options.url.replace(/\/+$/, "");
  const wsUrl = base.replace(/^http/, "ws") + "/v1/connect";
  const log = options.logger ?? consoleLogger;
  const consumerId = options.consumerId ?? `${hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 15_000;

  const subs = new Map<string, SubState>();
  let ws: WebSocket | null = null;
  let ready = false;
  let closing = false;
  let backoff = 500;
  let lastHeard = Date.now();
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let seq = 0;
  const pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const readyWaiters = new Set<() => void>();

  // ------------------------------------------------------------ the socket

  function sendFrame(msg: unknown): boolean {
    if (!ws || !ready || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  function request<T>(msg: Record<string, unknown>, ms = timeoutMs): Promise<T> {
    const re = String(++seq);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(re);
        reject(new ConnectionLost());
      }, ms);
      pending.set(re, { resolve, reject, timer });
      if (!sendFrame({ ...msg, re })) {
        clearTimeout(timer);
        pending.delete(re);
        reject(new ConnectionLost());
      }
    });
  }

  function connect() {
    if (ws || closing) return;
    ready = false;
    const sock = new WebSocket(wsUrl);
    ws = sock;
    // a connection can hang half-open (a proxy or Docker accepts it while the service is down) without ever closing:
    // not signed in within connectTimeoutMs → give up on it and try again
    const handshake = setTimeout(() => {
      if (ws !== sock || ready) return;
      sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
      try {
        sock.close();
      } catch {
        /* already gone */
      }
      dropped(sock, 4000, `not signed in within ${connectTimeoutMs} ms`);
    }, connectTimeoutMs);
    sock.onopen = () => {
      lastHeard = Date.now();
      sock.send(JSON.stringify({ type: "hello", key: options.key, consumer: consumerId, host: hostname(), sdk: SDK_VERSION }));
    };
    sock.onmessage = (m) => {
      lastHeard = Date.now();
      let msg: any;
      try {
        msg = JSON.parse(typeof m.data === "string" ? m.data : new TextDecoder().decode(m.data as ArrayBuffer));
      } catch {
        return;
      }
      try {
        onFrame(msg);
      } catch (err) {
        log.error("could not handle a frame from the pg-bus server", { type: msg?.type, error: (err as Error).message });
      }
    };
    sock.onclose = (e) => {
      clearTimeout(handshake);
      dropped(sock, e.code, e.reason);
    };
    sock.onerror = () => {
      /* onclose follows */
    };
    watchdog ??= setInterval(() => {
      // the server sends a tick every 20 s: silence for 45 s = a dead connection
      if (ws && ready && Date.now() - lastHeard > 45_000) {
        log.warn("no word from the pg-bus server for 45 s, reconnecting");
        const dead = ws;
        dead.onopen = dead.onmessage = dead.onclose = dead.onerror = null;
        try {
          dead.close();
        } catch {
          /* already gone */
        }
        dropped(dead, 4000, "silent for 45 s");
      }
    }, 10_000);
  }

  /** the socket is gone (closed, or given up on): fail what waits on it and connect again after the backoff */
  function dropped(sock: WebSocket, code: number, reason: string) {
    if (ws !== sock) return;
    ws = null;
    const was = ready;
    ready = false;
    for (const [re, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new ConnectionLost());
      pending.delete(re);
    }
    if (closing) return;
    if (code === 4001) {
      // a bad or disabled key: the subscriptions still waiting for their first answer fail
      for (const s of [...subs.values()]) {
        if (!s.first) continue;
        s.first.reject(new EventsError(reason || "the pg-bus server refused this key", 401));
        subs.delete(s.name);
      }
    }
    // nothing to receive any more (publishing alone goes over HTTP): stay closed
    if (!subs.size) return;
    if (was) log.warn("connection to the pg-bus server lost, reconnecting", { code, reason });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, backoff);
    backoff = Math.min(30_000, backoff * 2);
  }

  function onFrame(msg: any) {
    switch (msg.type) {
      case "welcome": {
        ready = true;
        backoff = 500;
        log.info(`connected as ${msg.service} (${msg.consumer})`);
        for (const s of subs.values()) if (!s.stopping) sendSubscribe(s);
        for (const w of readyWaiters) w();
        readyWaiters.clear();
        return;
      }
      case "events": {
        const s = subs.get(msg.name);
        if (!s) return;
        for (const e of msg.events) run(s, e);
        return;
      }
      case "lost": {
        log.warn(`${msg.name}: ${msg.ids.length} event(s) were no longer leased to this process; they come again`, { ids: msg.ids });
        return;
      }
      case "tick":
        return;
    }
    if (msg.re && pending.has(msg.re)) {
      const p = pending.get(msg.re)!;
      pending.delete(msg.re);
      clearTimeout(p.timer);
      if (msg.type === "error") p.reject(new EventsError(msg.message, msg.status ?? 500));
      else p.resolve(msg);
      return;
    }
    if (msg.type === "error") log.error(`pg-bus server: ${msg.message}`, { status: msg.status });
  }

  /** (re)declares a subscription on the open socket and sends what is still waiting to be reported */
  function sendSubscribe(s: SubState) {
    request<{ subscription: { leaseSeconds: number } }>({ type: "subscribe", name: s.name, ...s.declare, concurrency: s.concurrency, running: s.running.size })
      .then((r) => {
        s.leaseSeconds = r.subscription.leaseSeconds;
        s.first?.resolve();
        s.first = undefined;
        flush(s);
      })
      .catch((err) => {
        if (err instanceof EventsError && err.status < 500 && s.first) {
          s.first.reject(err);
          s.first = undefined;
          subs.delete(s.name);
          return;
        }
        log.error(`${s.name}: subscribe failed`, { error: (err as Error).message });
      });
  }

  // ------------------------------------------------------------ handling

  function flush(s: SubState) {
    if (s.acks.length && sendFrame({ type: "ack", name: s.name, ids: s.acks })) s.acks = [];
    if (s.nacks.length && sendFrame({ type: "nack", name: s.name, items: s.nacks })) s.nacks = [];
    // not sent (no connection): kept and sent after the reconnect; leases that run out meanwhile come again
  }

  function run(s: SubState, e: any) {
    if (s.running.has(e.deliveryId)) return;
    const event: Event = {
      id: e.id,
      topic: e.topic,
      key: e.key,
      source: e.source,
      createdAt: new Date(e.createdAt),
      payload: e.payload,
      attempt: e.attempt,
      deliveryId: e.deliveryId,
      expiresAt: new Date(e.expiresAt),
    };
    const renew = setInterval(() => sendFrame({ type: "extend", name: s.name, ids: [event.deliveryId] }), Math.max(1000, (s.leaseSeconds * 1000) / 2));
    const p = (async () => {
      // the handler starts after this event is in `running`: a handler that throws at once must not report (and so
      // let the service send the retry) before then, or the retry would look like a repeat and be dropped
      await null;
      s.stats.lastEventAt = new Date();
      try {
        await s.handler(event);
        s.stats.handled++;
        s.acks.push(event.deliveryId);
      } catch (err) {
        s.stats.failed++;
        const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        s.stats.lastError = msg;
        s.nacks.push({ id: event.deliveryId, error: msg.slice(0, 2000), retryInSeconds: err instanceof RetryLater ? err.seconds : undefined });
        log.warn(`${s.name}: handler failed (try ${event.attempt}) for ${event.topic} ${event.id}`, { error: msg });
      } finally {
        clearInterval(renew);
        s.running.delete(event.deliveryId);
        s.stats.running = s.running.size;
        flush(s);
      }
    })();
    s.running.set(event.deliveryId, p);
    s.stats.running = s.running.size;
  }

  // ------------------------------------------------------------ the API

  async function publishHttp(body: Record<string, unknown>): Promise<Published> {
    const res = await fetch(`${base}/v1/events`, {
      method: "POST",
      headers: { Authorization: `Bearer ${options.key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as { data?: Published; message?: string };
    if (!res.ok) throw new EventsError(`publish: ${res.status} ${json.message ?? res.statusText}`, res.status);
    return json.data!;
  }

  async function publish<P>(topic: string, payload: P, o: PublishOptions = {}): Promise<Published> {
    const body = {
      topic,
      payload,
      key: o.key,
      // one id for every try of this call: a retry after a lost answer is stored once
      dedupeKey: o.dedupeKey ?? crypto.randomUUID(),
      delaySeconds: o.delaySeconds,
      deliverAt: o.deliverAt?.toISOString(),
      expiresIn: o.expiresIn,
      expiresAt: o.expiresAt?.toISOString(),
    };
    let last: unknown;
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(250 * 2 ** i);
      try {
        // over the socket when this process has one open, else one HTTP request
        if (ready) return (await request<{ data: Published }>({ type: "publish", ...body })).data;
        return await publishHttp(body);
      } catch (err) {
        last = err;
        if (err instanceof EventsError && err.status < 500) throw err;
      }
    }
    throw last;
  }

  async function subscribe<P>(name: string, so: SubscribeOptions, handler: Handler<P>): Promise<Subscription> {
    if (subs.has(name)) throw new Error(`already subscribed to ${name} in this process`);
    if (closing) throw new Error("closed");
    const s: SubState = {
      name,
      declare: { topics: so.topics, maxAttempts: so.maxAttempts, maxInFlight: so.maxInFlight, leaseSeconds: so.leaseSeconds, ordered: so.ordered, maxAge: so.maxAge },
      concurrency: Math.max(1, so.concurrency ?? 10),
      leaseSeconds: so.leaseSeconds ?? 60,
      handler: handler as Handler<any>,
      running: new Map(),
      acks: [],
      nacks: [],
      stats: { handled: 0, failed: 0, running: 0, lastEventAt: null, lastError: null },
      stopping: false,
    };
    subs.set(name, s);
    const firstAnswer = new Promise<void>((resolve, reject) => (s.first = { resolve, reject }));
    if (ready) sendSubscribe(s);
    else connect();
    // a wrong name, topics or key is a mistake in code: fail now. No connection yet: keep trying in the background.
    const ok = firstAnswer.then(() => "ok" as const);
    ok.catch(() => undefined); // a failure after the wait below is logged by sendSubscribe()
    const settled = await within(ok, timeoutMs, "waiting" as const);
    if (settled === "waiting") log.warn(`${name}: pg-bus server not reachable yet, will keep trying`);

    return {
      name,
      stats: s.stats,
      async stop(graceMs = 30_000) {
        if (s.stopping) return;
        s.stopping = true;
        sendFrame({ type: "unsubscribe", name });
        await within(Promise.allSettled([...s.running.values()]), graceMs, null);
        flush(s);
        subs.delete(name);
      },
    };
  }

  async function close(graceMs = 30_000) {
    const all = [...subs.values()];
    for (const s of all) {
      s.stopping = true;
      sendFrame({ type: "unsubscribe", name: s.name });
    }
    await within(Promise.allSettled(all.flatMap((s) => [...s.running.values()])), graceMs, null);
    for (const s of all) flush(s);
    subs.clear();
    closing = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (watchdog) clearInterval(watchdog);
    watchdog = null;
    // let the last frames leave before closing
    await sleep(50);
    ws?.close(1000, "closing");
    ws = null;
    ready = false;
  }

  return {
    publish,
    subscribe,
    close,
    consumerId,
    get connected() {
      return ready;
    },
  };
}

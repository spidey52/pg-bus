// End to end against the throwaway database: the real API on a local port, the SDK as services would use it, and the
// queue functions directly where a test needs exact control.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cleanup } from "../src/cleanup";
import { db, pool } from "../src/db/client";
import { clients } from "../src/db/schema";
import { hubStats } from "../src/hub";
import { ack, expireDue, extend, lease, nack, reapTimedOut } from "../src/queue";
import { startServer } from "../src/server";
import { declareSubscription } from "../src/subscriptions";
import { eq } from "drizzle-orm";
import { createEvents, RetryLater, type Event, type Events } from "../sdk/dist/index.js";

const quiet = { info() {}, warn() {}, error() {} };
const ADMIN = { Authorization: "Bearer test-admin-token", "Content-Type": "application/json" };
let server: ReturnType<typeof startServer>;
let base = "";
const opened: Events[] = [];

beforeAll(() => {
  server = startServer(0);
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  await Promise.all(opened.map((e) => e.close(2000)));
  server.stop(true);
});

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = ADMIN) {
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}

/** a service: its key (made through the admin API) and an SDK client */
async function service(name: string, publishTopics: string[] = []) {
  const r = await call("POST", "/v1/admin/clients", { name, publishTopics });
  expect(r.status).toBe(201);
  const events = createEvents({ url: base, key: r.json.data.key, logger: quiet, consumerId: `${name}-test` });
  opened.push(events);
  return { id: r.json.data.id as string, key: r.json.data.key as string, events, headers: { Authorization: `Bearer ${r.json.data.key}`, "Content-Type": "application/json" } };
}

async function until(cond: () => boolean | Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await Bun.sleep(20);
  }
  throw new Error("timed out waiting");
}

/** declares a subscription for a service directly (tests that drive the queue by hand) */
async function declare(clientId: string, name: string, body: Record<string, unknown>) {
  const [c] = await db.select().from(clients).where(eq(clients.id, clientId));
  return declareSubscription(c!, name, body);
}

const subId = async (name: string) => (await pool.query(`select id from subscriptions where name = $1`, [name])).rows[0].id as string;
const statusOf = async (name: string) =>
  (await pool.query(`select d.status, d.attempts from deliveries d join subscriptions s on s.id = d.subscription_id where s.name = $1 order by d.id`, [name])).rows;

describe("auth and ownership", () => {
  test("publishing and pulling need a service key; admin needs the admin token", async () => {
    expect((await call("POST", "/v1/events", { topic: "a.b" }, {})).status).toBe(401);
    expect((await call("POST", "/v1/events", { topic: "a.b" }, { Authorization: "Bearer pgb_nope" })).status).toBe(401);
    expect((await call("GET", "/v1/admin/stats", undefined, {})).status).toBe(401);
    expect((await call("GET", "/v1/admin/stats")).status).toBe(200);
  });

  test("a service may publish only its allowed topics; a disabled one nothing", async () => {
    const s = await service("limited", ["hrms.#"]);
    expect((await s.events.publish("hrms.punched_in", {})).deliveries).toBe(0);
    await expect(s.events.publish("orders.trip.out", {})).rejects.toThrow(/may not publish/);
    await call("PATCH", `/v1/admin/clients/${s.id}`, { active: false });
    await expect(s.events.publish("hrms.punched_in", {})).rejects.toThrow(/disabled/);
  });

  test("a subscription belongs to the service that declared it", async () => {
    const a = await service("owner-a");
    const b = await service("owner-b");
    await a.events.subscribe("owned.sub", { topics: ["owned.#"] }, () => {});
    await expect(b.events.subscribe("owned.sub", { topics: ["owned.#"] }, () => {})).rejects.toThrow(/another service/);
  });

  test("a wrong key fails at subscribe()", async () => {
    const bad = createEvents({ url: base, key: "pgb_wrong", logger: quiet });
    opened.push(bad);
    await expect(bad.subscribe("x.sub", { topics: ["x"] }, () => {})).rejects.toThrow(/Unknown service key/);
  });

  test("bad declarations fail at subscribe()", async () => {
    const s = await service("bad-decl");
    await expect(s.events.subscribe("Bad Name", { topics: ["a"] }, () => {})).rejects.toThrow();
    await expect(s.events.subscribe("good-name", { topics: ["a.b*"] }, () => {})).rejects.toThrow(/topics/);
    await expect(s.events.subscribe("good-name", { topics: [] }, () => {})).rejects.toThrow(/topics/);
  });
});

describe("publish and receive with the SDK", () => {
  test("fan-out to every matching subscription; the handler gets the event; it is acked", async () => {
    const pub = await service("orders-svc");
    const hrms = await service("hrms-svc");
    const logi = await service("logistics-svc");
    const gotA: Event[] = [];
    const gotB: Event[] = [];
    await hrms.events.subscribe("hrms.attendance", { topics: ["fan.trip.*"] }, (e) => void gotA.push(e));
    await logi.events.subscribe("logistics.all", { topics: ["fan.#"] }, (e) => void gotB.push(e));
    const out = await pub.events.publish("fan.trip.dispatched", { driverId: 7 }, { key: "TRIP-1" });
    expect(out.deliveries).toBe(2);
    await until(() => gotA.length === 1 && gotB.length === 1);
    expect(gotA[0]).toMatchObject({ id: out.id, topic: "fan.trip.dispatched", key: "TRIP-1", source: "orders-svc", payload: { driverId: 7 }, attempt: 1 });
    await until(async () => (await statusOf("hrms.attendance"))[0]?.status === "delivered" && (await statusOf("logistics.all"))[0]?.status === "delivered");
    const ev = await call("GET", `/v1/admin/events/${out.id}`);
    expect(ev.json.data.deliveries.every((d: any) => d.tries[0].outcome === "ack")).toBe(true);
  });

  test("a waiting poll gets a new event at once (well under the poll interval)", async () => {
    const s = await service("latency-svc");
    const got = new Map<string, number>();
    await s.events.subscribe("latency.sub", { topics: ["latency.#"] }, (e) => void got.set(e.id, performance.now()));
    await Bun.sleep(300); // the SDK's poll is now waiting on the server
    const total: number[] = [];
    const afterCommit: number[] = [];
    const rtt: number[] = [];
    for (let i = 0; i < 5; i++) {
      const q0 = performance.now();
      await pool.query("select 1");
      rtt.push(performance.now() - q0);
      const t = performance.now();
      const r = await s.events.publish("latency.ping", { i });
      const committed = performance.now();
      await until(() => got.has(r.id));
      total.push(got.get(r.id)! - t);
      // from publish's answer to the handler: the wake is instant, then one lease round trip and the poll's answer
      afterCommit.push(got.get(r.id)! - committed);
    }
    const f = (xs: number[]) => xs.map((x) => x.toFixed(0)).join(", ");
    console.log(`[latency] database round trip: ${f(rtt)} ms`);
    console.log(`[latency] publish call → handler: ${f(total)} ms`);
    console.log(`[latency] publish answered → handler: ${f(afterCommit)} ms`);
    // never the 1 s background check: about one database round trip after the publish answers
    expect(Math.max(...afterCommit)).toBeLessThan(Math.max(...rtt) * 3 + 100);
  });

  test("the same dedupe key is stored once", async () => {
    const s = await service("dedupe-svc");
    const one = await s.events.publish("dedupe.thing", { n: 1 }, { dedupeKey: "thing-42" });
    const two = await s.events.publish("dedupe.thing", { n: 1 }, { dedupeKey: "thing-42" });
    expect(two).toMatchObject({ id: one.id, duplicate: true });
  });

  test("bad input is refused", async () => {
    const s = await service("bad-input");
    await expect(s.events.publish("Bad Topic", {})).rejects.toThrow(/topic/);
    await expect(s.events.publish("a.b", {}, { delaySeconds: -1 })).rejects.toThrow(/delaySeconds/);
    await expect(s.events.publish("a.b", "x".repeat(300_000))).rejects.toThrow(/bytes/);
  });

  test("a delayed event arrives after its time, not before", async () => {
    const s = await service("delay-svc");
    const got: number[] = [];
    await s.events.subscribe("delay.sub", { topics: ["delay.#"] }, () => void got.push(Date.now()));
    const t = Date.now();
    await s.events.publish("delay.check", {}, { delaySeconds: 1 });
    await Bun.sleep(500);
    expect(got.length).toBe(0);
    await until(() => got.length === 1, 5000);
    expect(got[0]! - t).toBeGreaterThanOrEqual(950);
  });

  test("concurrency: at most N handlers at once in one process", async () => {
    const s = await service("conc-svc");
    let open = 0;
    let most = 0;
    let done = 0;
    await s.events.subscribe("conc.sub", { topics: ["conc.#"], concurrency: 3 }, async () => {
      most = Math.max(most, ++open);
      await Bun.sleep(60);
      open--;
      done++;
    });
    await Promise.all(Array.from({ length: 12 }, (_, i) => s.events.publish("conc.x", { i })));
    await until(() => done === 12);
    expect(most).toBeLessThanOrEqual(3);
    expect(most).toBeGreaterThan(1);
  });

  test("two processes of one subscription share the events, each event handled once", async () => {
    const s = await service("shared-svc");
    const p2 = createEvents({ url: base, key: s.key, logger: quiet, consumerId: "shared-svc-2" });
    opened.push(p2);
    const seen: string[] = [];
    const by: Record<string, number> = {};
    const h = (who: string) => async (e: Event) => {
      seen.push(e.id);
      by[who] = (by[who] ?? 0) + 1;
      await Bun.sleep(30);
    };
    await s.events.subscribe("shared.sub", { topics: ["shared.#"], concurrency: 2 }, h("one"));
    await p2.subscribe("shared.sub", { topics: ["shared.#"], concurrency: 2 }, h("two"));
    for (let i = 0; i < 20; i++) await s.events.publish("shared.x", { i });
    await until(() => seen.length === 20);
    expect(new Set(seen).size).toBe(20);
    expect(by.one! + by.two!).toBe(20);
    const consumers = (await call("GET", `/v1/admin/subscriptions/${await subId("shared.sub")}`)).json.data.consumers;
    expect(consumers.length).toBe(2);
  });
});

describe("failures", () => {
  test("a throwing handler is tried again, then dead; send-dead-again brings it back", async () => {
    const s = await service("flaky-svc");
    let fail = true;
    const tries: number[] = [];
    await s.events.subscribe("flaky.sub", { topics: ["flaky.#"], maxAttempts: 3 }, (e) => {
      tries.push(e.attempt);
      if (fail) throw new RetryLater(0, "not yet");
    });
    await s.events.publish("flaky.x", {});
    await until(() => tries.length === 3);
    await until(async () => (await statusOf("flaky.sub"))[0]?.status === "dead");
    expect(tries).toEqual([1, 2, 3]);
    fail = false;
    const r = await call("POST", `/v1/admin/subscriptions/${await subId("flaky.sub")}/retry-dead`);
    expect(r.json.data.queued).toBe(1);
    await until(async () => (await statusOf("flaky.sub"))[0]?.status === "delivered");
    expect(tries).toEqual([1, 2, 3, 1]);
  });

  test("a normal error waits the backoff before the next try", async () => {
    const s = await service("backoff-svc");
    let n = 0;
    await s.events.subscribe("backoff.sub", { topics: ["backoff.#"] }, () => {
      n++;
      throw new Error("boom");
    });
    await s.events.publish("backoff.x", {});
    await until(() => n === 1);
    await Bun.sleep(1500);
    expect(n).toBe(1);
    const d = (await pool.query(`select d.status, d.last_error, d.next_attempt_at > now() + interval '5 seconds' as later from deliveries d join subscriptions s on s.id = d.subscription_id where s.name = 'backoff.sub'`)).rows[0];
    expect(d).toMatchObject({ status: "pending", later: true });
    expect(d.last_error).toContain("boom");
  });

  test("a lease that runs out (the process died) is a failed try, and the event comes again", async () => {
    const s = await service("crash-svc");
    await declare(s.id, "crash.sub", { topics: ["crash.#"], leaseSeconds: 5, maxAttempts: 2 });
    const id = await subId("crash.sub");
    await s.events.publish("crash.x", {});
    const [first] = await lease(id, "dead-process", 5);
    expect(first!.attempt).toBe(1);
    // the process dies: no ack. Its lease runs out.
    await pool.query(`update deliveries set claimed_until = now() - interval '1 second' where id = $1`, [first!.deliveryId]);
    expect(await reapTimedOut()).toBe(1);
    await pool.query(`update deliveries set next_attempt_at = now() where id = $1`, [first!.deliveryId]);
    const [second] = await lease(id, "new-process", 5);
    expect(second).toMatchObject({ deliveryId: first!.deliveryId, attempt: 2 });
    // the dead process's late ack changes nothing
    expect(await ack(id, "dead-process", [first!.deliveryId])).toEqual([]);
    // the second lease also runs out: that was the last try
    await pool.query(`update deliveries set claimed_until = now() - interval '1 second' where id = $1`, [first!.deliveryId]);
    await reapTimedOut();
    expect((await statusOf("crash.sub"))[0]).toEqual({ status: "dead", attempts: 2 });
    const outcomes = (await pool.query(`select outcome, consumer from attempts where delivery_id = $1 order by at`, [first!.deliveryId])).rows;
    expect(outcomes).toEqual([
      { outcome: "timeout", consumer: "dead-process" },
      { outcome: "timeout", consumer: "new-process" },
    ]);
  });

  test("extend keeps a long handler's lease; the SDK renews by itself", async () => {
    const s = await service("slow-svc");
    let done = 0;
    await s.events.subscribe("slow.sub", { topics: ["slow.#"], leaseSeconds: 5 }, async () => {
      await Bun.sleep(6000);
      done++;
    });
    await s.events.publish("slow.x", {});
    await until(() => done === 1, 10_000);
    await until(async () => (await statusOf("slow.sub"))[0]?.status === "delivered");
    const outcomes = (await pool.query(`select a.outcome from attempts a join deliveries d on d.id = a.delivery_id join subscriptions s on s.id = d.subscription_id where s.name = 'slow.sub'`)).rows;
    expect(outcomes).toEqual([{ outcome: "ack" }]);
    // and extend only touches a lease the caller holds
    const id = await subId("slow.sub");
    expect(await extend(id, "someone-else", [crypto.randomUUID()])).toEqual([]);
  }, 15_000);

  test("a paused subscription queues; resuming wakes the waiting consumer", async () => {
    const s = await service("pause-svc");
    const got: number[] = [];
    await s.events.subscribe("pause.sub", { topics: ["pause.#"] }, (e) => void got.push((e.payload as any).i));
    const id = await subId("pause.sub");
    await call("PATCH", `/v1/admin/subscriptions/${id}`, { active: false });
    for (let i = 0; i < 3; i++) await s.events.publish("pause.x", { i });
    await Bun.sleep(400);
    expect(got.length).toBe(0);
    await call("PATCH", `/v1/admin/subscriptions/${id}`, { active: true });
    await until(() => got.length === 3);
  });
});

describe("limits and order", () => {
  test("maxInFlight holds across processes", async () => {
    const s = await service("narrow-svc");
    const p2 = createEvents({ url: base, key: s.key, logger: quiet, consumerId: "narrow-2" });
    opened.push(p2);
    let open = 0;
    let most = 0;
    let done = 0;
    const h = async () => {
      most = Math.max(most, ++open);
      await Bun.sleep(80);
      open--;
      done++;
    };
    await s.events.subscribe("narrow.sub", { topics: ["narrow.#"], maxInFlight: 2, concurrency: 5 }, h);
    await p2.subscribe("narrow.sub", { topics: ["narrow.#"], maxInFlight: 2, concurrency: 5 }, h);
    for (let i = 0; i < 10; i++) await s.events.publish("narrow.x", { i });
    await until(() => done === 10);
    expect(most).toBeLessThanOrEqual(2);
  });

  test("ordered: one at a time per key, in publish order; a failure holds back only its key", async () => {
    const s = await service("ord-svc");
    await declare(s.id, "ord.sub", { topics: ["ord.#"], ordered: true });
    const id = await subId("ord.sub");
    for (let i = 1; i <= 3; i++) {
      await s.events.publish("ord.x", { n: i }, { key: "A" });
      await s.events.publish("ord.x", { n: i }, { key: "B" });
    }
    const first = await lease(id, "c1", 10);
    expect(first.map((r) => [r.key, (r.payload as any).n]).sort()).toEqual([["A", 1], ["B", 1]]);
    const headA = first.find((r) => r.key === "A")!;
    const headB = first.find((r) => r.key === "B")!;
    expect(await nack(id, "c1", [{ id: headA.deliveryId, error: "x", retryInSeconds: 3600 }])).toEqual([{ id: headA.deliveryId, status: "pending" }]);
    await ack(id, "c1", [headB.deliveryId]);
    const second = await lease(id, "c1", 10);
    expect(second.map((r) => [r.key, (r.payload as any).n])).toEqual([["B", 2]]);
    await ack(id, "c1", [second[0]!.deliveryId]);
    // A's retry comes due: A1, then A2, A3 in order
    await pool.query(`update deliveries set next_attempt_at = now() where id = $1`, [headA.deliveryId]);
    const order: string[] = [];
    for (let i = 0; i < 6; i++) {
      const got = await lease(id, "c1", 10);
      if (!got.length) break;
      order.push(...got.map((r) => `${r.key}${(r.payload as any).n}`));
      await ack(id, "c1", got.map((r) => r.deliveryId));
    }
    expect(order.filter((x) => x.startsWith("A"))).toEqual(["A1", "A2", "A3"]);
    expect(order.filter((x) => x.startsWith("B"))).toEqual(["B3"]);
  });
});

describe("admin", () => {
  test("replay sends stored events again to a subscription made later", async () => {
    const s = await service("replay-svc");
    const since = new Date(Date.now() - 1000).toISOString();
    for (let i = 0; i < 3; i++) await s.events.publish("replay.x", { i });
    await s.events.publish("replay-other.x", {});
    const got: number[] = [];
    await s.events.subscribe("late.sub", { topics: ["replay.#"] }, (e) => void got.push((e.payload as any).i));
    await Bun.sleep(300);
    expect(got.length).toBe(0);
    const id = await subId("late.sub");
    // a dry run counts and changes nothing
    const dry = await call("POST", `/v1/admin/subscriptions/${id}/replay`, { since, dryRun: true });
    expect(dry.json.data).toMatchObject({ events: 3, fresh: 3, delivered: 0, failed: 0, handling: 0 });
    await Bun.sleep(200);
    expect(got.length).toBe(0);
    const r = await call("POST", `/v1/admin/subscriptions/${id}/replay`, { since });
    expect(r.json.data.queued).toBe(3);
    await until(() => got.length === 3);
    expect(got.sort()).toEqual([0, 1, 2]);
    // replaying again: the same three are now delivered, so they would run through the handler a second time
    await until(async () => (await call("POST", `/v1/admin/subscriptions/${id}/replay`, { since, dryRun: true })).json.data.delivered === 3);
    expect((await call("POST", `/v1/admin/subscriptions/${id}/replay`, { since, until: new Date(Date.now() - 60_000).toISOString() })).status).toBe(400);
  });

  test("stats, lists, the UI", async () => {
    const stats = await call("GET", "/v1/admin/stats");
    const row = stats.json.data.subscriptions.find((x: any) => x.name === "hrms.attendance");
    expect(row).toMatchObject({ service: "hrms-svc", consumers_online: 1 });
    expect((await call("GET", "/v1/admin/stats/hourly")).json.data.length).toBe(24);
    const evs = await call("GET", "/v1/admin/events?topic=fan.%23&limit=5");
    expect(evs.json.data.length).toBeGreaterThan(0);
    expect(evs.json.data.every((e: any) => e.topic.startsWith("fan."))).toBe(true);
    expect((await call("GET", "/v1/admin/deliveries?status=dead")).json.data.every((d: any) => d.status === "dead")).toBe(true);
    expect((await call("PATCH", `/v1/admin/subscriptions/${row.id}`, { topics: ["x"] })).status).toBe(400);
    const ui = await fetch(base + "/ui/");
    expect(await ui.text()).toContain("pg-bus");
    const info = await call("GET", "/v1/admin/info");
    expect(info.json.data).toMatchObject({ timezone: "UTC", version: expect.any(String) });
    expect((await fetch(base + "/ui/..%2Fapi.ts")).status).toBe(404);
  });

  test("retention removes old finished events only", async () => {
    const s = await service("old-svc");
    await declare(s.id, "old.waiting", { topics: ["old.waiting"] });
    const done = await s.events.publish("old.done", {});
    const waiting = await s.events.publish("old.waiting", {});
    await pool.query(`update events set created_at = now() - interval '40 days' where id = any($1::uuid[])`, [[done.id, waiting.id]]);
    expect((await cleanup(30)).events).toBeGreaterThanOrEqual(1);
    const left = (await pool.query(`select id from events where id = any($1::uuid[])`, [[done.id, waiting.id]])).rows.map((x) => x.id);
    expect(left).toEqual([waiting.id]);
  });
});

describe("one socket per process", () => {
  test("several subscriptions share one socket; publishing goes over it too", async () => {
    const s = await service("multi-svc");
    const before = hubStats().sockets;
    const got: string[] = [];
    await s.events.subscribe("multi.one", { topics: ["multi.a"] }, (e) => void got.push(e.topic));
    await s.events.subscribe("multi.two", { topics: ["multi.b"] }, (e) => void got.push(e.topic));
    await s.events.subscribe("multi.three", { topics: ["multi.#"] }, (e) => void got.push("3:" + e.topic));
    expect(hubStats().sockets).toBe(before + 1);
    // with the socket open, publish does not make HTTP requests
    const realFetch = globalThis.fetch;
    let httpCalls = 0;
    globalThis.fetch = ((...a: Parameters<typeof fetch>) => {
      httpCalls++;
      return realFetch(...a);
    }) as typeof fetch;
    try {
      await s.events.publish("multi.a", {});
      await s.events.publish("multi.b", {});
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(httpCalls).toBe(0);
    await until(() => got.length === 4);
    expect(got.sort()).toEqual(["3:multi.a", "3:multi.b", "multi.a", "multi.b"]);
    const consumers = (await pool.query(`select distinct k.consumer_id from consumers k join subscriptions s on s.id = k.subscription_id where s.name like 'multi.%'`)).rows;
    expect(consumers).toEqual([{ consumer_id: "multi-svc-test" }]);
  });

  test("a process that only publishes opens no socket", async () => {
    const s = await service("pub-only-svc");
    const before = hubStats().sockets;
    await s.events.publish("pubonly.x", {});
    expect(hubStats().sockets).toBe(before);
    expect(s.events.connected).toBe(false);
  });

  test("the server goes away and comes back: the SDK reconnects, subscribes again, nothing is lost", async () => {
    const s = await service("reconnect-svc");
    const got: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await s.events.subscribe("reconnect.sub", { topics: ["reconnect.#"] }, async (e) => {
      if ((e.payload as any).i === 0) await gate; // still running while the server restarts
      got.push((e.payload as any).i);
    });
    await s.events.publish("reconnect.x", { i: 0 });
    await until(async () => (await pool.query(`select count(*)::int as n from deliveries d join subscriptions s on s.id = d.subscription_id where s.name = 'reconnect.sub' and d.claimed_by is not null`)).rows[0].n === 1);
    const port = server.port!;
    server.stop(true);
    await Bun.sleep(200);
    server = startServer(port);
    // published while the SDK is reconnecting (over HTTP to the new server)
    const pub = createEvents({ url: base, key: s.key, logger: quiet });
    await pub.publish("reconnect.x", { i: 1 });
    await until(() => s.events.connected, 10_000);
    release(); // the handler that ran through the restart finishes; its ack goes over the new socket
    await until(() => got.length === 2, 10_000);
    expect(got.sort()).toEqual([0, 1]);
    await until(async () => (await statusOf("reconnect.sub")).every((d: any) => d.status === "delivered"), 10_000);
    expect((await statusOf("reconnect.sub")).map((d: any) => d.attempts)).toEqual([1, 1]);
  }, 30_000);

  test("a connection that hangs half-open (accepted, never answered) is given up and tried again", async () => {
    const s = await service("hang-svc");
    // like Docker's port forward while the service is down: the first connection is accepted and then held silent
    // (never answered, never closed); later ones are passed through to the real service
    let first = true;
    type Pipe = { up?: Awaited<ReturnType<typeof Bun.connect>>; early: Uint8Array[]; hold?: boolean };
    const proxy = Bun.listen<Pipe>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        async open(client) {
          client.data = { early: [] };
          if (first) {
            first = false;
            client.data.hold = true;
            return;
          }
          client.data.up = await Bun.connect({
            hostname: "127.0.0.1",
            port: server.port!,
            socket: { data: (_u, d) => void client.write(d), close: () => void client.end() },
          });
          for (const d of client.data.early) client.data.up.write(d);
        },
        data(client, d) {
          if (client.data.hold) return;
          if (client.data.up) client.data.up.write(d);
          else client.data.early.push(new Uint8Array(d));
        },
        close(client) {
          client.data.up?.end();
        },
      },
    });
    const events = createEvents({ url: `http://127.0.0.1:${proxy.port}`, key: s.key, logger: quiet, timeoutMs: 500, connectTimeoutMs: 800 });
    opened.push(events);
    const got: string[] = [];
    try {
      await events.subscribe("hang.sub", { topics: ["hang.#"] }, (e) => void got.push(e.topic));
      await until(() => events.connected, 10_000);
      await until(async () => (await pool.query(`select 1 from consumers k join subscriptions s on s.id = k.subscription_id where s.name = 'hang.sub'`)).rowCount === 1);
      await s.events.publish("hang.x", {});
      await until(() => got.length === 1);
    } finally {
      await events.close(100);
      proxy.stop(true);
    }
  }, 20_000);
});

describe("deadlines", () => {
  /** seconds between a delivery's deadline and its event's creation, per subscription */
  const deadlines = async (topic: string) =>
    (
      await pool.query(
        `select s.name, round(extract(epoch from d.expires_at - e.created_at))::int as secs
           from deliveries d join events e on e.id = d.event_id join subscriptions s on s.id = d.subscription_id
          where e.topic = $1 order by s.name`,
        [topic],
      )
    ).rows;
  const pastDeadline = (sub: string) =>
    pool.query(`update deliveries d set expires_at = now() - interval '1 second' from subscriptions s where s.id = d.subscription_id and s.name = $1`, [sub]);

  test("the deadline is the earliest of the event's expiry and each subscriber's max age (default 7 days)", async () => {
    const s = await service("dl-svc");
    await declare(s.id, "dl.default", { topics: ["dl.#"] });
    await declare(s.id, "dl.short", { topics: ["dl.#"], maxAge: 600 });
    await s.events.publish("dl.plain", {});
    expect(await deadlines("dl.plain")).toEqual([
      { name: "dl.default", secs: 7 * 86_400 },
      { name: "dl.short", secs: 600 },
    ]);
    await s.events.publish("dl.urgent", {}, { expiresIn: 300 });
    expect(await deadlines("dl.urgent")).toEqual([
      { name: "dl.default", secs: 300 },
      { name: "dl.short", secs: 300 },
    ]);
    // a delayed event: the max age counts from when it is due
    await s.events.publish("dl.later", {}, { delaySeconds: 3600 });
    expect(await deadlines("dl.later")).toEqual([
      { name: "dl.default", secs: 3600 + 7 * 86_400 },
      { name: "dl.short", secs: 3600 + 600 },
    ]);
    await expect(s.events.publish("dl.bad", {}, { delaySeconds: 600, expiresIn: 300 })).rejects.toThrow(/expire before it is due/);
    await expect(s.events.publish("dl.bad", {}, { expiresIn: 0 })).rejects.toThrow(/expiresIn/);
    await expect(s.events.subscribe("dl.tiny", { topics: ["dl.#"], maxAge: 5 }, () => {})).rejects.toThrow(/maxAge/);
  });

  test("an event past its deadline is never handed out; the sweep marks it expired", async () => {
    const s = await service("exp-svc");
    await declare(s.id, "exp.sub", { topics: ["exp.#"] });
    await s.events.publish("exp.short", {}, { expiresIn: 1 });
    await s.events.publish("exp.long", {});
    await Bun.sleep(1100);
    const got: string[] = [];
    await s.events.subscribe("exp.sub", { topics: ["exp.#"] }, (e) => void got.push(e.topic));
    await until(() => got.length === 1);
    await Bun.sleep(300);
    expect(got).toEqual(["exp.long"]);
    expect(await expireDue()).toBeGreaterThanOrEqual(1);
    expect((await statusOf("exp.sub")).map((d: any) => d.status)).toEqual(["expired", "delivered"]);
    const st = (await call("GET", "/v1/admin/stats")).json.data.subscriptions.find((x: any) => x.name === "exp.sub");
    expect(st).toMatchObject({ expired: 1, pending: 0 });
  });

  test("a handler already running when the deadline passes may finish; a failure after it is expired, not retried", async () => {
    const s = await service("runlate-svc");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: any[] = [];
    await s.events.subscribe("runlate.sub", { topics: ["runlate.#"] }, async (e) => {
      seen.push(e);
      await gate;
      if ((e.payload as any).fail) throw new Error("too late anyway");
    });
    await s.events.publish("runlate.ok", {});
    await s.events.publish("runlate.fail", { fail: true });
    await until(() => seen.length === 2);
    expect(seen[0].expiresAt).toBeInstanceOf(Date);
    expect(seen[0].expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    await pastDeadline("runlate.sub");
    release();
    await until(async () => (await statusOf("runlate.sub")).every((d: any) => d.status !== "pending"));
    expect((await statusOf("runlate.sub")).map((d: any) => d.status)).toEqual(["delivered", "expired"]);
  });

  test("a lease that runs out after the deadline is expired too", async () => {
    const s = await service("lost-svc");
    await declare(s.id, "lost.sub", { topics: ["lost.#"], leaseSeconds: 5 });
    await s.events.publish("lost.x", {});
    const sid = await subId("lost.sub");
    expect(await lease(sid, "gone-process", 1)).toHaveLength(1);
    await pool.query(`update deliveries set claimed_until = now() - interval '1 second', expires_at = now() - interval '1 second' where subscription_id = $1`, [sid]);
    await reapTimedOut();
    expect(await statusOf("lost.sub")).toEqual([{ status: "expired", attempts: 1 }]);
  });

  test("a new max age in code applies to what is still waiting", async () => {
    const s = await service("age-svc");
    await declare(s.id, "age.sub", { topics: ["age.#"], maxAge: 3600 });
    await s.events.publish("age.x", {});
    expect(await deadlines("age.x")).toEqual([{ name: "age.sub", secs: 3600 }]);
    await declare(s.id, "age.sub", { topics: ["age.#"], maxAge: 120 });
    expect(await deadlines("age.x")).toEqual([{ name: "age.sub", secs: 120 }]);
  });

  test("expired events can be sent again from the UI, with a fresh deadline", async () => {
    const s = await service("again-svc");
    await declare(s.id, "again.sub", { topics: ["again.#"], maxAge: 900 });
    await s.events.publish("again.x", {}, { expiresIn: 60 });
    await pastDeadline("again.sub");
    await expireDue();
    const r = await call("POST", `/v1/admin/subscriptions/${await subId("again.sub")}/retry-expired`);
    expect(r.json.data.queued).toBe(1);
    // fresh deadline = now + the subscription's max age (the event's own 60 s are not applied again)
    const left = (await pool.query(`select extract(epoch from d.expires_at - now())::int as s from deliveries d join subscriptions s on s.id = d.subscription_id where s.name = 'again.sub'`)).rows[0].s;
    expect(left).toBeGreaterThan(890);
    const got: string[] = [];
    await s.events.subscribe("again.sub", { topics: ["again.#"], maxAge: 900 }, (e) => void got.push(e.topic));
    await until(() => got.length === 1);
    await until(async () => (await statusOf("again.sub"))[0].status === "delivered");
  });

  test("an abandoned subscription stops piling up: the safety net expires what waits too long", async () => {
    const s = await service("gone-svc");
    await declare(s.id, "gone.sub", { topics: ["gone.#"] });
    for (let i = 0; i < 3; i++) await s.events.publish("gone.x", { i });
    // eight days later, nobody ever ran it
    await pool.query(`update deliveries d set expires_at = d.created_at - interval '1 day', created_at = d.created_at - interval '8 days' from subscriptions s where s.id = d.subscription_id and s.name = 'gone.sub'`);
    await expireDue();
    expect((await statusOf("gone.sub")).map((d: any) => d.status)).toEqual(["expired", "expired", "expired"]);
    // and expired events are cleaned up like finished ones after the retention
    await pool.query(`update events set created_at = now() - interval '40 days' where topic = 'gone.x'`);
    await cleanup(30);
    expect(await statusOf("gone.sub")).toEqual([]);
  });
});

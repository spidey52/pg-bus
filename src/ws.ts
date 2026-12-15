/**
 * The socket protocol: GET /v1/connect upgrades to a WebSocket; one per SDK process. JSON text frames.
 *
 * SDK → server                                                   server → SDK
 *   hello      { key, consumer, host?, sdk? }    (first, ≤ 10 s)    welcome    { service, consumer }
 *   subscribe  { re, name, topics, concurrency, running?,           subscribed { re, name, subscription }
 *                maxAttempts?, maxInFlight?, leaseSeconds?, ordered? }
 *   unsubscribe{ name }                          (stop sending)     events     { name, events: [...] }
 *   ack        { name, ids }                                         lost       { name, ids }   (no longer held)
 *   nack       { name, items: [{ id, error?, retryInSeconds? }] }
 *   extend     { name, ids }                     (still working)
 *   publish    { re, topic, payload?, key?, dedupeKey?,             published  { re, data }
 *                delaySeconds?, deliverAt? }
 *                                                                   error      { re?, status, message }
 *                                                                   tick       {}   (every 20 s)
 * A bad key closes the socket with code 4001 after its error frame.
 */
import { clientByKey } from "./auth";
import { addConn, addSlot, giveCredit, removeConn, removeSlot, send, type Conn, type Slot } from "./hub";
import { parseInput, publish, PublishError } from "./publish";
import { ack, extend, nack, type NackItem } from "./queue";
import { declareSubscription, DeclareError, ownSubscription } from "./subscriptions";
import { matchesAny } from "./topics";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class Bad extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const ids = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 500 || !v.every((x) => typeof x === "string" && UUID.test(x))) throw new Bad("ids: a list of at most 500 delivery ids");
  return v as string[];
};

export function onOpen(ws: Conn) {
  addConn(ws);
  ws.data.helloTimer = setTimeout(() => {
    if (!ws.data.client) {
      send(ws, { type: "error", status: 401, message: "hello not sent within 10 s" });
      ws.close(4001, "no hello");
    }
  }, 10_000);
}

export function onClose(ws: Conn) {
  clearTimeout(ws.data.helloTimer);
  removeConn(ws);
}

/** the subscription id for ack / nack / extend: this socket's slot, or (after an unsubscribe) the service's own */
async function subscriptionIdOf(ws: Conn, name: unknown): Promise<{ id: string; slot?: Slot }> {
  if (typeof name !== "string") throw new Bad("name is required");
  const slot = ws.data.slots.get(name);
  if (slot) return { id: slot.subscriptionId, slot };
  return { id: (await ownSubscription(ws.data.client!, name)).id };
}

export async function onMessage(ws: Conn, raw: string | Buffer) {
  let msg: Record<string, any>;
  try {
    msg = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
    if (!msg || typeof msg !== "object") throw new Error();
  } catch {
    return send(ws, { type: "error", status: 400, message: "frames are JSON objects" });
  }
  const re = msg.re;
  try {
    if (msg.type === "hello") {
      const r = await clientByKey(typeof msg.key === "string" ? msg.key : "");
      if (!("client" in r)) {
        send(ws, { type: "error", re, status: r.status, message: r.message });
        return ws.close(4001, r.message.slice(0, 100));
      }
      if (typeof msg.consumer !== "string" || !msg.consumer.trim() || msg.consumer.length > 200) throw new Bad("consumer: the SDK process's id");
      clearTimeout(ws.data.helloTimer);
      Object.assign(ws.data, {
        client: r.client,
        consumer: msg.consumer.trim(),
        host: typeof msg.host === "string" ? msg.host.slice(0, 200) : null,
        sdk: typeof msg.sdk === "string" ? msg.sdk.slice(0, 40) : null,
      });
      return send(ws, { type: "welcome", re, service: r.client.name, consumer: ws.data.consumer });
    }
    if (!ws.data.client) throw new Bad("send hello first", 401);
    const client = ws.data.client;

    switch (msg.type) {
      case "subscribe": {
        const sub = await declareSubscription(client, msg.name, msg);
        const max = Math.max(1, Math.min(1000, Math.trunc(Number(msg.concurrency) || 10)));
        const running = Math.max(0, Math.trunc(Number(msg.running) || 0));
        send(ws, { type: "subscribed", re, name: sub.name, subscription: sub });
        addSlot({ conn: ws, subscriptionId: sub.id, name: sub.name, max, credit: Math.max(0, max - running), busy: false, again: false });
        return;
      }
      case "unsubscribe": {
        const slot = typeof msg.name === "string" ? ws.data.slots.get(msg.name) : undefined;
        if (slot) removeSlot(slot);
        return;
      }
      case "ack": {
        const { id, slot } = await subscriptionIdOf(ws, msg.name);
        const list = ids(msg.ids);
        const done = await ack(id, ws.data.consumer!, list);
        const lost = list.filter((x) => !done.includes(x));
        if (lost.length) send(ws, { type: "lost", name: msg.name, ids: lost });
        if (slot) giveCredit(slot, list.length);
        return;
      }
      case "nack": {
        const { id, slot } = await subscriptionIdOf(ws, msg.name);
        if (!Array.isArray(msg.items) || msg.items.length > 500) throw new Bad("items: a list of { id, error?, retryInSeconds? }");
        const items: NackItem[] = msg.items.map((x: any) => {
          if (!x || typeof x.id !== "string" || !UUID.test(x.id)) throw new Bad("items[].id: a delivery id");
          const retry = x.retryInSeconds == null ? null : Math.max(0, Math.min(604_800, Math.trunc(Number(x.retryInSeconds)) || 0));
          return { id: x.id, error: x.error == null ? null : String(x.error), retryInSeconds: retry };
        });
        const out = await nack(id, ws.data.consumer!, items);
        const lost = items.map((i) => i.id).filter((x) => !out.some((o) => o.id === x));
        if (lost.length) send(ws, { type: "lost", name: msg.name, ids: lost });
        if (slot) giveCredit(slot, items.length);
        return;
      }
      case "extend": {
        const { id } = await subscriptionIdOf(ws, msg.name);
        const list = ids(msg.ids);
        const kept = await extend(id, ws.data.consumer!, list);
        const lost = list.filter((x) => !kept.includes(x));
        if (lost.length) send(ws, { type: "lost", name: msg.name, ids: lost });
        return;
      }
      case "publish": {
        const input = parseInput(msg);
        if (client.publishTopics.length && !matchesAny(client.publishTopics, input.topic)) {
          throw new PublishError(`service ${client.name} may not publish ${input.topic} (allowed: ${client.publishTopics.join(", ")})`, 403);
        }
        return send(ws, { type: "published", re, data: await publish(client.name, input) });
      }
      default:
        throw new Bad(`unknown frame type ${String(msg.type)}`);
    }
  } catch (err) {
    if (err instanceof Bad || err instanceof DeclareError || err instanceof PublishError) {
      return send(ws, { type: "error", re, status: err.status, message: err.message });
    }
    console.error(`[ws] ${msg.type}:`, err);
    send(ws, { type: "error", re, status: 500, message: `${msg.type} failed` });
  }
}

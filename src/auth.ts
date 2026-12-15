/**
 * Two kinds of caller, both with `Authorization: Bearer <token>`:
 *   - a service (it publishes and pulls its own subscriptions): its own key `pgb_…`, made in the UI; only the sha256 is stored;
 *   - the admin (the UI, the admin API): ADMIN_TOKEN from the environment.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { config } from "./config";
import { db } from "./db/client";
import { clients } from "./db/schema";

export type Client = typeof clients.$inferSelect;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** a new client key: pgb_ + 40 hex characters */
export const newClientKey = () => "pgb_" + randomBytes(20).toString("hex");

const bearer = (h: string | undefined) => (h?.startsWith("Bearer ") ? h.slice(7).trim() : "");

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** last_used_at is written at most once a minute per client */
const touched = new Map<string, number>();

/** the service owning this key: { client } or { status, message } (HTTP requests and the socket's hello both use it) */
export async function clientByKey(key: string): Promise<{ client: Client } | { status: 401 | 403; message: string }> {
  if (!key) return { status: 401, message: "A service key is required" };
  const [client] = await db.select().from(clients).where(eq(clients.keyHash, sha256(key))).limit(1);
  if (!client) return { status: 401, message: "Unknown service key" };
  if (!client.active) return { status: 403, message: `Service ${client.name} is disabled` };
  const last = touched.get(client.id) ?? 0;
  if (Date.now() - last > 60_000) {
    touched.set(client.id, Date.now());
    db.update(clients)
      .set({ lastUsedAt: new Date() })
      .where(eq(clients.id, client.id))
      .catch(() => undefined);
  }
  return { client };
}

export const requireClient: MiddlewareHandler = async (c, next) => {
  const r = await clientByKey(bearer(c.req.header("Authorization")));
  if (!("client" in r)) return c.json({ success: false, message: r.message }, r.status);
  c.set("client" as never, r.client as never);
  await next();
};

export const clientOf = (c: { get: (k: never) => unknown }) => c.get("client" as never) as Client;

export const requireAdmin: MiddlewareHandler = async (c, next) => {
  if (!config.adminToken) return c.json({ success: false, message: "Admin off: set ADMIN_TOKEN" }, 503);
  const token = bearer(c.req.header("Authorization"));
  if (!token || !sameSecret(token, config.adminToken)) return c.json({ success: false, message: "Admin token required" }, 401);
  await next();
};

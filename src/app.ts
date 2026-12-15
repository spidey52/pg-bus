/**
 * The HTTP API:
 *   GET  /health
 *   POST /v1/events            publish (Authorization: Bearer <service key>)
 *   GET  /v1/connect           the SDK's socket: subscribe, events, ack, nack, extend, publish (src/ws.ts, src/server.ts)
 *   *    /v1/admin/*           the admin API (Authorization: Bearer ADMIN_TOKEN), src/admin.ts
 *   GET  /ui                   the monitoring page (asks for the admin token, keeps it in the browser)
 */
import { Hono } from "hono";
import { join } from "node:path";
import { admin } from "./admin";
import { clientOf, requireClient } from "./auth";
import { pool } from "./db/client";
import { parseInput, publish, PublishError } from "./publish";
import { matchesAny } from "./topics";

export const app = new Hono();

app.get("/health", async (c) => {
  try {
    await pool.query("select 1");
    return c.json({ ok: true });
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, 503);
  }
});

app.post("/v1/events", requireClient, async (c) => {
  const client = clientOf(c);
  try {
    const input = parseInput(await c.req.json().catch(() => null));
    if (client.publishTopics.length && !matchesAny(client.publishTopics, input.topic)) {
      throw new PublishError(`client ${client.name} may not publish ${input.topic} (allowed: ${client.publishTopics.join(", ")})`, 403);
    }
    const out = await publish(client.name, input);
    return c.json({ success: true, data: out }, out.duplicate ? 200 : 201);
  } catch (err) {
    if (err instanceof PublishError) return c.json({ success: false, message: err.message }, err.status);
    console.error("[publish]", err);
    return c.json({ success: false, message: "Publish failed" }, 500);
  }
});

app.route("/v1/admin", admin);

// ---------------------------------------------------------------- the UI (static files in src/ui)
const UI = join(import.meta.dir, "ui");
const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml" };

app.get("/", (c) => c.redirect("/ui/"));
app.get("/ui", (c) => c.redirect("/ui/"));
app.get("/ui/*", async (c) => {
  const rel = c.req.path.replace(/^\/ui\/?/, "") || "index.html";
  if (rel.includes("..") || !/^[\w.-]+$/.test(rel)) return c.notFound();
  const f = Bun.file(join(UI, rel));
  if (!(await f.exists())) return c.notFound();
  const ext = rel.split(".").pop() ?? "";
  return new Response(f, { headers: { "Content-Type": TYPES[ext] ?? "application/octet-stream", "Cache-Control": "no-cache" } });
});

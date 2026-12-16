/**
 * The HTTP API:
 *   GET  /health
 *   POST /v1/events            publish (Authorization: Bearer <service key>)
 *   GET  /v1/connect           the SDK's socket: subscribe, events, ack, nack, extend, publish (src/ws.ts, src/server.ts)
 *   *    /v1/admin/*           the admin API (Authorization: Bearer ADMIN_TOKEN), src/admin.ts
 *   GET  /ui/*                 the monitoring page (ui/dist; asks for the admin token, keeps it in the browser)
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

// ---------------------------------------------------------------- the UI (ui/, built by Vite into ui/dist)
const UI = join(import.meta.dir, "..", "ui", "dist");
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  woff2: "font/woff2",
  json: "application/json",
};
const NOT_BUILT = `<!doctype html><title>pg-bus</title><body style="font:14px system-ui;padding:40px">
<h1 style="font-size:18px">pg-bus</h1><p>The page is not built: run <code>bun run ui</code> (ui/ into ui/dist). The API works without it.</p>`;

app.get("/", (c) => c.redirect("/ui/"));
app.get("/ui", (c) => c.redirect("/ui/"));
app.get("/ui/*", async (c) => {
  const rel = c.req.path.replace(/^\/ui\/?/, "");
  if (rel.includes("..") || (rel && !/^[\w./-]+$/.test(rel))) return c.notFound();
  // a file (assets/index-1a2b3c.js, favicon.svg): the hashed assets never change, so they are cached for good
  if (/\.[a-z0-9]+$/i.test(rel)) {
    const f = Bun.file(join(UI, rel));
    if (!(await f.exists())) return c.notFound();
    const ext = rel.split(".").pop() ?? "";
    const cache = rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    return new Response(f, { headers: { "Content-Type": TYPES[ext] ?? "application/octet-stream", "Cache-Control": cache } });
  }
  // any other path is a view of the page (/ui/events?topic=…, /ui/subscriptions/<id>): index.html picks it
  const index = Bun.file(join(UI, "index.html"));
  if (!(await index.exists())) return c.html(NOT_BUILT, 503);
  return new Response(index, { headers: { "Content-Type": TYPES.html!, "Cache-Control": "no-cache" } });
});

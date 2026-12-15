/**
 * The SDK as services get it (sdk/dist, built by `bun run test`) under NODE: connect, subscribe, publish over the
 * socket, receive, ack. flow.test.ts runs the same build under Bun.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { startServer } from "../src/server";

let server: ReturnType<typeof startServer>;
let base = "";
beforeAll(() => {
  server = startServer(0);
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

test("the built SDK works under Node", async () => {
  const r = await fetch(`${base}/v1/admin/clients`, {
    method: "POST",
    headers: { Authorization: "Bearer test-admin-token", "Content-Type": "application/json" },
    body: JSON.stringify({ name: "node-svc" }),
  });
  const key = ((await r.json()) as any).data.key as string;
  const sdk = join(import.meta.dir, "../sdk/dist/index.js");
  const script = `
    const { createEvents, RetryLater } = await import(${JSON.stringify(sdk)});
    const quiet = { info() {}, warn() {}, error() {} };
    const events = createEvents({ url: process.env.URL, key: process.env.KEY, logger: quiet, consumerId: "node-proc" });
    const got = [];
    let failedOnce = false;
    await events.subscribe("node.sub", { topics: ["node.#"], concurrency: 2 }, async (e) => {
      if (e.payload.i === 2 && !failedOnce) { failedOnce = true; throw new RetryLater(0); }
      got.push([e.payload.i, e.attempt]);
    });
    const connected = events.connected;
    for (const i of [1, 2, 3]) await events.publish("node.x", { i });
    const end = Date.now() + 10000;
    while (got.length < 3 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    // a publish-only client (HTTP, no socket) too; both closed with the default grace: the process must exit at once
    const pubOnly = createEvents({ url: process.env.URL, key: process.env.KEY, logger: quiet });
    await pubOnly.publish("other.x", {});
    await Promise.all([events.close(), pubOnly.close()]);
    console.log(JSON.stringify({ version: process.version, connected, got: got.sort(), closedAt: Date.now() }));
  `;
  const proc = Bun.spawn(["node", "--input-type=module", "-e", script], { env: { ...process.env, URL: base, KEY: key }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = [await new Response(proc.stdout).text(), await new Response(proc.stderr).text()];
  expect(await proc.exited, err).toBe(0);
  const exitedAt = Date.now();
  const res = JSON.parse(out.trim().split("\n").pop()!);
  // no timer of the SDK may keep the process alive after close() (a 30 s grace timer once did)
  expect(exitedAt - res.closedAt).toBeLessThan(3000);
  expect(res.version.startsWith("v")).toBe(true);
  expect(res.connected).toBe(true);
  expect(res.got).toEqual([[1, 1], [2, 2], [3, 1]]);
  const rows = (await fetch(`${base}/v1/admin/events?topic=node.%23`, { headers: { Authorization: "Bearer test-admin-token" } }).then((x) => x.json())) as any;
  expect(rows.data.length).toBe(3);
}, 30_000);

// The Guide page: how pg-bus works and how to develop it, short. Static: no API calls, open without signing in.

const box = (x, y, w, title, sub, kind = "") =>
  `<g class="g-node ${kind}"><rect x="${x}" y="${y}" width="${w}" height="56" rx="8"/>` +
  `<text class="g-t" x="${x + w / 2}" y="${y + 22}">${title}</text>` +
  `<text class="g-s" x="${x + w / 2}" y="${y + 40}">${sub}</text></g>`;

const diagram = `
<svg class="g-svg" viewBox="0 0 680 330" role="img" aria-label="Publishers call the pg-bus API over HTTP; the API keeps events and deliveries in Postgres and sends them to each worker process over one WebSocket.">
  <defs><marker id="g-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>
  ${box(20, 60, 160, "Publisher", "bus.publish() · HTTP")}
  ${box(20, 230, 160, "This page", "/ui/ · ADMIN_TOKEN")}
  <g class="g-node main"><rect x="240" y="30" width="200" height="160" rx="12"/>
    <text class="g-t" x="340" y="56">pg-bus API</text>
    <text class="g-s" x="340" y="76">one process type, any number</text>
    <text class="g-m" x="340" y="110">POST /v1/events</text>
    <text class="g-m" x="340" y="134">WS /v1/connect</text>
    <text class="g-m" x="340" y="158">/v1/admin/* · /ui/</text></g>
  <g class="g-node db"><rect x="230" y="230" width="220" height="56" rx="8"/>
    <text class="g-t" x="340" y="252">Postgres 18+</text>
    <text class="g-s" x="340" y="270">events · deliveries · attempts</text></g>
  ${box(500, 60, 160, "Worker process 1", "bus.subscribe()")}
  ${box(500, 150, 160, "Worker process 2", "same or other sub")}
  <line class="g-arr" x1="182" y1="88" x2="236" y2="88" marker-end="url(#g-arrow)"/>
  <path class="g-arr" d="M182 258 L210 258 L210 170 L236 170" marker-end="url(#g-arrow)"/>
  <line class="g-arr ws" x1="444" y1="88" x2="496" y2="88" marker-start="url(#g-arrow)" marker-end="url(#g-arrow)"/>
  <line class="g-arr ws" x1="444" y1="178" x2="496" y2="178" marker-start="url(#g-arrow)" marker-end="url(#g-arrow)"/>
  <line class="g-arr" x1="340" y1="194" x2="340" y2="226" marker-start="url(#g-arrow)" marker-end="url(#g-arrow)"/>
  <text class="g-s" x="340" y="318">Blue double arrows: ONE WebSocket per worker process, for all its subscriptions, events, acks and publishes</text>
</svg>`;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export function guideHtml(origin) {
  const sdk = esc(`import { createEvents, RetryLater } from "@spidey52/pg-bus";

const bus = createEvents({ url: "${origin}", key: process.env.PG_BUS_KEY! });

// publish: resolves once the event is stored for every matching subscription
await bus.publish("orders.shipped", { orderId }, { key: orderId });

// subscribe: declared from code on every start; runs as a worker
await bus.subscribe("billing.invoices", { topics: ["orders.*"], concurrency: 10 }, async (e) => {
  await createInvoice(e.payload.orderId); // return = ack
  // throw = retried later (10 s, 20 s … 1 h); throw new RetryLater(300) = again in 5 min
});

process.on("SIGTERM", () => bus.close()); // finish running handlers, then stop`);

  return `
<div class="guide">
  <h1>Guide</h1>
  <p class="muted">How pg-bus works, how a service uses it, and how to work on it. Publish/subscribe with nothing but Postgres.</p>

  <h2>How it works</h2>
  <div class="panel pad">${diagram}</div>

  <div class="g-cols">
    <div class="panel pad">
      <h3>One event, start to finish</h3>
      <ol>
        <li><b>Publish</b>: the event and one <code>deliveries</code> row per matching subscription are written in one transaction.</li>
        <li><b>Send</b>: the API leases waiting deliveries and pushes them to sockets with free handlers (a subscription's <code>concurrency</code>).</li>
        <li><b>Ack / nack</b>: the handler returns (ack) or throws (nack → retried with backoff; out of tries → <span class="g-pill bad">dead</span>; past its deadline → <span class="g-pill idle">expired</span>).</li>
        <li><b>Sweeps</b> every 15 s: leases whose time ran out (a process died) are handed out again; late deliveries are marked expired.</li>
      </ol>
    </div>
    <div class="panel pad">
      <h3>Who gets what</h3>
      <ul>
        <li>Every <b>subscription</b> whose topics match gets its own copy, and retries on its own.</li>
        <li>Processes running the <b>same</b> subscription share its events: each goes to one of them.</li>
        <li>Topics: <code>*</code> = one word, <code>#</code> = any number (<code>orders.*</code>, <code>billing.#</code>).</li>
        <li>Delivery is <b>at least once</b>: make handlers safe to repeat (use <code>e.id</code>).</li>
        <li>Deadlines: <code>expiresIn</code> on a publish, <code>maxAge</code> on a subscription (default 7 days).</li>
      </ul>
    </div>
  </div>

  <h2>Using it from a service</h2>
  <div class="panel pad">
    <p>Install <code>@spidey52/pg-bus</code> (Node 22+ or Bun, no dependencies). Each service gets its own key on the <a href="#/clients">Services</a> page.</p>
    <pre>${sdk}</pre>
  </div>

  <h2>Developing pg-bus</h2>
  <div class="g-cols">
    <div class="panel pad">
      <h3>Commands</h3>
      <table class="g-table">
        <tr><td><code>bun run dev</code></td><td>API with --watch (DATABASE_URL, ADMIN_TOKEN, PORT from .env)</td></tr>
        <tr><td><code>bun run test</code></td><td>builds the SDK, every test on a throwaway database, under Bun and Node</td></tr>
        <tr><td><code>bun run typecheck</code></td><td>tsc --noEmit</td></tr>
        <tr><td><code>bun run db:generate</code></td><td>a migration from <code>src/db/schema.ts</code> (read the SQL)</td></tr>
        <tr><td><code>bun run db:migrate</code></td><td>apply it; the API refuses an old database</td></tr>
        <tr><td><code>docker compose up -d</code></td><td>try it with its own Postgres</td></tr>
      </table>
    </div>
    <div class="panel pad">
      <h3>Where things live</h3>
      <table class="g-table">
        <tr><td><code>src/api.ts</code> · <code>server.ts</code></td><td>entry; HTTP + WebSocket server, sweeps</td></tr>
        <tr><td><code>src/ws.ts</code></td><td>socket frames: hello, subscribe, ack, nack, extend, publish</td></tr>
        <tr><td><code>src/hub.ts</code></td><td>open sockets, free slots, <code>pump()</code></td></tr>
        <tr><td><code>src/queue.ts</code></td><td>lease, ack, nack, extend, timeouts, expiry</td></tr>
        <tr><td><code>src/publish.ts</code> · <code>subscriptions.ts</code></td><td>publish; declaring subscriptions</td></tr>
        <tr><td><code>src/admin.ts</code> · <code>src/ui/</code></td><td>admin API; this page (plain JS, no build)</td></tr>
        <tr><td><code>sdk/src/index.ts</code></td><td>the SDK (services get the built <code>sdk/dist</code>)</td></tr>
      </table>
    </div>
  </div>

  <div class="panel pad g-rules">
    <h3>Rules</h3>
    <ul>
      <li>No broker, no queue library: the <code>deliveries</code> table is the queue.</li>
      <li>Generic only: no company or use-case code; behaviour comes from settings and SDK options.</li>
      <li>The SDK has no dependencies and must keep working on both Node and Bun.</li>
      <li>Release: bump both <code>package.json</code> versions and <code>SDK_VERSION</code>, then <code>make release-image</code> and <code>make release-sdk</code>.</li>
    </ul>
  </div>
</div>`;
}

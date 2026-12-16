# pg-bus

Publish/subscribe between services with nothing but Postgres. A service **publishes** a fact once
(`orders.shipped`); every **subscription** whose topics match gets its own copy, and the subscribing service's worker
handles it through the **SDK**. No broker, no queue library: the queue is a Postgres table, and there is a web page to
watch it.

```
 service A ── bus.publish() ──HTTP──▶  pg-bus API ──one transaction──▶ events + deliveries (the queue)
                                            │  sends at once to the sockets that have free handlers
 service B ◀══ ONE WebSocket per process ══▶  events ▸ handler ▸ ack / nack / extend (and its own publishes)
```

**Who gets what.** Every subscription whose topics match gets its own copy of the event (billing, notifications and
analytics each get it, and each retries on its own). Within ONE subscription, the processes running it share the work:
each event goes to one of them. A service that wants every event on every machine gives each machine its own
subscription name.

- **Its own database** (Postgres 18+). Bun + Hono + Drizzle.
- **One process**: the API (`src/api.ts`, port 4024), which also serves the monitoring page at `/ui/`. Run as many
  copies as you like behind a load balancer.
- **The SDK** (`sdk/`, npm `@spidey52/pg-bus`, no dependencies, Node 22+ or Bun). Subscribing processes hold ONE
  WebSocket each for all their subscriptions; a process that only publishes uses plain HTTP.
- Delivery is **at least once**, with retries, a dead list, per-key ordering, delays and deadlines.

## Using it from a service

```ts
import { createEvents, RetryLater } from "@spidey52/pg-bus";

const bus = createEvents({ url: process.env.PG_BUS_URL!, key: process.env.PG_BUS_KEY! });

// publish: resolves once the event is queued for every matching subscription
await bus.publish("orders.shipped", { orderId, customerId }, { key: orderId });
await bus.publish("orders.review-reminder", { orderId }, { key: orderId, delaySeconds: 86_400 });

// subscribe: declares the subscription from this code and handles its events in the background
await bus.subscribe("billing.invoices", { topics: ["orders.*"], concurrency: 10 }, async (e) => {
  await createInvoice(e.payload.orderId);    // return = done
  // throw = tried again (10 s, 20 s, 40 s … 1 h); throw new RetryLater(300) = again in 5 minutes
});

process.on("SIGTERM", () => bus.close());    // finish the handlers running now, then stop
```

`PG_BUS_KEY` is the service's key, made in the UI under **Services** (shown once). One key per service: it publishes
with it and receives its own subscriptions.

### Publish options
`key` (what the event is about: search field and order key), `dedupeKey` (the same one again is stored once; by
default every publish() call gets its own, so the SDK's retries never store an event twice), `delaySeconds` /
`deliverAt` (not handed out before then, at most 30 days), `expiresIn` (seconds) / `expiresAt` (the event is useless
to EVERY subscriber after that: see Deadlines). A process with a socket open publishes over it; otherwise each publish
is one HTTP request.

### Subscribe options
| | default | |
|---|---|---|
| `topics` | — | patterns: `*` = one word, `#` = any number of words (`orders.*`, `billing.#`) |
| `concurrency` | 10 | handlers running at once in this process |
| `maxInFlight` | 50 | events being handled at once across ALL processes of this subscription |
| `maxAttempts` | 12 | tries before the event is dead (shown in the UI, can be sent again) |
| `leaseSeconds` | 60 | renewed while the handler runs; a process that dies loses its events after this |
| `ordered` | false | one at a time per event key, in publish order (a failing one holds back that key only) |
| `maxAge` | 7 days | seconds (60 … 30 days): an event this subscriber has not handled this long after it was due is expired |

Topics and these rules come from the code: each start declares them again. Several processes (VMs) may subscribe to
the same subscription name: they share its events, each event goes to one of them.

### What a handler can rely on
- **At least once**: an event can come twice (the process died after handling it, before the ack). Use `e.id` to skip
  repeats.
- `e.attempt` is 1 on the first try. `e.source` is the publishing service. `e.createdAt` is when it was published.
- A subscription made later does not get older events, unless **Replay** in the UI.
- `e.expiresAt` is this subscription's deadline for the event; it is never handed out after that.

### Deadlines (expired)
Every delivery has a deadline: the earliest of the event's own `expiresIn` (set by the publisher) and the moment the
event is due + the subscription's `maxAge` (set by the subscriber; default 7 days, `DEFAULT_MAX_AGE_DAYS`, the safety
net). An event past its deadline is never handed out; a sweep every 15 s marks it **expired**. A handler already running
may finish (its ack counts); a failure or a lease that runs out after the deadline is expired, not tried again.
Changing `maxAge` in code applies to what is still waiting. Expired events stay searchable and can be sent again from
the UI (with a fresh deadline of now + `maxAge`); like finished events they are removed after `RETENTION_DAYS`.

Which to use: an event that is useless to everyone after a while (a "still waiting" alert) → `expiresIn` on the
publish. A subscriber that only wants fresh events (a push notification) → `maxAge` on its subscription; other
subscribers of the same event are not affected. Work that must never be lost (billing, accounting) → a long `maxAge`
(30 days); a failure ends up dead or expired and visible, never silently gone.

## How it works

- **Publish**: the event and one delivery per matching subscription are written in one transaction.
- **Socket**: `GET /v1/connect` (WebSocket). The SDK says hello with its key, then subscribes each subscription with
  how many handlers it has free (`concurrency`). The API sends events while there is credit; every ack/nack gives one
  back. A publish through the same API process is sent at once; anything else (another API process, a delayed event
  coming due, a retry, an expired lease) is found by one query per process every `POLL_CHECK_MS` (1 s). The API sends
  a `tick` every 20 s; the SDK reconnects after 45 s of silence and declares its subscriptions again. The frames are
  listed at the top of `src/ws.ts`.
- **Lease**: polled events are leased to that process (`leaseSeconds`); the SDK renews the lease while the handler
  runs, then acks (delivered) or nacks (tried again after a backoff, dead after `maxAttempts`). A lease that runs out
  (the process died) counts as a failed try and the event is handed out again. All of this is in `src/queue.ts`.

HTTP for publish-only services: `POST /v1/events` (Authorization: Bearer the service key).

## Monitoring

`/ui/` (sign in with `ADMIN_TOKEN`; times in `TIMEZONE`, default UTC):

- **Overview**: events in the last hour / 24 h, waiting, dead, expired, failed tries, consumers online; deliveries per
  hour; each subscription's consumers, waiting / handling / retrying / dead / expired / delivered, oldest due, last
  error. A subscription with no consumer for 3 days or more says so (still needed? pause or delete it).
- **Events**: search by topic (patterns allowed), publisher, key; each event's payload, deliveries and every try
  (which consumer, done / failed / lease ran out, time taken, error).
- **Deliveries**: by status and subscription; send again or skip.
- **Subscriptions**: the consumers connected now (VM, last seen), its settings (max age included), pause/resume,
  replay a time window (it first counts what it would do, warns when already-handled events would run through the
  handler again, and needs the word `replay` typed; the API: `POST /v1/admin/subscriptions/:id/replay` with
  `{ since, until?, dryRun? }`), send all dead or all expired again, delete.
- **Services**: create (the key is shown once), limit the topics it may publish, new key, disable.

Every view has its own link (filters and an open event are in the URL: `/ui/events?key=ORD-7`), ⌘K goes anywhere
(a page, a subscription, a service, an event id or key), Esc goes back. Every page reads the admin API
(`/v1/admin/*`, same token), so anything the UI shows can be scripted.

## Running

Try it (its own Postgres in Docker):

```bash
cp .env.example .env        # set ADMIN_TOKEN
docker compose up -d        # → http://localhost:4024/ui/
```

With your own Postgres 18+: set `DATABASE_URL` in `.env`, then `bun run db:migrate` and `bun run start` (or the image
`spidey52/pg-bus`, running `bun src/db/migrate.ts` once per release before the API). Only the migration changes the
database; the API refuses to start on an old one. Settings: `.env.example`.

Behind nginx, `/v1/connect` needs the WebSocket upgrade headers (`proxy_http_version 1.1`, `Upgrade`, `Connection`) and
`proxy_read_timeout 120s`.

## Developing

`make install` (Bun for the server, npm for the page), then `bun run dev` (`--watch`, DATABASE_URL from `.env`). The
page is `ui/` (Vite + React + Mantine): `bun run ui` builds it into `ui/dist`, which the API serves at `/ui/`;
`bun run ui:dev` runs it with hot reload on :5197 against the API on :4025. The image builds it by itself.
`bun run test` builds the SDK and runs every
test against the real API: each run makes a throwaway database `pg_bus_test_*` on DATABASE_URL's server and drops it;
the SDK is tested under Bun and Node. `make` lists the rest (image, releases).

## Not in this version

No batch publish; no SSO for the UI (one admin token); no alerts (dead deliveries, subscriptions without consumers are
shown on the page only).

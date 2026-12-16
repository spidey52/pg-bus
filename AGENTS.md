# pg-bus: notes for agents

Read README.md first. Rules that are easy to break:

- **Built from scratch, on purpose**: no pg-boss, no broker (RabbitMQ, NATS, MQTT, Redis Streams), no queue library.
  The queue is the `deliveries` table. Don't propose replacing it.
- **One WebSocket per SDK process** (subscribers are long-running workers, and one process opens only one connection;
  events, acks and its publishes all go over it). No push to subscriber URLs, no long poll,
  no delivery worker. Publish-only services use `POST /v1/events`. Protocol in `src/ws.ts`, dispatch in `src/hub.ts`.
- **Own database.** Drizzle defaults: tables in `public`, the migration log in `drizzle`, every id `uuidv7()`
  (Postgres 18+).
- **Generic.** No user's or company's use-case code, presets or names live here: topics are free strings, behaviour
  comes from settings and the SDK's options. Times in the UI follow `TIMEZONE`.
- **Publish writes the event and its deliveries in one transaction** (`src/publish.ts`), then wakes the sockets.
- **Leases** (`src/queue.ts`): one round trip under a transaction advisory lock, so `max_in_flight` holds across
  consumers; for `ordered` subscriptions only the oldest pending delivery of a key may be leased. Every ack / nack /
  extend is limited to a delivery the consumer still holds (`claimed_by`). Expired leases count as a try.
- **Every delivery has a deadline** (`expires_at`): the earliest of the event's `expiresIn` and due +
  the subscription's `max_age_seconds` (default 7 days = the safety net against abandoned subscriptions). Never lease
  past it; the sweep (`expireDue`) marks it expired; an admin "send again" gives a fresh deadline. Attempt outcome for a
  lease that ran out is `timeout` (renamed from `expired` in migration 0001).
- **Subscriptions belong to the service that declared them** (`client_id`); topics and rules come from its code (the
  SDK's PUT on every start). The admin API changes only `active` and `note`.
- The SDK (`sdk/src/index.ts`) has no dependencies and must run on Node 22+ (global WebSocket) and Bun. Services get the tsc build `sdk/dist`, never the TS source; `bun run test` builds it first and runs it
  under Bun (flow.test.ts) and Node (node-sdk.test.ts). Bun's own transpiler once broke a function named `declare`.
- Tests: `bun run test` makes a throwaway database `pg_bus_test_*` on DATABASE_URL's server and drops it.
- **The page** is `ui/` (Vite + React + Mantine, npm, built into `ui/dist`, which the API serves at `/ui/`; any
  /ui/ path without a file gets index.html). Layout rules: one toolbar line per page, view state in the URL, only the
  table scrolls (sticky tinted header, footer), dialogs and drawers open from the URL so Back closes them.
- Releases: `make release-image` (Docker Hub `spidey52/pg-bus`, amd64 + arm64) and `make release-sdk` (npm
  `@spidey52/pg-bus`). The server (root `package.json`, the image tag) and the SDK (`sdk/package.json`) have their
  own versions: the SDK moves only when `sdk/` changes (server 0.2.0 = new page, SDK still 0.1.0).

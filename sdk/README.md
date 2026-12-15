# @spidey52/pg-bus

The SDK for [pg-bus](https://github.com/spidey52/pg-bus): publish and subscribe to events. No dependencies; Bun or Node 22+.

```ts
import { createEvents, RetryLater } from "@spidey52/pg-bus";

const bus = createEvents({ url: process.env.PG_BUS_URL!, key: process.env.PG_BUS_KEY! });

await bus.publish("orders.shipped", { orderId }, { key: orderId });

await bus.subscribe("billing.invoices", { topics: ["orders.*"] }, async (e) => {
  await createInvoice(e.payload.orderId); // return = done, throw = tried again later
});

process.on("SIGTERM", () => bus.close());
```

Deadlines: `publish(topic, payload, { expiresIn: 900 })` = useless to everyone after 15 min;
`subscribe(name, { topics, maxAge: 1800 }, handler)` = this subscriber does not want events older than 30 min (default
7 days). Past the deadline an event is not handed out and shows as expired in the UI; `e.expiresAt` in the handler.

One WebSocket per process carries every subscription, the acks and its publishes; it reconnects by itself. A process
that only publishes makes plain HTTP requests. Handlers run at least once: make them safe to repeat (`e.id`).
Options and how it works: the pg-bus README.

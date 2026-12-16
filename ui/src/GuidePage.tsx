// The Guide: how pg-bus works, how a service uses it, and how to work on it. Static: no API calls, open without
// signing in.
import { Badge, Code, Group, Paper, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { Link } from '@tanstack/react-router';
import { Copy } from './ui';

function Box({ x, y, w, title, sub, kind = '' }: { x: number; y: number; w: number; title: string; sub: string; kind?: string }) {
  return (
    <g className={`g-node ${kind}`}>
      <rect x={x} y={y} width={w} height={56} rx={8} />
      <text className="g-t" x={x + w / 2} y={y + 22}>
        {title}
      </text>
      <text className="g-s" x={x + w / 2} y={y + 40}>
        {sub}
      </text>
    </g>
  );
}

function Diagram() {
  return (
    <svg className="g-svg" viewBox="0 0 680 330" role="img" aria-label="Publishers call the pg-bus API over HTTP; the API keeps events and deliveries in Postgres and sends them to each worker process over one WebSocket.">
      <defs>
        <marker id="g-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      </defs>
      <Box x={20} y={60} w={160} title="Publisher" sub="bus.publish() · HTTP" />
      <Box x={20} y={230} w={160} title="This page" sub="/ui/ · ADMIN_TOKEN" />
      <g className="g-node main">
        <rect x={240} y={30} width={200} height={160} rx={12} />
        <text className="g-t" x={340} y={56}>
          pg-bus API
        </text>
        <text className="g-s" x={340} y={76}>
          one process type, any number
        </text>
        <text className="g-m" x={340} y={110}>
          POST /v1/events
        </text>
        <text className="g-m" x={340} y={134}>
          WS /v1/connect
        </text>
        <text className="g-m" x={340} y={158}>
          /v1/admin/* · /ui/
        </text>
      </g>
      <g className="g-node db">
        <rect x={230} y={230} width={220} height={56} rx={8} />
        <text className="g-t" x={340} y={252}>
          Postgres 18+
        </text>
        <text className="g-s" x={340} y={270}>
          events · deliveries · attempts
        </text>
      </g>
      <Box x={500} y={60} w={160} title="Worker process 1" sub="bus.subscribe()" />
      <Box x={500} y={150} w={160} title="Worker process 2" sub="same or other sub" />
      <line className="g-arr" x1={182} y1={88} x2={236} y2={88} markerEnd="url(#g-arrow)" />
      <path className="g-arr" d="M182 258 L210 258 L210 170 L236 170" markerEnd="url(#g-arrow)" />
      <line className="g-arr ws" x1={444} y1={88} x2={496} y2={88} markerStart="url(#g-arrow)" markerEnd="url(#g-arrow)" />
      <line className="g-arr ws" x1={444} y1={178} x2={496} y2={178} markerStart="url(#g-arrow)" markerEnd="url(#g-arrow)" />
      <line className="g-arr" x1={340} y1={194} x2={340} y2={226} markerStart="url(#g-arrow)" markerEnd="url(#g-arrow)" />
      <text className="g-s" x={340} y={318}>
        Blue double arrows: ONE WebSocket per worker process, for all its subscriptions, events, acks and publishes
      </text>
    </svg>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Paper withBorder p="md">
      <h3>{title}</h3>
      {children}
    </Paper>
  );
}

function Rows({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <Table fz="sm" verticalSpacing={5}>
      <Table.Tbody>
        {rows.map(([a, b]) => (
          <Table.Tr key={a}>
            <Table.Td className="nowrap" w="1%">
              <Code>{a}</Code>
            </Table.Td>
            <Table.Td>{b}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

export function GuidePage() {
  const sdk = `import { createEvents, RetryLater } from "@spidey52/pg-bus";

const bus = createEvents({ url: "${location.origin}", key: process.env.PG_BUS_KEY! });

// publish: resolves once the event is stored for every matching subscription
await bus.publish("orders.shipped", { orderId }, { key: orderId });

// subscribe: declared from code on every start; runs as a worker
await bus.subscribe("billing.invoices", { topics: ["orders.*"], concurrency: 10 }, async (e) => {
  await createInvoice(e.payload.orderId); // return = ack
  // throw = retried later (10 s, 20 s … 1 h); throw new RetryLater(300) = again in 5 min
});

process.on("SIGTERM", () => bus.close()); // finish running handlers, then stop`;

  return (
    <div className="page-fill">
      <Group gap="xs" className="toolbar">
        <div className="toolbar-title">Guide</div>
        <Text size="sm" c="dimmed" truncate>
          Publish/subscribe with nothing but Postgres: how it works, how a service uses it, how to work on it.
        </Text>
      </Group>
      <div className="page-scroll">
        <Stack gap="sm" className="guide" pb="md">
          <Paper withBorder p="md">
            <Diagram />
          </Paper>

          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
            <Section title="One event, start to finish">
              <ol>
                <li>
                  <b>Publish</b>: the event and one <code>deliveries</code> row per matching subscription are written in one transaction.
                </li>
                <li>
                  <b>Send</b>: the API leases waiting deliveries and pushes them to sockets with free handlers (a subscription's <code>concurrency</code>).
                </li>
                <li>
                  <b>Ack / nack</b>: the handler returns (ack) or throws (nack → retried with backoff; out of tries →{' '}
                  <Badge size="xs" color="red" variant="light">
                    dead
                  </Badge>
                  ; past its deadline →{' '}
                  <Badge size="xs" color="gray" variant="light">
                    expired
                  </Badge>
                  ).
                </li>
                <li>
                  <b>Sweeps</b> every 15 s: leases whose time ran out (a process died) are handed out again; late deliveries are marked expired.
                </li>
              </ol>
            </Section>
            <Section title="Who gets what">
              <ul>
                <li>
                  Every <b>subscription</b> whose topics match gets its own copy, and retries on its own.
                </li>
                <li>
                  Processes running the <b>same</b> subscription share its events: each goes to one of them.
                </li>
                <li>
                  Topics: <code>*</code> = one word, <code>#</code> = any number (<code>orders.*</code>, <code>billing.#</code>).
                </li>
                <li>
                  An event's <b>key</b> (an order id): on an <code>ordered</code> subscription, events with the same key go one at a time, in order.
                </li>
                <li>
                  Delivery is <b>at least once</b>: make handlers safe to repeat (use <code>e.id</code>).
                </li>
                <li>
                  Deadlines: <code>expiresIn</code> on a publish, <code>maxAge</code> on a subscription (default 7 days).
                </li>
              </ul>
            </Section>
          </SimpleGrid>

          <Section title="Using it from a service">
            <p>
              Install <code>@spidey52/pg-bus</code> (Node 22+ or Bun, no dependencies). Each service gets its own key on the <Link to="/services">Services</Link> page.
            </p>
            <div style={{ position: 'relative' }}>
              <div style={{ position: 'absolute', top: 6, right: 6 }}>
                <Copy value={sdk} label="Copy the example" />
              </div>
              <pre className="code-block tall">{sdk}</pre>
            </div>
          </Section>

          <Title order={4} mt="xs">
            Developing pg-bus
          </Title>
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
            <Section title="Commands">
              <Rows
                rows={[
                  ['bun run dev', 'API with --watch (DATABASE_URL, ADMIN_TOKEN, PORT from .env)'],
                  ['cd ui && npm run dev', 'this page with hot reload on :5197 (calls the API on :4025)'],
                  ['bun run ui', 'build this page into ui/dist (the API serves it at /ui/)'],
                  ['bun run test', 'builds the SDK, every test on a throwaway database, under Bun and Node'],
                  ['bun run typecheck', 'tsc --noEmit (server, SDK and this page)'],
                  ['bun run db:generate', <>a migration from <code>src/db/schema.ts</code> (read the SQL)</>],
                  ['bun run db:migrate', 'apply it; the API refuses an old database'],
                  ['docker compose up -d', 'try it with its own Postgres'],
                ]}
              />
            </Section>
            <Section title="Where things live">
              <Rows
                rows={[
                  ['src/api.ts · server.ts', 'entry; HTTP + WebSocket server, sweeps'],
                  ['src/ws.ts', 'socket frames: hello, subscribe, ack, nack, extend, publish'],
                  ['src/hub.ts', <>open sockets, free slots, <code>pump()</code></>],
                  ['src/queue.ts', 'lease, ack, nack, extend, timeouts, expiry'],
                  ['src/publish.ts · subscriptions.ts', 'publish; declaring subscriptions'],
                  ['src/admin.ts', 'the admin API this page uses'],
                  ['ui/', 'this page: Vite + React + Mantine, built into the image'],
                  ['sdk/src/index.ts', <>the SDK (services get the built <code>sdk/dist</code>)</>],
                ]}
              />
            </Section>
          </SimpleGrid>

          <Section title="Rules">
            <ul>
              <li>
                No broker, no queue library: the <code>deliveries</code> table is the queue.
              </li>
              <li>Generic only: no company or use-case code; behaviour comes from settings and SDK options.</li>
              <li>The SDK has no dependencies and must keep working on both Node and Bun.</li>
              <li>
                Release: bump the <code>package.json</code> versions and <code>SDK_VERSION</code>, then <code>make release-image</code> and <code>make release-sdk</code>.
              </li>
            </ul>
          </Section>
        </Stack>
      </div>
    </div>
  );
}

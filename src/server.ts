/**
 * The HTTP server: the Hono app (src/app.ts) plus the SDK's socket at GET /v1/connect (src/ws.ts).
 * Used by src/api.ts and by the tests.
 */
import { randomUUID } from "node:crypto";
import { app } from "./app";
import type { ConnData } from "./hub";
import { onClose, onMessage, onOpen } from "./ws";

export function startServer(port: number) {
  return Bun.serve<ConnData, never>({
    port,
    // keep-alive HTTP connections between requests
    idleTimeout: 60,
    fetch(req, server) {
      if (new URL(req.url).pathname === "/v1/connect") {
        if (server.upgrade(req, { data: { id: randomUUID(), slots: new Map() } })) return undefined;
        return new Response("WebSocket upgrade expected", { status: 426 });
      }
      return app.fetch(req, { ip: server.requestIP(req) });
    },
    websocket: {
      open: onOpen,
      message: onMessage,
      close: onClose,
      // Bun pings by itself and closes a socket that does not answer within this many seconds
      idleTimeout: 60,
      sendPings: true,
      maxPayloadLength: 4 * 1024 * 1024,
    },
  });
}

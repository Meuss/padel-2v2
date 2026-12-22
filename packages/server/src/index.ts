/**
 * Entry point for the authoritative game server: an HTTP server (health checks for
 * Render, and GET /status: `{ playing, watching }` for the join screen) with a WebSocket server on
 * top. Each socket gets a `Connection`, which reads its messages; the room runs the physics loop and
 * broadcasts.
 */
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { DEFAULT_SERVER_PORT, PROTOCOL_VERSION } from "@padel/shared";
import { Connection, MAX_MESSAGE_BYTES } from "./connection.js";
import { Room } from "./room.js";

const PORT = Number(process.env.PORT) || DEFAULT_SERVER_PORT;

const http = createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("padel server ok");
    return;
  }
  if (req.url === "/status") {
    // Read by the join screen (another origin) before it connects; the request also wakes a sleeping server.
    res.writeHead(200, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(room.status()));
    return;
  }
  res.writeHead(404);
  res.end();
});

const room = await Room.create({ autoFill: true });
room.start();

const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES });
let nextId = 1;

wss.on("connection", (ws) => {
  const id = `c${nextId++}`;
  const client = { id, ws, name: "Guest", lastActivity: Date.now() };
  const connection = new Connection(room, client);
  console.log(`[ws] ${id} connected (${room.clientCount} total)`);

  ws.on("message", (raw) => connection.receive(raw.toString()));

  ws.on("close", () => {
    connection.close();
    console.log(`[ws] ${id} disconnected (${room.clientCount} remaining)`);
  });
  ws.on("error", (err) => console.error(`[ws] ${id} error`, err));
});

http.listen(PORT, () => {
  console.log(
    `padel server (protocol v${PROTOCOL_VERSION}) listening on :${PORT}`,
  );
});

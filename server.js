"use strict";
/**
 * Room / relay server for the Godot zombie shooter.
 *
 * - Players connect over a WebSocket (works on free hosts like Render - no UDP needed).
 * - "create" makes a room and returns a short room code; "join" enters a room by code.
 * - After that the server just relays game messages between the players of one room.
 * - One player in each room is the "host" (runs the zombie AI). If the host leaves,
 *   the server promotes another player and tells everybody.
 *
 * Protocol: JSON text frames, always an object with a "t" (type) field.
 */
const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = parseInt(process.env.PORT || "8080", 10);
const MAX_PLAYERS = parseInt(process.env.MAX_PLAYERS || "8", 10);
const MAX_ROOMS = parseInt(process.env.MAX_ROOMS || "300", 10);
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I to avoid mistakes
const CODE_LENGTH = 5;
const NAME_MAX = 16;
const MAX_PAYLOAD = 16 * 1024;
const MAX_MSGS_PER_SEC = 300;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** @type {Map<string, Room>} */
const rooms = new Map();

class Room {
  constructor(code) {
    this.code = code;
    this.players = new Map(); // id -> { id, ws, name, color }
    this.hostId = 0;
    this.nextId = 1;
    this.started = false;
  }
  roster() {
    return [...this.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color }));
  }
}

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function broadcast(room, obj, exceptId = 0) {
  const text = JSON.stringify(obj);
  for (const p of room.players.values()) {
    if (p.id !== exceptId && p.ws.readyState === p.ws.OPEN) p.ws.send(text);
  }
}

function cleanName(v) {
  let s = typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, "").trim() : "";
  s = [...s].slice(0, NAME_MAX).join("");
  return s || "Player";
}

function cleanColor(v) {
  return typeof v === "string" && COLOR_RE.test(v) ? v.toLowerCase() : "#e63946";
}

function makeCode() {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return null;
}

function enterRoom(ws, room, msg) {
  const id = room.nextId++;
  const player = { id, ws, name: cleanName(msg.name), color: cleanColor(msg.color) };
  room.players.set(id, player);
  if (!room.hostId) room.hostId = id;
  ws.ctx = { room, id };

  send(ws, {
    t: "joined",
    id,
    code: room.code,
    host: room.hostId,
    started: room.started,
    max: MAX_PLAYERS,
    players: room.roster(),
  });
  broadcast(room, { t: "peer_joined", id, name: player.name, color: player.color }, id);
  log(`room ${room.code}: player ${id} joined (${room.players.size}/${MAX_PLAYERS})`);
}

function leaveRoom(ws) {
  const ctx = ws.ctx;
  if (!ctx) return;
  ws.ctx = null;
  const { room, id } = ctx;
  room.players.delete(id);
  if (room.players.size === 0) {
    rooms.delete(room.code);
    log(`room ${room.code}: closed (empty)`);
    return;
  }
  broadcast(room, { t: "peer_left", id });
  if (room.hostId === id) {
    room.hostId = Math.min(...room.players.keys());
    broadcast(room, { t: "host", id: room.hostId });
    log(`room ${room.code}: new host is ${room.hostId}`);
  }
  log(`room ${room.code}: player ${id} left (${room.players.size}/${MAX_PLAYERS})`);
}

function handleMessage(ws, msg) {
  switch (msg.t) {
    case "create": {
      if (ws.ctx) return send(ws, { t: "error", msg: "Already in a room." });
      if (rooms.size >= MAX_ROOMS) return send(ws, { t: "error", msg: "Server is busy, try again later." });
      const code = makeCode();
      if (!code) return send(ws, { t: "error", msg: "Could not create a room." });
      const room = new Room(code);
      rooms.set(code, room);
      enterRoom(ws, room, msg);
      break;
    }
    case "join": {
      if (ws.ctx) return send(ws, { t: "error", msg: "Already in a room." });
      const code = typeof msg.code === "string" ? msg.code.trim().toUpperCase() : "";
      const room = rooms.get(code);
      if (!room) return send(ws, { t: "error", msg: "Room not found. Check the code." });
      if (room.players.size >= MAX_PLAYERS) return send(ws, { t: "error", msg: "That room is full." });
      enterRoom(ws, room, msg);
      break;
    }
    case "profile": {
      if (!ws.ctx) return;
      const { room, id } = ws.ctx;
      const p = room.players.get(id);
      if (msg.name !== undefined) p.name = cleanName(msg.name);
      if (msg.color !== undefined) p.color = cleanColor(msg.color);
      broadcast(room, { t: "profile", id, name: p.name, color: p.color }, id);
      break;
    }
    case "start": {
      if (!ws.ctx) return;
      const { room, id } = ws.ctx;
      if (id !== room.hostId || room.started) return;
      room.started = true;
      broadcast(room, { t: "start" });
      log(`room ${room.code}: game started`);
      break;
    }
    case "r": {
      // Generic relay: { t:"r", to: 0 (everyone else) | playerId, k: "kind", d: {...} }
      if (!ws.ctx) return;
      const { room, id } = ws.ctx;
      if (typeof msg.k !== "string" || msg.k.length > 16) return;
      const out = JSON.stringify({ t: "r", from: id, k: msg.k, d: msg.d === undefined ? {} : msg.d });
      const to = Number(msg.to) || 0;
      if (to === 0) {
        for (const p of room.players.values()) {
          if (p.id !== id && p.ws.readyState === p.ws.OPEN) p.ws.send(out);
        }
      } else {
        const target = room.players.get(to);
        if (target && target.id !== id && target.ws.readyState === target.ws.OPEN) target.ws.send(out);
      }
      break;
    }
    case "leave":
      leaveRoom(ws);
      break;
    case "ping":
      send(ws, { t: "pong" });
      break;
  }
}

function log(text) {
  if (!process.env.QUIET) console.log(new Date().toISOString(), text);
}

// ---- HTTP (health check for the hosting platform) + WebSocket upgrade ----
const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(`Zombie shooter room server is running. Active rooms: ${rooms.size}\n`);
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: MAX_PAYLOAD });

wss.on("connection", (ws) => {
  ws.ctx = null;
  ws.isAlive = true;
  let windowStart = Date.now();
  let count = 0;

  ws.on("pong", () => (ws.isAlive = true));
  ws.on("message", (data, isBinary) => {
    ws.isAlive = true;
    if (isBinary) return;
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 0;
    }
    if (++count > MAX_MSGS_PER_SEC) return ws.close(1008, "Too many messages");
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg && typeof msg === "object" && typeof msg.t === "string") handleMessage(ws, msg);
  });
  ws.on("close", () => leaveRoom(ws));
  ws.on("error", () => leaveRoom(ws));
});

// Drop connections that stopped answering (phones losing signal, etc.)
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
wss.on("close", () => clearInterval(heartbeat));

httpServer.listen(PORT, "0.0.0.0", () => log(`listening on port ${PORT}`));

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    log(`${sig} received, shutting down`);
    wss.close();
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}

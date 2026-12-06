"use strict";
// Run with:  npm test   (starts its own server on port 8099)
const { spawn } = require("child_process");
const WebSocket = require("ws");

const PORT = 8099;
const URL = `ws://localhost:${PORT}`;
let failures = 0;
const check = (cond, label) => {
  console.log((cond ? "  ok   " : "  FAIL ") + label);
  if (!cond) failures++;
};

function client() {
  const ws = new WebSocket(URL);
  const inbox = [];
  const waiters = [];
  ws.on("message", (d) => {
    const m = JSON.parse(d.toString());
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(m);
    else inbox.push(m);
  });
  const api = {
    ws,
    open: () => new Promise((r) => ws.once("open", r)),
    send: (o) => ws.send(JSON.stringify(o)),
    next: (pred, ms = 1500) => {
      const i = inbox.findIndex(pred);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const k = waiters.indexOf(w);
          if (k >= 0) { waiters.splice(k, 1); reject(new Error("timeout waiting message")); }
        }, ms);
      });
    },
    type: (t) => api.next((m) => m.t === t),
    quiet: async (pred, ms = 250) => {
      try { await api.next(pred, ms); return false; } catch { return true; }
    },
  };
  return api;
}

(async () => {
  const srv = spawn("node", ["server.js"], { env: { ...process.env, PORT, QUIET: "1" }, stdio: "inherit" });
  await new Promise((r) => setTimeout(r, 600));
  try {
    console.log("create + join");
    const a = client(); await a.open();
    a.send({ t: "create", name: "Alice", color: "#ff0000" });
    const ja = await a.type("joined");
    check(/^[A-HJ-NP-Z2-9]{5}$/.test(ja.code), `room code looks right (${ja.code})`);
    check(ja.host === ja.id && ja.players.length === 1, "creator is host");

    const b = client(); await b.open();
    b.send({ t: "join", code: ja.code.toLowerCase(), name: "Bob", color: "#00ff00" });
    const jb = await b.type("joined");
    check(jb.players.length === 2 && jb.host === ja.id, "joiner sees 2 players, host = creator (lowercase code accepted)");
    const pj = await a.type("peer_joined");
    check(pj.name === "Bob" && pj.color === "#00ff00", "host notified of new peer");

    console.log("errors");
    const c = client(); await c.open();
    c.send({ t: "join", code: "ZZZZZ", name: "X" });
    check((await c.type("error")).msg.includes("not found"), "unknown code rejected");
    c.send({ t: "join", code: ja.code, name: "<bad>", color: "notacolor" });
    const jc = await c.type("joined");
    check(jc.players.find((p) => p.id === jc.id).color === "#e63946", "invalid colour replaced by default");

    console.log("relay");
    b.send({ t: "r", to: 0, k: "ps", d: { p: [1, 2, 3] } });
    const ra = await a.type("r");
    check(ra.from === jb.id && ra.k === "ps" && ra.d.p[2] === 3, "broadcast relayed with sender id");
    await c.type("r");
    check(await b.quiet((m) => m.t === "r"), "sender does not get own message");
    a.send({ t: "r", to: jb.id, k: "dmg", d: {} });
    await b.type("r");
    check(await c.quiet((m) => m.t === "r"), "targeted message only goes to target");

    console.log("profile (colour change)");
    b.send({ t: "profile", color: "#0000ff" });
    const pr = await a.type("profile");
    check(pr.id === jb.id && pr.color === "#0000ff", "colour change broadcast");

    console.log("start");
    b.send({ t: "start" });
    check(await a.quiet((m) => m.t === "start"), "non-host cannot start");
    a.send({ t: "start" });
    await a.type("start"); await b.type("start");
    check(true, "host start reaches everyone");

    console.log("late join after start");
    const d = client(); await d.open();
    d.send({ t: "join", code: ja.code, name: "Dan", color: "#ffffff" });
    check((await d.type("joined")).started === true, "late joiner told game already started");

    console.log("full room");
    const extras = [];
    for (let i = 0; i < 4; i++) { const e = client(); await e.open(); e.send({ t: "join", code: ja.code, name: "E" + i }); await e.type("joined"); extras.push(e); }
    const f = client(); await f.open();
    f.send({ t: "join", code: ja.code, name: "Late" });
    check((await f.type("error")).msg.includes("full"), "9th player rejected (max 8)");

    console.log("host migration");
    a.ws.close();
    const hh = await b.type("host");
    check(hh.id === jb.id, "lowest remaining id becomes host");
    check((await b.next((m) => m.t === "peer_left")).id === ja.id, "peer_left sent");

    console.log("room cleanup");
    const all = [b, c, d, ...extras];
    all.forEach((x) => x.ws.close());
    await new Promise((r) => setTimeout(r, 300));
    const g = client(); await g.open();
    g.send({ t: "join", code: ja.code, name: "Ghost" });
    check((await g.type("error")).msg.includes("not found"), "empty room is deleted");
  } catch (e) {
    console.log("  FAIL exception:", e.message);
    failures++;
  }
  srv.kill();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})();

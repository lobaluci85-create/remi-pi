// src/server.js — WebSocket transport over the Protocol layer.
// Run: npm install && npm start   → ws://localhost:8080 + http://localhost:8080
// This file is deliberately thin: all game logic lives in tested modules.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { Protocol } = require('./protocol');
const { Profiles } = require('./db');
const { verifyPiToken } = require('./piauth');
const pages = require('./pages');
const { TablePersistence } = require('./persist');
const profiles = new Profiles();
const { TIMING, TABLE_STATE } = require('./table');

const PORT = process.env.PORT || 8080;

// a game server must survive anything a timer or handler throws
process.on('uncaughtException', (e) => console.error('[uncaught]', e));
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
const safe = (fn) => { try { return fn(); } catch (e) { console.error('[timer]', e.message); } };
const protocol = new Protocol();
const persistence = new TablePersistence(protocol);

// bring back tables that were live when the server last stopped
persistence.restore()
  .then((n) => { if (n) console.log(`[persist] restored ${n} table(s)`); })
  .catch((e) => console.error('[persist] restore failed:', e.message));

// save everything on the way out (deploys send SIGTERM)
let shuttingDown = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { await persistence.saveAll(); console.log('[persist] tables saved'); }
    catch (e) { console.error('[persist] save failed:', e.message); }
    process.exit(0);
  });
}

// connection registry: tableId → seat → ws
const connections = new Map();
// timers per table
const timers = new Map(); // tableId → { turn, exchange, refusal, grace: Map(seat→timer) }

function timersFor(tableId) {
  if (!timers.has(tableId)) timers.set(tableId, { grace: new Map() });
  return timers.get(tableId);
}

function send(ws, payload) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
}

function recordFinishedHands(broadcasts) {
  const seen = new Set();
  for (const b of broadcasts || []) {
    if (seen.has(b.tableId)) continue;
    seen.add(b.tableId);
    const entry = protocol.tables.get(b.tableId);
    if (!entry || entry.table.state !== TABLE_STATE.FINISHED) continue;
    const t = entry.table;
    if (entry.recordedHand === t.handsDealt) continue; // already counted
    entry.recordedHand = t.handsDealt;
    for (const sc of t.scores || []) {
      const seatIdx = t.handSeats ? t.handSeats[sc.player] : sc.player;
      const seatRec = t.seats[seatIdx];
      if (!seatRec || !seatRec.playerId || !seatRec.playerId.startsWith('pi:')) continue;
      profiles.recordHandResult({
        uid: seatRec.playerId,
        username: seatRec.name,
        points: sc.total,
        won: t.engine && t.engine.winner !== null && t.handSeats[t.engine.winner] === seatIdx,
      }).catch((e) => console.error('[profiles]', e.message));
    }
  }
}

function deliver(broadcasts) {
  recordFinishedHands(broadcasts);
  for (const b of broadcasts || []) persistence.touch(b.tableId);
  for (const b of broadcasts) {
    const seatMap = connections.get(b.tableId);
    const ws = seatMap && seatMap.get(b.seat);
    send(ws, { type: 'state', view: b.view });
  }
  if (broadcasts.length > 0) reschedule(broadcasts[0].tableId);
}

/** (Re)arm the right timer for the table's current state. */
function reschedule(tableId) {
  const entry = protocol.tables.get(tableId);
  if (!entry) return;
  const t = timersFor(tableId);
  clearTimeout(t.turn); clearTimeout(t.exchange); clearTimeout(t.refusal);

  const state = entry.table.state;
  if (state === TABLE_STATE.PLAYING) {
    t.turn = setTimeout(() => safe(() => deliver(protocol.turnTimeout(tableId).broadcasts)), TIMING.TURN_MS);
  } else if (state === TABLE_STATE.EXCHANGE) {
    t.exchange = setTimeout(() => safe(() => deliver(protocol.exchangeTimeout(tableId).broadcasts)), TIMING.EXCHANGE_MS);
  } else if (state === TABLE_STATE.REFUSAL) {
    t.refusal = setTimeout(() => safe(() => deliver(protocol.refusalTimeout(tableId).broadcasts)), 15_000);
  } else if (state === TABLE_STATE.FINISHED) {
    // multi-hand tables: deal the next hand after a short scoreboard pause
    t.turn = setTimeout(() => safe(() => deliver(protocol.nextHand(tableId).broadcasts)), TIMING.NEXT_HAND_MS);
  }
}

const httpServer = http.createServer((req, res) => {
  // legal pages required for Pi Ecosystem Listing
  if (req.url === '/privacy' || req.url === '/privacy.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(pages.PRIVACY);
  }
  if (req.url === '/terms' || req.url === '/terms.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(pages.TERMS);
  }
  // Pi domain verification: serve the validation key as plain text
  if (req.url === '/validation-key.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end(process.env.VALIDATION_KEY || '');
  }
  // static hosting: game UI at /, debug console at /debug.html
  const file = req.url === '/' ? 'index.html' : req.url.slice(1);
  const full = path.join(__dirname, '..', 'public', path.basename(file));
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
  ws.session = null; // { tableId, token, seat }

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return send(ws, { type: 'error', message: 'Bad JSON' }); }

    // --- Pi authentication: verify the token, remember who this socket is ---
    if (msg.type === 'piAuth') {
      verifyPiToken(msg.accessToken)
        .then(async (user) => {
          ws.piUser = user;
          const profile = await profiles.touch(`pi:${user.uid}`, user.username);
          send(ws, { type: 'piAuthOk', username: user.username, profile });
        })
        .catch((e) => send(ws, { type: 'piAuthFailed', message: e.message }));
      return;
    }

    // --- career profile of a seated player (tap on their card) ---
    if (msg.type === 'profile') {
      const entry = protocol.tables.get(msg.tableId);
      const seatRec = entry && entry.table.seats[msg.seat];
      if (seatRec && seatRec.playerId && String(seatRec.playerId).startsWith('pi:')) {
        profiles.getProfile(seatRec.playerId)
          .then((profile) => send(ws, { type: 'profileInfo', seat: msg.seat, profile }))
          .catch(() => send(ws, { type: 'profileInfo', seat: msg.seat, profile: null }));
      } else {
        send(ws, { type: 'profileInfo', seat: msg.seat, profile: null });
      }
      return;
    }

    // authenticated Pi users play under their Pi identity everywhere
    if (ws.piUser) {
      msg.playerId = `pi:${ws.piUser.uid}`;
      msg.displayName = ws.piUser.username;
    }

    try {
      const { reply, broadcasts } = protocol.handle(msg);

      // remember the session and register the socket for pushes
      if (reply.type === 'joined' || reply.type === 'rejoined') {
        const token = reply.type === 'joined' ? reply.token : msg.token;
        ws.session = { tableId: reply.tableId, token, seat: reply.seat };
        if (!connections.has(reply.tableId)) connections.set(reply.tableId, new Map());
        connections.get(reply.tableId).set(reply.seat, ws);
        // cancel a pending grace timer on rejoin
        const g = timersFor(reply.tableId).grace.get(reply.seat);
        if (g) clearTimeout(g);
      }

      send(ws, reply);
      deliver(broadcasts);
    } catch (err) {
      send(ws, { type: 'error', message: err.message });
    }
  });

  ws.on('close', () => {
    const s = ws.session;
    if (!s) return;
    try {
      const { seat, broadcasts } = protocol.playerDisconnected(s.tableId, s.token);
      deliver(broadcasts);
      const t = timersFor(s.tableId);
      t.grace.set(seat, setTimeout(() => safe(() => {
        deliver(protocol.graceExpired(s.tableId, seat).broadcasts);
      }), TIMING.GRACE_MS));
    } catch { /* table may be gone */ }
  });
});

// keepalive: ping every 25s so proxies don't drop idle game sockets
setInterval(() => {
  wss.clients.forEach((ws) => { if (ws.readyState === 1) ws.ping(); });
}, 25_000);

httpServer.listen(PORT, () => {
  console.log(`Remi server: http://localhost:${PORT}  (WebSocket on the same port)`);
});

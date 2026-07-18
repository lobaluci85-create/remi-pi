// src/protocol.js — Transport-agnostic message router.
// The WebSocket layer (server.js) only delivers what this returns.
// Every handler returns { reply, broadcasts } where broadcasts is a list
// of { seat, view } to push — computed fresh per seat (privacy in views.js).

const crypto = require('node:crypto');
const { Table, TABLE_STATE, TIMING } = require('./table');
const { viewFor } = require('./views');

class Protocol {
  constructor({ rng = Math.random } = {}) {
    this.rng = rng;
    this.tables = new Map(); // tableId → { table, tokens: Map(token→seat) }
  }

  // ---------- helpers ----------

  entry(tableId) {
    const e = this.tables.get(tableId);
    if (!e) throw new Error(`Unknown table ${tableId}`);
    return e;
  }

  auth(tableId, token) {
    const e = this.entry(tableId);
    const seat = e.tokens.get(token);
    if (seat === undefined) throw new Error('Invalid token');
    return { entry: e, seat };
  }

  broadcastsFor(entry, tableId) {
    const out = [];
    for (const [, seat] of entry.tokens) {
      out.push({ seat, tableId, view: viewFor(entry.table, seat) });
    }
    return out;
  }

  // ---------- message handling ----------

  /**
   * handle(msg) → { reply, broadcasts }
   * msg.type ∈ createTable | joinTable | rejoin | state | refuse | markPair
   *          | action (with msg.action = draw | takeChain | meld | attach
   *            | swapJoker | takeTrump | closeBoard | discard)
   * Throws on invalid input — the transport wraps errors for the sender only.
   */
  handle(msg) {
    switch (msg.type) {
      case 'createTable': {
        const tableId = crypto.randomUUID().slice(0, 8);
        const table = new Table({
          playerCount: msg.playerCount,
          options: msg.options || {},
          rng: this.rng,
        });
        this.tables.set(tableId, { table, tokens: new Map() });
        return { reply: { type: 'tableCreated', tableId }, broadcasts: [] };
      }

      case 'joinTable': {
        const entry = this.entry(msg.tableId);
        const { seat, restored } = entry.table.join(
          msg.playerId || msg.name || `player-${entry.tokens.size}`, msg.displayName || null);
        const token = crypto.randomUUID();
        entry.tokens.set(token, seat);
        void restored;
        return {
          reply: { type: 'joined', tableId: msg.tableId, seat, token },
          broadcasts: this.broadcastsFor(entry, msg.tableId),
        };
      }

      case 'rejoin': {
        const { entry, seat } = this.auth(msg.tableId, msg.token);
        entry.table.reconnect(seat);
        return {
          reply: { type: 'rejoined', tableId: msg.tableId, seat },
          broadcasts: this.broadcastsFor(entry, msg.tableId),
        };
      }

      case 'state': {
        const { entry, seat } = this.auth(msg.tableId, msg.token);
        return { reply: { type: 'state', view: viewFor(entry.table, seat) }, broadcasts: [] };
      }

      case 'quickMatch': {
        // find an open quick-match table, else create one
        let tableId = null;
        for (const [id, e] of this.tables) {
          if (!e.table.quickMatch) continue;
          const seated = e.table.seats.filter(Boolean).length;
          const hasHole = e.table.seats.includes(null);
          if (seated < e.table.maxSeats || hasHole) { tableId = id; break; }
        }
        if (!tableId) {
          tableId = crypto.randomUUID().slice(0, 8);
          const table = new Table({
            quickMatch: true,
            options: { refusalAllowed: true, pairExchange: false },
            rng: this.rng,
          });
          this.tables.set(tableId, { table, tokens: new Map() });
        }
        const entry = this.entry(tableId);
        const { seat } = entry.table.join(
          msg.playerId || msg.name || `player-${Date.now() % 1000}`, msg.displayName || null);
        const token = crypto.randomUUID();
        entry.tokens.set(token, seat);
        return {
          reply: { type: 'joined', tableId, seat, token },
          broadcasts: this.broadcastsFor(entry, tableId),
        };
      }

      case 'leave': {
        const { entry, seat } = this.auth(msg.tableId, msg.token);
        entry.table.leave(seat);
        entry.tokens.delete(msg.token);
        return { reply: { type: 'left' }, broadcasts: this.broadcastsFor(entry, msg.tableId) };
      }

      case 'refuse': {
        const { entry, seat } = this.auth(msg.tableId, msg.token);
        entry.table.refuse(entry.table.engineIndexOf(seat));
        return { reply: { type: 'ok' }, broadcasts: this.broadcastsFor(entry, msg.tableId) };
      }

      case 'markPair': {
        const { entry, seat } = this.auth(msg.tableId, msg.token);
        entry.table.markPair(entry.table.engineIndexOf(seat), msg.tileIds);
        // secrecy: only the marker learns anything changed
        return {
          reply: { type: 'ok', marked: true },
          broadcasts: [{ seat, tableId: msg.tableId, view: viewFor(entry.table, seat) }],
        };
      }

      case 'action': {
        const { entry, seat: tableSeat } = this.auth(msg.tableId, msg.token);
        const e = entry.table.engine;
        if (!e) throw new Error('Game not started');
        const seat = entry.table.engineIndexOf(tableSeat);
        if (seat < 0) throw new Error('You join at the next hand — watching for now');

        switch (msg.action) {
          case 'draw':       e.drawFromStock(seat); break;
          case 'takeChain':  e.takeFromChain(seat, msg.chainIndex); break;
          case 'meld':       e.meld(seat, msg.groups); break;
          case 'attach':     e.attach(seat, msg.formation, msg.tileId, msg.position); break;
          case 'swapJoker':  e.swapJoker(seat, msg.formation, msg.tileId); break;
          case 'takeTrump':  e.takeTrump(seat); break;
          case 'closeBoard': e.closeFromBoard(seat, msg.groups, msg.closingTileId); break;
          case 'returnTile': e.returnObligations(seat); break;
          case 'discard':    e.discard(seat, msg.tileId); break;
          default: throw new Error(`Unknown action ${msg.action}`);
        }
        entry.table.checkFinished();
        return { reply: { type: 'ok' }, broadcasts: this.broadcastsFor(entry, msg.tableId) };
      }

      default:
        throw new Error(`Unknown message type ${msg.type}`);
    }
  }

  // ---------- timer hooks (the transport schedules real time) ----------

  turnTimeout(tableId) {
    const entry = this.entry(tableId);
    if (entry.table.state !== TABLE_STATE.PLAYING) return { broadcasts: [] };
    entry.table.handleTurnTimeout();
    return { broadcasts: this.broadcastsFor(entry, tableId) };
  }

  exchangeTimeout(tableId) {
    const entry = this.entry(tableId);
    if (entry.table.state !== TABLE_STATE.EXCHANGE) return { broadcasts: [] };
    entry.table.expireExchange();
    return { broadcasts: this.broadcastsFor(entry, tableId) };
  }

  refusalTimeout(tableId) {
    const entry = this.entry(tableId);
    if (entry.table.state !== TABLE_STATE.REFUSAL) return { broadcasts: [] };
    entry.table.expireRefusal();
    return { broadcasts: this.broadcastsFor(entry, tableId) };
  }

  nextHand(tableId) {
    const entry = this.entry(tableId);
    entry.table.nextHand();
    return { broadcasts: this.broadcastsFor(entry, tableId) };
  }

  playerDisconnected(tableId, token, now = Date.now()) {
    const { entry, seat } = this.auth(tableId, token);
    entry.table.disconnect(seat, now);
    return { seat, graceMs: TIMING.GRACE_MS, broadcasts: this.broadcastsFor(entry, tableId) };
  }

  graceExpired(tableId, seat, now = Date.now()) {
    const entry = this.entry(tableId);
    if (entry.table.state !== TABLE_STATE.PLAYING) return { broadcasts: [] };
    entry.table.expireGrace(seat, now);
    entry.table.checkFinished();
    return { broadcasts: this.broadcastsFor(entry, tableId) };
  }
}

module.exports = { Protocol };

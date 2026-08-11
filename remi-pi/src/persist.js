// src/persist.js — Snapshot tables to storage so a restart (deploy, crash,
// expired subscription…) doesn't destroy games in progress.
//
// Everything in engine/table state is plain JSON except Maps, Sets and the
// rng function; those are converted here and rebuilt on load.

const { GameEngine } = require('./engine');
const { Table, TABLE_STATE } = require('./table');

const SCHEMA_VERSION = 1;

// ---------- serialization ----------

function serializeEngine(e) {
  if (!e) return null;
  return {
    players: e.players.map((p) => ({
      index: p.index, hand: p.hand, hasMelded: p.hasMelded, eliminated: p.eliminated,
    })),
    stock: e.stock,
    trump: e.trump,
    doubleGame: e.doubleGame,
    options: e.options,
    table: e.table,
    chain: e.chain,
    currentPlayer: e.currentPlayer,
    round: e.round,
    status: e.status,
    winner: e.winner,
    phase: e.phase,
    firstTurn: e.firstTurn,
    mustUseThisTurn: [...e.mustUseThisTurn.entries()],
    meldedThisTurn: [...e.meldedThisTurn],
    pendingCut: e.pendingCut,
    trumpTakenBy: e.trumpTakenBy,
    mustCloseThisTurn: e.mustCloseThisTurn,
    boardClose: e.boardClose,
    closedWithJoker: e.closedWithJoker,
  };
}

function deserializeEngine(o, setup) {
  if (!o) return null;
  const e = new GameEngine(setup);
  e.players = o.players.map((p) => ({ ...p }));
  e.stock = o.stock;
  e.trump = o.trump;
  e.doubleGame = o.doubleGame;
  e.options = o.options || {};
  e.table = o.table;
  e.chain = o.chain;
  e.currentPlayer = o.currentPlayer;
  e.round = o.round;
  e.status = o.status;
  e.winner = o.winner;
  e.phase = o.phase;
  e.firstTurn = o.firstTurn;
  e.mustUseThisTurn = new Map(o.mustUseThisTurn || []);
  e.meldedThisTurn = new Set(o.meldedThisTurn || []);
  e.pendingCut = o.pendingCut || null;
  e.trumpTakenBy = o.trumpTakenBy;
  e.mustCloseThisTurn = !!o.mustCloseThisTurn;
  e.boardClose = !!o.boardClose;
  e.closedWithJoker = !!o.closedWithJoker;
  return e;
}

function serializeTable(table) {
  return {
    v: SCHEMA_VERSION,
    quickMatch: table.quickMatch,
    maxSeats: table.maxSeats,
    minToStart: table.minToStart,
    playerCount: table.playerCount,
    options: table.options,
    state: table.state,
    seats: table.seats,
    handSeats: table.handSeats,
    handsDealt: table.handsDealt || 0,
    setup: table.setup,
    engine: serializeEngine(table.engine),
    scores: table.scores,
    nextGameDouble: table.nextGameDouble,
    markedPairs: [...table.markedPairs.entries()],
    exchangeReport: table.exchangeReport ? [...table.exchangeReport.entries()] : null,
  };
}

function deserializeTable(o, rng = Math.random) {
  if (!o || o.v !== SCHEMA_VERSION) return null;
  const table = new Table({
    playerCount: o.playerCount,
    options: o.options,
    rng,
    quickMatch: o.quickMatch,
  });
  table.maxSeats = o.maxSeats;
  table.minToStart = o.minToStart;
  table.state = o.state;
  table.seats = o.seats.map((s) => (s ? { ...s, connected: false, disconnectedAt: Date.now() } : null));
  table.handSeats = o.handSeats;
  table.handsDealt = o.handsDealt;
  table.setup = o.setup;
  table.engine = deserializeEngine(o.engine, o.setup);
  table.scores = o.scores;
  table.nextGameDouble = o.nextGameDouble;
  table.markedPairs = new Map(o.markedPairs || []);
  table.exchangeReport = o.exchangeReport ? new Map(o.exchangeReport) : null;
  return table;
}

// ---------- storage ----------

class MemoryTableStore {
  constructor() { this.rows = new Map(); }
  async save(id, snapshot) { this.rows.set(id, snapshot); }
  async remove(id) { this.rows.delete(id); }
  async loadAll() { return [...this.rows.entries()].map(([id, snapshot]) => ({ id, snapshot })); }
}

class PgTableStore {
  constructor() {
    const { Pool } = require('pg');
    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes('railway') ? { rejectUnauthorized: false } : undefined,
    });
    this.ready = this.pool.query(`
      CREATE TABLE IF NOT EXISTS tables (
        id TEXT PRIMARY KEY,
        snapshot JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
  }
  async save(id, snapshot) {
    await this.ready;
    await this.pool.query(
      `INSERT INTO tables (id, snapshot, updated_at) VALUES ($1,$2, now())
       ON CONFLICT (id) DO UPDATE SET snapshot = EXCLUDED.snapshot, updated_at = now()`,
      [id, JSON.stringify(snapshot)]
    );
  }
  async remove(id) {
    await this.ready;
    await this.pool.query('DELETE FROM tables WHERE id = $1', [id]);
  }
  /** Recent tables only — anything older than a few hours is abandoned anyway. */
  async loadAll(maxAgeHours = 6) {
    await this.ready;
    await this.pool.query(`DELETE FROM tables WHERE updated_at < now() - interval '${maxAgeHours} hours'`);
    const r = await this.pool.query('SELECT id, snapshot FROM tables');
    return r.rows.map((row) => ({ id: row.id, snapshot: row.snapshot }));
  }
}

/**
 * Keeps the protocol's live tables mirrored in storage.
 * Saves are debounced per table so a busy game doesn't hammer the database.
 */
class TablePersistence {
  constructor(protocol, store, { debounceMs = 1500 } = {}) {
    this.protocol = protocol;
    this.store = store ||
      (process.env.DATABASE_URL ? new PgTableStore() : new MemoryTableStore());
    this.debounceMs = debounceMs;
    this.timers = new Map();
  }

  /** Queue a save for one table (called after every state change). */
  touch(tableId) {
    if (this.timers.has(tableId)) return;
    this.timers.set(tableId, setTimeout(() => {
      this.timers.delete(tableId);
      this.saveNow(tableId).catch((e) => console.error('[persist]', e.message));
    }, this.debounceMs));
  }

  async saveNow(tableId) {
    const entry = this.protocol.tables.get(tableId);
    if (!entry) return this.store.remove(tableId);
    // empty tables aren't worth keeping
    if (!entry.table.seats.some(Boolean)) return this.store.remove(tableId);
    const snapshot = { table: serializeTable(entry.table), tokens: [...entry.tokens.entries()] };
    await this.store.save(tableId, snapshot);
  }

  /** Save every live table immediately (used on shutdown). */
  async saveAll() {
    const ids = [...this.protocol.tables.keys()];
    await Promise.all(ids.map((id) => this.saveNow(id).catch(() => {})));
  }

  /** Rebuild tables from storage into the protocol. Returns how many came back. */
  async restore(rng = Math.random) {
    const rows = await this.store.loadAll();
    let restored = 0;
    for (const { id, snapshot } of rows) {
      try {
        const table = deserializeTable(snapshot.table, rng);
        if (!table) continue;
        this.protocol.tables.set(id, {
          table,
          tokens: new Map(snapshot.tokens || []),
        });
        restored += 1;
      } catch (e) {
        console.error('[persist] could not restore table', id, e.message);
      }
    }
    return restored;
  }
}

module.exports = {
  serializeTable, deserializeTable, serializeEngine, deserializeEngine,
  TablePersistence, MemoryTableStore, PgTableStore, SCHEMA_VERSION,
};

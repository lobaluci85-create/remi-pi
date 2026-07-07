// src/table.js — Table orchestration (lobby → refusal → exchange → play)
// Pure logic with injectable time: the network/timer layer (Phase 5) calls
// the expire/timeout methods; tests call them directly.
// RO terms: masă = table, schimb de duble = pair exchange, refuz = refusal

const { newGame, countPairs } = require('./setup');
const { GameEngine, PHASE, STATUS } = require('./engine');
const { computeScores } = require('./scoring');

const TABLE_STATE = {
  WAITING: 'waiting',     // seats open
  REFUSAL: 'refusal',     // 3+ pairs → refusal window (if table allows)
  EXCHANGE: 'exchange',   // pair-exchange window (if table allows)
  PLAYING: 'playing',
  FINISHED: 'finished',
};

// Default timings (§9) — the transport layer schedules these
const TIMING = {
  TURN_MS: 30_000,        // §9: time per turn
  EXCHANGE_MS: 10_000,    // §2: pair-exchange window
  GRACE_MS: 60_000,       // disconnect grace before elimination
};

class Table {
  constructor({ playerCount, options = {}, rng = Math.random }) {
    if (playerCount < 2 || playerCount > 4) {
      throw new Error('Player count must be 2, 3 or 4');
    }
    this.playerCount = playerCount;
    this.options = options;
    this.rng = rng;

    this.state = TABLE_STATE.WAITING;
    this.seats = [];            // [{playerId, connected, disconnectedAt}]
    this.setup = null;          // output of newGame()
    this.engine = null;
    this.scores = null;
    this.nextGameDouble = false; // set when a game is refused (§2)

    // pair-exchange window state: seat → [tileId, tileId]
    this.markedPairs = new Map();
    this.exchangeReport = null; // per-seat private info after the swap
  }

  // ---------- lobby ----------

  join(playerId) {
    if (this.state !== TABLE_STATE.WAITING) throw new Error('Table already started');
    if (this.seats.some((s) => s.playerId === playerId)) {
      throw new Error('Player already seated');
    }
    this.seats.push({ playerId, connected: true, disconnectedAt: null });
    const seat = this.seats.length - 1;
    if (this.seats.length === this.playerCount) this.dealNewGame();
    return { seat };
  }

  dealNewGame() {
    this.setup = newGame(this.playerCount, this.rng, this.options);
    if (this.nextGameDouble) {
      this.setup.doubleGame = true; // §2: the game after a refusal is double
      this.nextGameDouble = false;
    }

    if (this.options.refusalAllowed !== false && this.setup.refusalEligible.length > 0) {
      this.state = TABLE_STATE.REFUSAL;
      return;
    }
    this.afterRefusal();
  }

  // ---------- refusal window (§2) ----------

  /** A seat with 3+ pairs refuses: reshuffle, next game is double. */
  refuse(seat) {
    if (this.state !== TABLE_STATE.REFUSAL) throw new Error('No refusal window open');
    if (!this.setup.refusalEligible.includes(seat)) {
      throw new Error('This seat is not eligible to refuse (needs 3+ pairs)');
    }
    this.nextGameDouble = true;
    this.dealNewGame(); // reshuffle and restart the pre-game flow
    return { refused: seat, redealt: true };
  }

  /** Nobody refused in time (or all passed). */
  expireRefusal() {
    if (this.state !== TABLE_STATE.REFUSAL) return;
    this.afterRefusal();
  }

  afterRefusal() {
    if (this.options.pairExchange) {
      this.state = TABLE_STATE.EXCHANGE;
      this.markedPairs = new Map();
      return;
    }
    this.startPlay();
  }

  // ---------- pair exchange window (§2, differentiator) ----------

  /**
   * Mark ONE pair for the exchange (secret). ✅ CONFIRMED rules:
   * pair-for-pair only, only between players who both marked, invisible
   * to everyone else. Default: one pair per player per game.
   */
  markPair(seat, tileIds) {
    if (this.state !== TABLE_STATE.EXCHANGE) throw new Error('No exchange window open');
    if (this.markedPairs.has(seat)) throw new Error('One pair per player per game');
    if (!Array.isArray(tileIds) || tileIds.length !== 2) {
      throw new Error('A pair is exactly 2 tiles');
    }
    const hand = this.setup.players[seat].hand;
    const a = hand.find((x) => x.id === tileIds[0]);
    const b = hand.find((x) => x.id === tileIds[1]);
    if (!a || !b) throw new Error('Tiles not in hand');
    const isPair = !a.isJoker && !b.isJoker &&
      a.number === b.number && a.color === b.color && a.id !== b.id;
    if (!isPair) throw new Error('The two tiles are not a pair (same number + color)');
    this.markedPairs.set(seat, [a, b]);
    return { marked: true };
  }

  /**
   * Close the window and perform the swap. Circular in seat order among
   * participants (A→B→C→A). With one participant, nothing happens.
   * Returns private per-seat reports; non-participants get nothing.
   */
  expireExchange() {
    if (this.state !== TABLE_STATE.EXCHANGE) throw new Error('No exchange window open');
    const participants = [...this.markedPairs.keys()].sort((x, y) => x - y);
    const report = new Map();

    if (participants.length >= 2) {
      // remove all marked pairs from hands first
      for (const seat of participants) {
        const pair = this.markedPairs.get(seat);
        const hand = this.setup.players[seat].hand;
        for (const tile of pair) {
          hand.splice(hand.findIndex((x) => x.id === tile.id), 1);
        }
      }
      // circular hand-off: seat i receives from the previous participant
      for (let i = 0; i < participants.length; i++) {
        const to = participants[i];
        const from = participants[(i - 1 + participants.length) % participants.length];
        const received = this.markedPairs.get(from);
        this.setup.players[to].hand.push(...received);
        report.set(to, {
          gave: this.markedPairs.get(to).map((x) => x.id),
          received: received.map((x) => x.id),
        });
      }
    }

    this.exchangeReport = report; // seats absent from the map saw nothing
    this.startPlay();
    return report;
  }

  // ---------- play ----------

  startPlay() {
    this.engine = new GameEngine(this.setup);
    this.state = TABLE_STATE.PLAYING;
  }

  /**
   * Turn timeout (§9, 30s): the system plays the safest legal move —
   * draw from the stock and discard that same tile. On the opening turn
   * (discard-only) it discards the last tile in hand.
   */
  handleTurnTimeout() {
    this.requirePlaying();
    const e = this.engine;
    const seat = e.currentPlayer;

    let result;
    if (e.phase === PHASE.AWAIT_DRAW) {
      const r = e.drawFromStock(seat);
      if (r.gameOver) return this.finish();
      result = e.discard(seat, r.tile.id);
    } else {
      // opening turn (or a stuck client): discard the last tile in hand
      const hand = e.player(seat).hand;
      result = e.discard(seat, hand[hand.length - 1].id);
    }
    if (result.gameOver) return this.finish();
    return { autoPlayed: seat, nextPlayer: result.nextPlayer };
  }

  // ---------- disconnects ----------

  disconnect(seat, now = Date.now()) {
    const s = this.seats[seat];
    if (!s) throw new Error('No such seat');
    s.connected = false;
    s.disconnectedAt = now;
    return { graceUntil: now + TIMING.GRACE_MS };
  }

  reconnect(seat) {
    const s = this.seats[seat];
    if (!s) throw new Error('No such seat');
    s.connected = true;
    s.disconnectedAt = null;
    return { reconnected: seat };
  }

  /** Grace expired → eliminate with the −200 penalty (§9). */
  expireGrace(seat, now = Date.now()) {
    this.requirePlaying();
    const s = this.seats[seat];
    if (!s || s.connected) return { skipped: true }; // came back in time
    if (now - s.disconnectedAt < TIMING.GRACE_MS) return { skipped: true };

    const r = this.engine.eliminate(seat);
    if (r.gameOver) return this.finish();
    return r;
  }

  requirePlaying() {
    if (this.state !== TABLE_STATE.PLAYING) throw new Error('Table is not in play');
  }

  finish() {
    this.state = TABLE_STATE.FINISHED;
    this.scores = computeScores(this.engine);
    return { gameOver: true, status: this.engine.status, scores: this.scores };
  }

  /** Call after any engine action the transport proxies directly. */
  checkFinished() {
    if (this.state === TABLE_STATE.PLAYING && this.engine.status !== STATUS.ACTIVE) {
      return this.finish();
    }
    return null;
  }
}

module.exports = { Table, TABLE_STATE, TIMING };

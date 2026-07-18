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
  TURN_MS: 45_000,        // §9: time per turn (calibrated in live testing)
  EXCHANGE_MS: 10_000,    // §2: pair-exchange window
  GRACE_MS: 60_000,       // disconnect grace before elimination
};

class Table {
  /**
   * Two flavors, one class:
   * - classic (playerCount given): fixed seats, starts when full
   * - quickMatch: up to 4 seats, starts at 2, players may join mid-hand
   *   as spectators and are dealt in at the next hand
   * ALL tables are multi-hand: hands repeat, per-seat points accumulate.
   */
  constructor({ playerCount, options = {}, rng = Math.random, quickMatch = false }) {
    this.quickMatch = quickMatch;
    this.maxSeats = quickMatch ? 4 : playerCount;
    this.minToStart = quickMatch ? 2 : playerCount;
    if (this.maxSeats < 2 || this.maxSeats > 4) {
      throw new Error('Player count must be 2, 3 or 4');
    }
    this.playerCount = this.maxSeats; // kept for backward compatibility
    this.options = options;
    this.rng = rng;

    this.state = TABLE_STATE.WAITING;
    // stable seat slots; leaving sets the slot to null so numbers never shift
    this.seats = [];   // [{playerId, connected, disconnectedAt, points, handsPlayed, waiting} | null]
    this.handSeats = null; // engine player i ↔ table seat handSeats[i]
    this.setup = null;
    this.engine = null;
    this.scores = null;
    this.nextGameDouble = false; // set when a game is refused (§2)

    this.markedPairs = new Map();
    this.exchangeReport = null;
  }

  activeSeats() { return this.seats.map((s, i) => (s ? i : -1)).filter((i) => i >= 0); }
  seatOf(i) { const s = this.seats[i]; if (!s) throw new Error('No such seat'); return s; }
  /** Map a table seat to its engine player index for the CURRENT hand (−1 = spectator). */
  engineIndexOf(seat) { return this.handSeats ? this.handSeats.indexOf(seat) : seat; }

  // ---------- lobby ----------

  join(playerId, name = null) {
    // identity restore: the same player coming back (lost session, phone
    // reloaded the page) gets their OWN seat back — points intact
    const existing = this.seats.findIndex((s) => s && s.playerId === playerId);
    if (existing >= 0) {
      this.seats[existing].connected = true;
      this.seats[existing].disconnectedAt = null;
      if (name) this.seats[existing].name = name;
      return { seat: existing, restored: true, waiting: !!this.seats[existing].waiting };
    }
    const lateJoinOk = this.quickMatch && this.state !== TABLE_STATE.WAITING;
    if (this.state !== TABLE_STATE.WAITING && !lateJoinOk) {
      throw new Error('Table already started');
    }
    let seat = this.seats.findIndex((s) => s === null);
    if (seat === -1) {
      if (this.seats.length >= this.maxSeats) throw new Error('Table is full');
      seat = this.seats.length;
      this.seats.push(null);
    }
    this.seats[seat] = {
      playerId, name, connected: true, disconnectedAt: null,
      points: 0, handsPlayed: 0,
      waiting: this.state !== TABLE_STATE.WAITING, // spectator until the next hand
    };
    if (this.state === TABLE_STATE.WAITING && this.activeSeats().length >= this.minToStart) {
      this.dealNewGame();
    }
    return { seat, waiting: this.seats[seat].waiting };
  }

  /** Leave the table entirely: mid-hand → eliminated; totals disappear. */
  leave(seat) {
    const s = this.seats[seat];
    if (!s) return { gone: true };
    if (this.state === TABLE_STATE.PLAYING) {
      const eIdx = this.engineIndexOf(seat);
      if (eIdx >= 0 && this.engine && !this.engine.player(eIdx).eliminated) {
        const r = this.engine.eliminate(eIdx);
        this.seats[seat] = null;
        if (r.gameOver) return this.finish();
        return { left: seat };
      }
    }
    this.seats[seat] = null;
    return { left: seat };
  }

  dealNewGame() {
    // the opening player rotates every hand (fairness at the table)
    const base = this.activeSeats();
    const rot = (this.handsDealt || 0) % base.length;
    const participants = [...base.slice(rot), ...base.slice(0, rot)];
    this.handsDealt = (this.handsDealt || 0) + 1;
    this.handSeats = participants;
    for (const i of participants) this.seats[i].waiting = false;
    this.setup = newGame(participants.length, this.rng, this.options);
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
    try {
      return this.autoPlay(seat);
    } catch (err) {
      // the player took a chain tile / trump and timed out with the
      // obligation unmet — the tile goes BACK where it came from, then
      // the safe move (draw + discard) plays out
      try {
        e.returnObligations(seat);
        return this.autoPlay(seat);
      } catch (err2) {
        // last resort: never let a timeout kill the table
        const r = e.eliminate(seat);
        if (r.gameOver) return this.finish();
        return { autoPlayed: seat, eliminated: true };
      }
    }
  }

  autoPlay(seat) {
    const e = this.engine;
    if (e.phase === PHASE.AWAIT_DRAW) {
      const r = e.drawFromStock(seat);
      if (r.gameOver) return this.finish();
    }
    // discard the CHEAPEST unobligated tile — never waste a joker or a 1
    // when anything else is available
    const hand = e.player(seat).hand;
    const value = (x) => (x.isJoker ? 50 : x.number === 1 ? 25 : x.number >= 10 ? 10 : 5);
    const candidates = hand.filter((x) => !e.mustUseThisTurn.has(x.id));
    const pool = candidates.length ? candidates : hand;
    const pick = pool.reduce((a, b) => (value(b) < value(a) ? b : a));
    const result = e.discard(seat, pick.id);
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

    const eIdx = this.engineIndexOf(seat);
    if (eIdx < 0) { this.seats[seat] = null; return { removedSpectator: seat }; }
    const r = this.engine.eliminate(eIdx);
    if (r.gameOver) return this.finish();
    return r;
  }

  requirePlaying() {
    if (this.state !== TABLE_STATE.PLAYING) throw new Error('Table is not in play');
  }

  finish() {
    this.state = TABLE_STATE.FINISHED;
    this.scores = computeScores(this.engine);
    // accumulate this hand into the table scoreboard
    for (const sc of this.scores) {
      const seatIdx = this.handSeats ? this.handSeats[sc.player] : sc.player;
      const st = this.seats[seatIdx];
      if (st) { st.points += sc.total; st.handsPlayed += 1; }
    }
    return { gameOver: true, status: this.engine.status, scores: this.scores };
  }

  /** Start the next hand (multi-hand tables). Needs 2+ seated players. */
  nextHand() {
    if (this.state !== TABLE_STATE.FINISHED) return { skipped: true };
    if (this.activeSeats().length < 2) {
      this.state = TABLE_STATE.WAITING; // wait for players to trickle in
      return { waiting: true };
    }
    this.engine = null;
    this.scores = null;
    this.markedPairs = new Map();
    this.exchangeReport = null;
    this.dealNewGame();
    return { newHand: true };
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

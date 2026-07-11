// src/engine.js — Turn mechanics and game state (Rulebook §3, parts of §7)
// RO terms: șir = discard chain, a rupe șirul = break the chain,
//           tură = turn, rundă = round, etalare = meld

const {
  validateInitialMeld,
  validateFormation,
  validateRun,
  validateGroup,
} = require('./validator');

/**
 * Turn flow (§3):
 *  1. The FIRST player (15 tiles) starts by DISCARDING one tile.
 *     That first tile can never be taken and marks the start of the chain.
 *  2. Every other turn: draw → (optionally meld) → discard. Max 14 tiles
 *     in hand at the end of a turn (enforced naturally: +1 draw, −1 discard).
 *  3. Discards are laid in a chain, in player order.
 *  4. BEFORE melding: you may only draw from the stock.
 *  5. AFTER melding: draw from the stock OR take the last discarded tile
 *     ("break the chain") — but you must use it in a formation this turn.
 *  6. With 1–2 tiles in hand you may NOT break the chain (§7) and the
 *     "final tiles" announcement is automatic (online).
 *  7. Melding is allowed only after the first round is complete (§5).
 *  8. If the stock runs out with no closing, the game stops (§7).
 *
 * Closing (§7, minimal in this phase): a player who melds/uses all tiles
 * and discards their final tile (face down) closes the game. Trump-tile
 * pickup at closing and full scoring arrive in Phase 3.
 */

const PHASE = {
  AWAIT_DRAW: 'await_draw',     // player must draw (stock or chain)
  AWAIT_DISCARD: 'await_discard', // player may meld, then must discard
};

const STATUS = {
  ACTIVE: 'active',
  CLOSED: 'closed',                 // someone closed the game
  STOCK_EXHAUSTED: 'stock_exhausted', // tiles ran out, nobody closed
  ABANDONED: 'abandon_win',         // all but one player eliminated (disconnects)
};

class GameEngine {
  /**
   * @param {object} setup output of newGame() from setup.js
   *                       { players, stock, trump, doubleGame, options }
   */
  constructor(setup) {
    this.players = setup.players.map((p) => ({
      index: p.index,
      hand: p.hand.slice(),
      hasMelded: false,
      eliminated: false, // disconnect/abandon (table layer decides when)
    }));
    this.stock = setup.stock.slice();
    this.trump = setup.trump;
    this.doubleGame = setup.doubleGame;
    this.options = setup.options || {};

    this.table = [];          // melded formations: {owner, type, tiles, resolved}
    this.chain = [];          // discard chain: {playerIndex, tile, initial}
    this.currentPlayer = 0;   // first player (15 tiles) begins
    this.round = 1;           // increments when play returns to player 0
    this.status = STATUS.ACTIVE;
    this.winner = null;

    // First player's very first turn: discard only, no draw (§3 item 1)
    this.phase = PHASE.AWAIT_DISCARD;
    this.firstTurn = true;

    // Tiles that MUST be used in a formation this turn (chain break §3,
    // swapped joker §6, trump pickup §7). Map: tileId → reason.
    this.mustUseThisTurn = new Map();
    // Tile ids melded/attached during the current turn
    this.meldedThisTurn = new Set();

    // Phase 3 state
    this.pendingCut = null;         // provisional chain cut: {id, index, by}
    this.trumpTakenBy = null;        // §7: trump tile picked up at closing
    this.mustCloseThisTurn = false;  // set when the trump is taken
    this.boardClose = false;         // §7b: closed from the board
    this.closedWithJoker = false;    // §7: final tile was a joker → ×2
  }

  // ---------- helpers ----------

  player(index = this.currentPlayer) {
    return this.players[index];
  }

  requireActive() {
    if (this.status !== STATUS.ACTIVE) {
      throw new Error(`Game is over (${this.status})`);
    }
  }

  requireTurn(playerIndex) {
    if (playerIndex !== this.currentPlayer) {
      throw new Error(`Not player ${playerIndex}'s turn (current: ${this.currentPlayer})`);
    }
  }

  removeFromHand(player, tileIds) {
    const taken = [];
    for (const id of tileIds) {
      const i = player.hand.findIndex((t) => t.id === id);
      if (i === -1) throw new Error(`Tile ${id} is not in player ${player.index}'s hand`);
      taken.push(player.hand.splice(i, 1)[0]);
    }
    return taken;
  }

  /** Timeout recovery: drop this turn's obligations so auto-play can't crash. */
  clearTurnObligations() {
    this.mustUseThisTurn = new Map();
    this.mustCloseThisTurn = false;
  }

  /** Public snapshot for the current player's legal options. */
  legalActions(playerIndex = this.currentPlayer) {
    if (this.status !== STATUS.ACTIVE || playerIndex !== this.currentPlayer) return [];
    const p = this.player(playerIndex);
    const actions = [];
    if (this.phase === PHASE.AWAIT_DRAW) {
      actions.push('drawFromStock');
      if (this.canTakeFromChain(playerIndex)) actions.push('takeFromChain');
    } else {
      if (this.canMeld(playerIndex)) actions.push('meld');
      actions.push('discard');
    }
    return actions;
  }

  canTakeFromChain(playerIndex) {
    const p = this.player(playerIndex);
    if (this.chain.length === 0) return false;
    // ✅ RULES (refined 08.07.2026): the cut tile must go into a melded
    // formation (min 3 tiles) AND a closing tile must remain in hand —
    // so hand + tilesTaken must be at least 4. This replaces the old
    // blanket "no cuts at ≤2 tiles": with 2 tiles a DEEPER cut is fine.
    const viable = (i) => {
      const tailLen = this.chain.length - i - 1;
      if (p.hand.length < 3 && tailLen < 1) return false; // closing tile math
      return this.canFormWith(this.chain[i].tile, p.hand);
    };
    if (p.hasMelded) return this.chain.some((c, i) => !c.initial && viable(i));
    const last = this.chain.length - 1;
    return !this.chain[last].initial && viable(last);
  }

  canMeld(playerIndex) {
    if (this.firstTurn) return false;
    return this.round > 1; // §5: melding only after the first round is complete
  }

  /** ≤2 tiles in hand → automatic "final tiles" announcement (§7). */
  mustAnnounce(playerIndex) {
    return this.player(playerIndex).hand.length <= 2;
  }

  // ---------- actions ----------

  /** Draw the top tile from the stock. */
  drawFromStock(playerIndex) {
    this.requireActive();
    this.requireTurn(playerIndex);
    if (this.phase !== PHASE.AWAIT_DRAW) throw new Error('Cannot draw now');

    if (this.stock.length === 0) {
      this.status = STATUS.STOCK_EXHAUSTED; // §7: game stops, nobody closes
      return { gameOver: true, status: this.status };
    }
    const tile = this.stock.shift();
    this.player(playerIndex).hand.push(tile);
    this.phase = PHASE.AWAIT_DISCARD;
    return { tile };
  }

  /**
   * Can `cutTile` form at least one valid 3-tile formation using `pool`?
   * (necessary condition for a chain cut — confirmed 08.07.2026)
   */
  canFormWith(cutTile, pool) {
    const jokers = pool.filter((t) => t.isJoker).length;
    if (cutTile.isJoker) {
      const reals = pool.filter((t) => !t.isJoker);
      for (let i = 0; i < reals.length; i++) {
        for (let k = i + 1; k < reals.length; k++) {
          const a = reals[i], b = reals[k];
          if (a.number === b.number && a.color !== b.color) return true;
          if (a.color === b.color && a.number !== b.number && Math.abs(a.number - b.number) <= 2) return true;
          if (a.color === b.color && ((a.number === 1 && b.number >= 12) || (b.number === 1 && a.number >= 12))) return true;
        }
      }
      return false;
    }
    // GROUP: cut + 2 same-number tiles of other colors (max 1 joker)
    const sameNum = pool.filter((t) => !t.isJoker && t.number === cutTile.number && t.color !== cutTile.color);
    const distinct = new Set(sameNum.map((t) => t.color)).size;
    if (distinct >= 2) return true;
    if (distinct === 1 && jokers >= 1) return true;
    // RUN: a 3-window of the cut's color containing its value (1 may be 1 or 14)
    const vals = new Set(pool.filter((t) => !t.isJoker && t.color === cutTile.color).map((t) => t.number));
    const has = (v) => v >= 1 && v <= 14 && vals.has(v === 14 ? 1 : v);
    const cutVals = cutTile.number === 1 ? [1, 14] : [cutTile.number];
    for (const cv of cutVals) {
      for (let start = cv - 2; start <= cv; start++) {
        if (start < 1 || start + 2 > 14) continue;
        let missing = 0;
        for (let v = start; v < start + 3; v++) {
          if (v === cv) continue;
          if (!has(v)) missing++;
        }
        if (missing <= Math.min(jokers, 1)) return true;
      }
    }
    return false;
  }

  /**
   * Break the chain (✅ rules confirmed 07.07.2026):
   * - you may take ANY chain tile except the game's first one
   * - the taken tile PLUS everything discarded after it comes to you
   * - only the taken tile must be melded in a formation this same turn;
   *   the tail tiles are simply yours (your risk — they count against you
   *   if someone closes while they sit in your hand)
   * - no hand-size cap applies to chain takes
   * @param {number} [chainIndex] position in the chain; default = last tile
   */
  takeFromChain(playerIndex, chainIndex = this.chain.length - 1) {
    this.requireActive();
    this.requireTurn(playerIndex);
    if (this.phase !== PHASE.AWAIT_DRAW) throw new Error('Cannot take from the chain now');

    const p = this.player(playerIndex);
    const item = this.chain[chainIndex];
    if (!item) throw new Error('No such tile in the chain');
    if (item.initial) throw new Error('The first discarded tile can never be taken (§3)');
    if (!p.hasMelded && chainIndex !== this.chain.length - 1) {
      throw new Error('Before melding you may take only the LAST discarded tile — and must meld with it now (§3)');
    }
    const tailLen = this.chain.length - chainIndex - 1;
    if (p.hand.length < 3 && tailLen < 1) {
      throw new Error('Taking here would leave you without a closing tile (§7)');
    }
    if (!this.canFormWith(item.tile, p.hand)) {
      throw new Error('No valid formation is possible with that tile — the cut is not allowed (§3)');
    }

    // ✅ FINAL RULE 09.07.2026 — the cut is PROVISIONAL:
    //  1. only the cut tile comes to your hand now
    //  2. melding a valid formation WITH it unlocks the whole tail
    //  3. if it never enters a formation, it returns where it came from
    //     and you must draw from the stock
    this.chain.splice(chainIndex, 1);
    p.hand.push(item.tile);
    this.pendingCut = { id: item.tile.id, index: chainIndex, by: item.playerIndex };
    this.mustUseThisTurn.set(item.tile.id, {
      reason: 'chain', index: chainIndex, by: item.playerIndex,
    });
    this.phase = PHASE.AWAIT_DISCARD;
    return { tile: item.tile, tailWaiting: tailLen };
  }

  /** The cut tile just entered a formation → the tail is yours. */
  maybeGrantTail(p) {
    if (!this.pendingCut) return 0;
    if (!this.meldedThisTurn.has(this.pendingCut.id)) return 0;
    const tail = this.chain.splice(this.pendingCut.index);
    for (const c of tail) p.hand.push(c.tile);
    this.pendingCut = null;
    return tail.length;
  }

  /**
   * ✅ 09.07.2026: a taken tile that does NOT end up in a formation goes
   * BACK where it came from — and the player must draw from the stock.
   * Used both by the player (change of mind) and by the turn timeout.
   */
  returnObligations(playerIndex) {
    const p = this.player(playerIndex);
    let mustDrawAgain = false;
    for (const [id, ob] of this.mustUseThisTurn) {
      if (this.meldedThisTurn.has(id)) continue;
      const i = p.hand.findIndex((t) => t.id === id);
      if (i === -1) continue;
      const [tile] = p.hand.splice(i, 1);
      if (ob.reason === 'chain') {
        const at = Math.min(ob.index, this.chain.length);
        this.chain.splice(at, 0, { playerIndex: ob.by, tile, initial: false });
        this.pendingCut = null;
        mustDrawAgain = true;
      } else if (ob.reason === 'trump') {
        this.trumpTakenBy = null; // back on its pile, still only takeable at closing
        if (ob.asDraw) mustDrawAgain = true;
      }
      // a swapped joker stays in hand — the swap itself already happened
    }
    this.mustUseThisTurn = new Map();
    this.mustCloseThisTurn = false;
    if (mustDrawAgain) this.phase = PHASE.AWAIT_DRAW;
    return { returned: true, mustDraw: mustDrawAgain };
  }

  /**
   * Meld one or more formations. tileIdGroups = array of arrays of tile ids,
   * each inner array IN PLACEMENT ORDER.
   * First meld of a player must pass the initial-meld rules (≥45 + a run).
   */
  meld(playerIndex, tileIdGroups) {
    this.requireActive();
    this.requireTurn(playerIndex);
    if (this.phase !== PHASE.AWAIT_DISCARD) throw new Error('Draw first, then meld');
    if (!this.canMeld(playerIndex)) {
      throw new Error('Melding is allowed only after the first round (§5)');
    }

    const p = this.player(playerIndex);

    // §7: you close by DISCARDING your final tile face down — so a meld
    // may never empty the hand; one closing tile must always remain
    const meldCount = tileIdGroups.reduce((n, g) => n + g.length, 0);
    const usesCut = this.pendingCut && tileIdGroups.some((g) => g.includes(this.pendingCut.id));
    const tailLen = this.pendingCut ? this.chain.length - this.pendingCut.index : 0;
    if (meldCount >= p.hand.length && !(usesCut && tailLen >= 1)) {
      throw new Error('You must keep one tile in hand to close with (§7)');
    }

    // Resolve ids → tiles without removing yet (validate first)
    const groups = tileIdGroups.map((ids) =>
      ids.map((id) => {
        const tile = p.hand.find((t) => t.id === id);
        if (!tile) throw new Error(`Tile ${id} is not in player ${playerIndex}'s hand`);
        return tile;
      })
    );

    let validated;
    if (!p.hasMelded) {
      const result = validateInitialMeld(groups);
      if (!result.valid) throw new Error(`Initial meld rejected: ${result.reason}`);
      validated = result.formations;
    } else {
      validated = groups.map((g) => {
        const v = validateFormation(g);
        if (!v.valid) throw new Error(`Invalid formation: ${v.reason}`);
        return v;
      });
    }

    // Commit: remove tiles from hand, place formations on the table
    for (let g = 0; g < tileIdGroups.length; g++) {
      const tiles = this.removeFromHand(p, tileIdGroups[g]);
      const contributions = {};
      for (const tile of tiles) contributions[tile.id] = playerIndex; // §8 scoring
      this.table.push({
        owner: playerIndex,
        type: validated[g].type,
        tiles,
        resolved: validated[g].resolved,
        contributions,
      });
      for (const tile of tiles) this.meldedThisTurn.add(tile.id);
    }
    p.hasMelded = true;
    const tailGranted = this.maybeGrantTail(p);
    return { formations: validated.length, tailGranted };
  }

  /** Discard a tile and end the turn. Discarding your last tile closes the game. */
  discard(playerIndex, tileId) {
    this.requireActive();
    this.requireTurn(playerIndex);
    if (this.phase !== PHASE.AWAIT_DISCARD) throw new Error('Draw first');

    // Obligation contract (§3 chain, §6 joker, §7 trump):
    // obligated tiles cannot be discarded and must be used in a formation
    if (this.mustUseThisTurn.has(tileId)) {
      throw new Error('This tile cannot be discarded — it must be melded (used in a formation) this turn');
    }
    for (const [id] of this.mustUseThisTurn) {
      if (!this.meldedThisTurn.has(id)) {
        throw new Error('A tile you took must be used in a formation this turn (§3/§6/§7)');
      }
    }

    const p = this.player(playerIndex);
    const willClose = p.hand.length === 1;
    if (this.mustCloseThisTurn && !willClose) {
      throw new Error('You took the trump tile — you must close the game this turn (§7)');
    }

    const [tile] = this.removeFromHand(p, [tileId]);
    this.chain.push({
      playerIndex,
      tile,
      initial: this.firstTurn, // the very first discard is untouchable forever
    });

    // Closing (§7): last tile discarded face down after having melded
    if (p.hand.length === 0 && p.hasMelded) {
      this.status = STATUS.CLOSED;
      this.winner = playerIndex;
      this.closedWithJoker = tile.isJoker; // §7: closing with a joker → ×2
      return { gameOver: true, status: this.status, winner: playerIndex };
    }

    // Turn bookkeeping
    this.firstTurn = false;
    this.pendingCut = null;
    this.mustUseThisTurn = new Map();
    this.meldedThisTurn = new Set();
    this.advanceTurn(playerIndex);

    return {
      nextPlayer: this.currentPlayer,
      round: this.round,
      announce: this.mustAnnounce(playerIndex) ? playerIndex : null, // §7 auto-announce
    };
  }

  /** Move to the next non-eliminated player; wrap = new round. */
  advanceTurn(fromIndex) {
    let next = fromIndex;
    for (let i = 0; i < this.players.length; i++) {
      next = (next + 1) % this.players.length;
      if (!this.players[next].eliminated) break;
    }
    if (next <= fromIndex) this.round += 1; // wrapped around the table
    this.currentPlayer = next;
    this.phase = PHASE.AWAIT_DRAW;
  }

  /**
   * Eliminate a player (disconnect past the grace period — table layer).
   * Their tiles stay dead (not returned to the stock). If a single active
   * player remains, they win by abandonment.
   */
  eliminate(playerIndex) {
    this.requireActive();
    const p = this.player(playerIndex);
    if (p.eliminated) return { alreadyEliminated: true };
    p.eliminated = true;

    const active = this.players.filter((x) => !x.eliminated);
    if (active.length === 1) {
      this.status = STATUS.ABANDONED;
      this.winner = active[0].index;
      return { gameOver: true, status: this.status, winner: this.winner };
    }

    // If it was their turn, hand play to the next active player
    if (this.currentPlayer === playerIndex) {
      this.mustUseThisTurn = new Map();
      this.meldedThisTurn = new Set();
      this.mustCloseThisTurn = false;
      this.advanceTurn(playerIndex);
    }
    return { eliminated: playerIndex };
  }

  // ---------- Phase 3 actions: attaching, jokers, trump, board close ----------

  /**
   * Attach one tile to a formation on the table (§6). Own meld required.
   * position: 'start' | 'end' (runs only; ignored for groups).
   *
   * Special case (§6): attaching to a 4-tile GROUP that contains a joker,
   * with the tile the joker stands for → the tile replaces the joker and
   * the attacher takes the joker (must use it this turn, own formations only).
   */
  attach(playerIndex, formationIndex, tileId, position = 'end') {
    this.requireActive();
    this.requireTurn(playerIndex);
    if (this.phase !== PHASE.AWAIT_DISCARD) throw new Error('Draw first, then attach');
    const p = this.player(playerIndex);
    if (!p.hasMelded) throw new Error('You may attach only after your own meld (§6)');

    const f = this.table[formationIndex];
    if (!f) throw new Error(`Formation ${formationIndex} does not exist`);

    const tile = p.hand.find((x) => x.id === tileId);
    if (!tile) throw new Error(`Tile ${tileId} is not in player ${playerIndex}'s hand`);
    if (p.hand.length <= 1) {
      throw new Error('You must keep one tile in hand to close with (§7)');
    }

    // §6: a joker cannot be attached to other players' formations
    if (tile.isJoker && f.owner !== playerIndex) {
      throw new Error("A joker cannot be attached to another player's formation (§6)");
    }

    if (f.type === 'group') {
      const jokerInGroup = f.tiles.find((x) => x.isJoker);
      if (jokerInGroup && f.tiles.length === 4) {
        // joker identity is now unique → this attach is the §6 joker swap
        return this.swapJoker(playerIndex, formationIndex, tileId);
      }
      const candidate = [...f.tiles, tile];
      const v = validateGroup(candidate);
      if (!v.valid) throw new Error(`Attach rejected: ${v.reason}`);
      this.commitAttach(p, f, tile, candidate, v, playerIndex);
      return { attached: tile.id, formation: formationIndex };
    }

    // run
    const candidate = position === 'start' ? [tile, ...f.tiles] : [...f.tiles, tile];
    const v = validateRun(candidate);
    if (!v.valid) throw new Error(`Attach rejected: ${v.reason}`);
    this.commitAttach(p, f, tile, candidate, v, playerIndex);
    return { attached: tile.id, formation: formationIndex };
  }

  commitAttach(p, f, tile, newTiles, validated, playerIndex) {
    this.removeFromHand(p, [tile.id]);
    f.tiles = newTiles;
    f.resolved = validated.resolved;
    f.contributions[tile.id] = playerIndex; // §6/§8: attached points go to the attacher
    this.meldedThisTurn.add(tile.id);
    this.maybeGrantTail(p); // attaching the cut tile also unlocks the tail
  }

  /**
   * Replace a melded joker with the real tile it stands for and take the
   * joker (§6). The joker must be used in a formation this same turn and
   * only in the taker's own formations / new formations.
   * For a group of 3 with a joker, the identity is ambiguous → the swap is
   * only possible once the 4th color narrows it (see attach()).
   */
  swapJoker(playerIndex, formationIndex, tileId) {
    this.requireActive();
    this.requireTurn(playerIndex);
    if (this.phase !== PHASE.AWAIT_DISCARD) throw new Error('Draw first');
    const p = this.player(playerIndex);
    if (!p.hasMelded) throw new Error('You may interact with the table only after melding (§6)');

    const f = this.table[formationIndex];
    if (!f) throw new Error(`Formation ${formationIndex} does not exist`);
    const jokerPos = f.tiles.findIndex((x) => x.isJoker);
    if (jokerPos === -1) throw new Error('This formation has no joker');

    const tile = p.hand.find((x) => x.id === tileId);
    if (!tile) throw new Error(`Tile ${tileId} is not in player ${playerIndex}'s hand`);

    // What does the joker stand for?
    const stands = f.resolved[jokerPos];
    if (f.type === 'group') {
      if (f.tiles.length < 4) {
        throw new Error('In a group of 3 the joker can be taken only after both missing tiles are attached (§6)');
      }
      const usedColors = f.tiles.filter((x) => !x.isJoker).map((x) => x.color);
      const missing = ['red', 'yellow', 'blue', 'black'].find((c) => !usedColors.includes(c));
      if (tile.number !== stands.number || tile.color !== missing) {
        throw new Error(`The joker stands for ${stands.number} ${missing} — you must provide that tile`);
      }
    } else {
      if (tile.number !== stands.number || tile.color !== stands.color) {
        throw new Error(`The joker stands for ${stands.number} ${stands.color} — you must provide that tile`);
      }
    }

    // Commit the swap
    this.removeFromHand(p, [tile.id]);
    const joker = f.tiles[jokerPos];
    f.tiles[jokerPos] = tile;
    delete f.contributions[joker.id];
    f.contributions[tile.id] = playerIndex;
    // re-validate to refresh resolved
    const v = f.type === 'group' ? validateGroup(f.tiles) : validateRun(f.tiles);
    f.resolved = v.resolved;

    p.hand.push(joker);
    this.mustUseThisTurn.set(joker.id, { reason: 'joker' }); // §6: immediate use required
    this.meldedThisTurn.add(tile.id);
    return { joker: joker.id, replacedWith: tile.id };
  }

  /**
   * Take the trump tile (§7): allowed ONLY when closing — the trump must be
   * used in a formation and the game must be closed in the same turn.
   */
  takeTrump(playerIndex) {
    this.requireActive();
    this.requireTurn(playerIndex);
    // ✅ 08.07.2026: taking the trump may REPLACE your draw — with 3 tiles
    // you take it instead of drawing, meld with it, and close
    if (this.phase !== PHASE.AWAIT_DISCARD && this.phase !== PHASE.AWAIT_DRAW) {
      throw new Error('Not your moment to take the trump');
    }
    if (this.trumpTakenBy !== null) throw new Error('The trump tile is no longer available');
    const p = this.player(playerIndex);
    if (!p.hasMelded) throw new Error('You may take the trump only after melding (§7)');

    const asDraw = this.phase === PHASE.AWAIT_DRAW;
    p.hand.push(this.trump.tile);
    this.trumpTakenBy = playerIndex;
    this.mustUseThisTurn.set(this.trump.tile.id, { reason: 'trump', asDraw });
    this.mustCloseThisTurn = true;
    this.phase = PHASE.AWAIT_DISCARD; // counts as the draw
    return { tile: this.trump.tile };
  }

  /**
   * Close from the board (§7b) — DIFFERENTIATOR. The player never melded;
   * all hand tiles form valid formations (min 1 run AND 1 group) + one
   * closing tile. Fixed 400-point bonus replaces normal scoring.
   * No announcement — revealed only now.
   */
  closeFromBoard(playerIndex, tileIdGroups, closingTileId) {
    this.requireActive();
    this.requireTurn(playerIndex);
    if (this.phase !== PHASE.AWAIT_DISCARD) throw new Error('Draw first');
    const p = this.player(playerIndex);
    if (p.hasMelded) throw new Error('Board closing is only for players who never melded (§7b)');

    // Coverage check: groups + closing tile must equal the whole hand exactly
    const usedIds = tileIdGroups.flat();
    const allIds = new Set([...usedIds, closingTileId]);
    if (usedIds.length + 1 !== p.hand.length || allIds.size !== p.hand.length) {
      throw new Error('Board closing must use every tile in hand exactly once (§7b)');
    }
    for (const id of allIds) {
      if (!p.hand.some((x) => x.id === id)) {
        throw new Error(`Tile ${id} is not in player ${playerIndex}'s hand`);
      }
    }

    // Validate formations: classic board = min 1 run AND min 1 group (§7b)
    const groups = tileIdGroups.map((ids) => ids.map((id) => p.hand.find((x) => x.id === id)));
    const validated = groups.map((g) => {
      const v = validateFormation(g);
      if (!v.valid) throw new Error(`Board rejected: ${v.reason}`);
      return v;
    });
    if (!validated.some((v) => v.type === 'run') || !validated.some((v) => v.type === 'group')) {
      throw new Error('Classic board closing requires at least one run AND one group (§7b)');
    }

    // Commit: reveal the board, close the game
    for (let g = 0; g < tileIdGroups.length; g++) {
      const tiles = this.removeFromHand(p, tileIdGroups[g]);
      const contributions = {};
      for (const tile of tiles) contributions[tile.id] = playerIndex;
      this.table.push({
        owner: playerIndex,
        type: validated[g].type,
        tiles,
        resolved: validated[g].resolved,
        contributions,
      });
    }
    const [closing] = this.removeFromHand(p, [closingTileId]);
    this.chain.push({ playerIndex, tile: closing, initial: false });

    this.status = STATUS.CLOSED;
    this.winner = playerIndex;
    this.boardClose = true;
    this.closedWithJoker = closing.isJoker;
    return { gameOver: true, status: this.status, winner: playerIndex, boardClose: true };
  }
}

module.exports = { GameEngine, PHASE, STATUS };

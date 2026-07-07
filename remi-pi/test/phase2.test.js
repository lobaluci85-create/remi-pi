// test/phase2.test.js — Turn mechanics tests (§3, §5 timing, §7 basics)

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTile } = require('../src/tiles');
const { newGame } = require('../src/setup');
const { GameEngine, PHASE, STATUS } = require('../src/engine');

const t = (number, color, copy = 1) => createTile(number, color, copy);

function seededRng(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** Build an engine with hand-crafted state for precise scenarios. */
function craftedEngine({ hands, stock = [], playerCount = hands.length }) {
  const setup = {
    players: hands.map((hand, index) => ({ index, hand })),
    stock,
    trump: { tile: t(6, 'yellow'), pileIndex: 5, eightTilePileIndex: 6 },
    doubleGame: false,
    options: {},
  };
  return new GameEngine(setup);
}

/** Advance past the first player's opening discard. */
function openGame(engine, discardId) {
  engine.discard(0, discardId);
}

// ============ First turn (§3 item 1) ============

test('first player starts by discarding only — no draw allowed', () => {
  const game = newGame(2, seededRng(1));
  const engine = new GameEngine(game);

  assert.equal(engine.phase, PHASE.AWAIT_DISCARD);
  assert.throws(() => engine.drawFromStock(0), /Cannot draw/);

  const tileId = engine.player(0).hand[0].id;
  const result = engine.discard(0, tileId);
  assert.equal(engine.player(0).hand.length, 14);
  assert.equal(result.nextPlayer, 1);
  assert.equal(engine.chain.length, 1);
  assert.equal(engine.chain[0].initial, true);
});

test('the very first discarded tile can never be taken', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'), t(9, 'black')],
      [t(7, 'blue'), t(8, 'blue'), t(9, 'blue'), t(10, 'blue')],
    ],
    stock: [t(11, 'black'), t(12, 'black')],
  });
  engine.player(1).hasMelded = true; // even a melded player cannot take it

  openGame(engine, engine.player(0).hand[0].id);

  assert.equal(engine.canTakeFromChain(1), false);
  assert.throws(() => engine.takeFromChain(1), /first discarded tile/);
  // but drawing from stock works
  engine.drawFromStock(1);
  assert.equal(engine.player(1).hand.length, 5);
});

// ============ Turn order and flow ============

test('turns rotate in order and rounds increment', () => {
  const game = newGame(3, seededRng(2));
  const engine = new GameEngine(game);

  assert.equal(engine.round, 1);
  engine.discard(0, engine.player(0).hand[0].id);
  assert.equal(engine.currentPlayer, 1);

  engine.drawFromStock(1);
  engine.discard(1, engine.player(1).hand[0].id);
  assert.equal(engine.currentPlayer, 2);

  engine.drawFromStock(2);
  engine.discard(2, engine.player(2).hand[0].id);
  assert.equal(engine.currentPlayer, 0);
  assert.equal(engine.round, 2); // back to player 0 → round 2
});

test('acting out of turn is rejected', () => {
  const game = newGame(2, seededRng(3));
  const engine = new GameEngine(game);
  assert.throws(() => engine.discard(1, engine.player(1).hand[0].id), /Not player 1's turn/);
});

test('hand is max 14 at the end of a normal turn (draw 1, discard 1)', () => {
  const game = newGame(2, seededRng(4));
  const engine = new GameEngine(game);
  engine.discard(0, engine.player(0).hand[0].id); // 15 → 14

  engine.drawFromStock(1);                         // 14 → 15 during the turn
  assert.equal(engine.player(1).hand.length, 15);
  engine.discard(1, engine.player(1).hand[0].id);  // 15 → 14 at the end
  assert.equal(engine.player(1).hand.length, 14);
});

// ============ Meld timing (§5) ============

test('melding is forbidden during round 1, allowed from round 2', () => {
  const engine = craftedEngine({
    hands: [
      // player 0: a 45+ meld ready (11-12-13 run = 30 + group of 10s = 30)
      [t(11, 'red'), t(12, 'red'), t(13, 'red'),
       t(10, 'blue'), t(10, 'yellow'), t(10, 'black'), t(2, 'red')],
      [t(3, 'blue'), t(4, 'blue'), t(5, 'blue'), t(6, 'black')],
    ],
    stock: [t(7, 'black'), t(8, 'black'), t(9, 'black'), t(2, 'yellow')],
  });

  // Round 1: player 0 opening discard
  engine.discard(0, t(2, 'red').id);
  // Round 1: player 1 draw + discard — melding must be rejected
  engine.drawFromStock(1);
  assert.equal(engine.canMeld(1), false);
  assert.throws(
    () => engine.meld(1, [[t(3, 'blue').id, t(4, 'blue').id, t(5, 'blue').id]]),
    /after the first round/
  );
  engine.discard(1, t(6, 'black').id);

  // Round 2: player 0 may now meld
  assert.equal(engine.round, 2);
  engine.drawFromStock(0);
  assert.equal(engine.canMeld(0), true);
  const result = engine.meld(0, [
    [t(11, 'red').id, t(12, 'red').id, t(13, 'red').id],
    [t(10, 'blue').id, t(10, 'yellow').id, t(10, 'black').id],
  ]);
  assert.equal(result.formations, 2);
  assert.equal(engine.player(0).hasMelded, true);
  assert.equal(engine.table.length, 2);
});

test('first meld under 45 or without a run is rejected by the engine', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'), t(9, 'black'), t(2, 'blue')],
      [t(7, 'blue'), t(8, 'blue'), t(9, 'blue'), t(3, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'black'), t(2, 'yellow')],
  });
  engine.discard(0, t(2, 'blue').id);
  engine.drawFromStock(1);
  engine.discard(1, t(3, 'black').id);

  engine.drawFromStock(0);
  // 4-5-6 run = only 15 points → rejected
  assert.throws(
    () => engine.meld(0, [[t(4, 'red').id, t(5, 'red').id, t(6, 'red').id]]),
    /Initial meld rejected/
  );
  // hand untouched after the failed meld
  assert.equal(engine.player(0).hand.length, 5);
});

// ============ Chain rules (§3 items 4–5) ============

test('before melding you may only draw from the stock', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'), t(9, 'black')],
      [t(7, 'blue'), t(8, 'blue'), t(9, 'blue'), t(10, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'yellow')],
  });
  engine.discard(0, t(9, 'black').id);
  engine.drawFromStock(1);
  engine.discard(1, t(10, 'black').id); // a takeable (non-initial) tile in the chain

  // player 0 has NOT melded → cannot take from chain
  assert.equal(engine.canTakeFromChain(0), false);
  assert.throws(() => engine.takeFromChain(0), /only after melding/);
});

test('after melding you may break the chain, but the tile must be melded this turn', () => {
  const engine = craftedEngine({
    hands: [
      // player 0 will meld in round 2, then in round 3 break the chain
      [t(11, 'red'), t(12, 'red'), t(13, 'red'),
       t(10, 'blue'), t(10, 'yellow'), t(10, 'black'),
       t(7, 'red'), t(8, 'red'), t(2, 'red'), t(3, 'yellow'), t(5, 'black')],
      [t(9, 'red', 2), t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(2, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'yellow'), t(2, 'yellow', 2), t(3, 'black')],
  });

  // Round 1
  engine.discard(0, t(3, 'yellow').id);
  engine.drawFromStock(1);
  engine.discard(1, t(2, 'black').id);

  // Round 2: player 0 melds 60 points
  engine.drawFromStock(0);
  engine.meld(0, [
    [t(11, 'red').id, t(12, 'red').id, t(13, 'red').id],
    [t(10, 'blue').id, t(10, 'yellow').id, t(10, 'black').id],
  ]);
  engine.discard(0, t(2, 'red').id);

  // player 1 discards 9 red — exactly what player 0 needs for 7-8-9
  engine.drawFromStock(1);
  engine.discard(1, t(9, 'red', 2).id);

  // Round 3: player 0 breaks the chain
  assert.equal(engine.canTakeFromChain(0), true);
  const taken = engine.takeFromChain(0);
  assert.equal(taken.tile.number, 9);

  // discarding the taken tile directly is forbidden
  assert.throws(() => engine.discard(0, taken.tile.id), /must be melded/);
  // discarding anything else before melding the taken tile is forbidden too
  const beforeMeldId = engine.player(0).hand.find(
    (x) => x.id !== taken.tile.id && x.number !== 7 && x.number !== 8
  ).id;
  assert.throws(() => engine.discard(0, beforeMeldId), /must be used in a formation/);

  // melding 7-8-9 with the taken tile satisfies the contract
  engine.meld(0, [[t(7, 'red').id, t(8, 'red').id, taken.tile.id]]);
  const safeId = engine.player(0).hand[0].id;
  const result = engine.discard(0, safeId);
  assert.equal(result.nextPlayer, 1);
});

test('with 1–2 tiles in hand the chain cannot be broken (§7)', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red')],           // 2 tiles — must draw from stock
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(9, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'yellow')],
  });
  engine.player(0).hasMelded = true;
  engine.firstTurn = false;
  engine.phase = PHASE.AWAIT_DRAW;
  engine.chain = [
    { playerIndex: 1, tile: t(9, 'red', 2), initial: false },
  ];

  assert.equal(engine.canTakeFromChain(0), false);
  assert.throws(() => engine.takeFromChain(0), /must draw from the stock/);
});

test('auto-announce fires when a player ends a turn with ≤2 tiles (§7)', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(9, 'red')],
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(9, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black')],
  });
  const result = engine.discard(0, t(9, 'red').id); // ends with 2 tiles
  assert.equal(result.announce, 0);
});

// ============ Closing and stock exhaustion (§7 minimal) ============

test('discarding the final tile after melding closes the game', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(9, 'red'), t(2, 'black')],
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(9, 'black')],
    ],
    stock: [t(11, 'red'), t(12, 'black'), t(13, 'yellow'), t(10, 'red')],
  });
  // Round 1
  engine.discard(0, t(2, 'black').id);
  engine.drawFromStock(1);
  engine.discard(1, t(9, 'black').id);

  // Round 2: player 0 draws → melds the run → closes with the drawn tile
  const drawn = engine.drawFromStock(0);
  engine.player(0).hasMelded = true; // simulate prior meld so a small meld is allowed
  engine.meld(0, [[t(7, 'red').id, t(8, 'red').id, t(9, 'red').id]]);

  const result = engine.discard(0, drawn.tile.id); // hand empty → closed
  assert.equal(result.gameOver, true);
  assert.equal(result.status, STATUS.CLOSED);
  assert.equal(result.winner, 0);
  assert.equal(engine.status, STATUS.CLOSED);
  // no further actions accepted
  assert.throws(() => engine.drawFromStock(1), /Game is over/);
});

test('drawing from an empty stock ends the game with no winner (§7)', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(9, 'red')],
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue')],
    ],
    stock: [], // empty from the start
  });
  engine.discard(0, t(9, 'red').id);
  const result = engine.drawFromStock(1);
  assert.equal(result.gameOver, true);
  assert.equal(result.status, STATUS.STOCK_EXHAUSTED);
  assert.equal(engine.winner, null);
});

// ============ Integrity across a full simulated game ============

test('INTEGRITY: a random 4-player game keeps all 106 tiles accounted for', () => {
  const game = newGame(4, seededRng(7));
  const engine = new GameEngine(game);

  // play up to 60 half-random turns: draw from stock, discard first tile
  engine.discard(0, engine.player(0).hand[0].id);
  for (let i = 0; i < 60 && engine.status === STATUS.ACTIVE; i++) {
    const p = engine.currentPlayer;
    const r = engine.drawFromStock(p);
    if (r.gameOver) break;
    engine.discard(p, engine.player(p).hand[0].id);
  }

  const all = [
    ...engine.players.flatMap((p) => p.hand),
    ...engine.stock,
    ...engine.chain.map((c) => c.tile),
    ...engine.table.flatMap((f) => f.tiles),
    engine.trump.tile,
  ];
  assert.equal(all.length, 106);
  assert.equal(new Set(all.map((x) => x.id)).size, 106);
});

// ===== Rule corrected 07.07.2026: take ANY chain tile except the first =====

test('CORRECTED RULE: any chain tile can be taken, not only the last', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(11, 'black'), t(12, 'black'), t(13, 'black'), t(3, 'yellow'),
       t(2, 'red')],
      [t(9, 'red', 2), t(4, 'blue'), t(5, 'blue'), t(2, 'black')],
    ],
    stock: [t(13, 'yellow'), t(2, 'yellow', 2), t(6, 'black'), t(10, 'black')],
  });
  engine.player(0).hasMelded = true;

  // Round 1: opening discard + opponent turn → chain: [initial 3y, 9r]
  engine.discard(0, t(3, 'yellow').id);
  engine.drawFromStock(1);
  engine.discard(1, t(9, 'red', 2).id);

  // Round 2: player 0 takes 9r (position 1), melds 7-8-9, discards
  const taken = engine.takeFromChain(0, 1);
  assert.equal(taken.tile.number, 9);
  assert.equal(engine.chain.length, 1); // only the locked initial tile remains
  engine.meld(0, [[t(7, 'red').id, t(8, 'red').id, taken.tile.id]]);
  engine.discard(0, t(11, 'black').id); // 11b goes into the chain — will be cut back in round 3

  // opponent turn adds to the chain again
  engine.drawFromStock(1);
  engine.discard(1, t(2, 'black').id);

  // Round 3: player 0 cuts a MIDDLE tile (11 black at position 1 of 3):
  // the cut tile AND everything after it come to the player
  assert.equal(engine.chain.length, 3);
  const handBefore = engine.player(0).hand.length;
  const mid = engine.takeFromChain(0, 1);
  assert.equal(mid.tile.number, 11);
  assert.equal(mid.tail.length, 1);              // the 2-black tail tile
  assert.equal(engine.player(0).hand.length, handBefore + 2);
  assert.equal(engine.chain.length, 1);          // only the locked first tile stays
  assert.equal(engine.chain[0].initial, true);

  // the CUT tile (11b) must be melded — 11-12-13 black satisfies the contract
  engine.meld(0, [[t(11, 'black').id, t(12, 'black').id, t(13, 'black').id]]);
  const end = engine.discard(0, t(2, 'red').id);
  assert.equal(end.nextPlayer, 1);
});

test('CORRECTED RULE: the initial tile stays locked at any position', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(9, 'red'), t(3, 'yellow')],
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(2, 'black')],
    ],
    stock: [t(13, 'yellow'), t(2, 'yellow', 2)],
  });
  engine.player(0).hasMelded = true;
  engine.discard(0, t(3, 'yellow').id);
  engine.drawFromStock(1);
  engine.discard(1, t(2, 'black').id);

  // position 0 = the game's first tile → forbidden even though others exist
  assert.throws(() => engine.takeFromChain(0, 0), /first discarded tile/);
  // position 1 works
  const r = engine.takeFromChain(0, 1);
  assert.equal(r.tile.number, 2);
});
// ============ First turn (§3 item 1) ============

test('first player starts by discarding only — no draw allowed', () => {
  const game = newGame(2, seededRng(1));
  const engine = new GameEngine(game);

  assert.equal(engine.phase, PHASE.AWAIT_DISCARD);
  assert.throws(() => engine.drawFromStock(0), /Cannot draw/);

  const tileId = engine.player(0).hand[0].id;
  const result = engine.discard(0, tileId);
  assert.equal(engine.player(0).hand.length, 14);
  assert.equal(result.nextPlayer, 1);
  assert.equal(engine.chain.length, 1);
  assert.equal(engine.chain[0].initial, true);
});

test('the very first discarded tile can never be taken', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'), t(9, 'black')],
      [t(7, 'blue'), t(8, 'blue'), t(9, 'blue'), t(10, 'blue')],
    ],
    stock: [t(11, 'black'), t(12, 'black')],
  });
  engine.player(1).hasMelded = true; // even a melded player cannot take it

  openGame(engine, engine.player(0).hand[0].id);

  assert.equal(engine.canTakeFromChain(1), false);
  assert.throws(() => engine.takeFromChain(1), /first discarded tile/);
  // but drawing from stock works
  engine.drawFromStock(1);
  assert.equal(engine.player(1).hand.length, 5);
});

// ============ Turn order and flow ============

test('turns rotate in order and rounds increment', () => {
  const game = newGame(3, seededRng(2));
  const engine = new GameEngine(game);

  assert.equal(engine.round, 1);
  engine.discard(0, engine.player(0).hand[0].id);
  assert.equal(engine.currentPlayer, 1);

  engine.drawFromStock(1);
  engine.discard(1, engine.player(1).hand[0].id);
  assert.equal(engine.currentPlayer, 2);

  engine.drawFromStock(2);
  engine.discard(2, engine.player(2).hand[0].id);
  assert.equal(engine.currentPlayer, 0);
  assert.equal(engine.round, 2); // back to player 0 → round 2
});

test('acting out of turn is rejected', () => {
  const game = newGame(2, seededRng(3));
  const engine = new GameEngine(game);
  assert.throws(() => engine.discard(1, engine.player(1).hand[0].id), /Not player 1's turn/);
});

test('hand is max 14 at the end of a normal turn (draw 1, discard 1)', () => {
  const game = newGame(2, seededRng(4));
  const engine = new GameEngine(game);
  engine.discard(0, engine.player(0).hand[0].id); // 15 → 14

  engine.drawFromStock(1);                         // 14 → 15 during the turn
  assert.equal(engine.player(1).hand.length, 15);
  engine.discard(1, engine.player(1).hand[0].id);  // 15 → 14 at the end
  assert.equal(engine.player(1).hand.length, 14);
});

// ============ Meld timing (§5) ============

test('melding is forbidden during round 1, allowed from round 2', () => {
  const engine = craftedEngine({
    hands: [
      // player 0: a 45+ meld ready (11-12-13 run = 30 + group of 10s = 30)
      [t(11, 'red'), t(12, 'red'), t(13, 'red'),
       t(10, 'blue'), t(10, 'yellow'), t(10, 'black'), t(2, 'red')],
      [t(3, 'blue'), t(4, 'blue'), t(5, 'blue'), t(6, 'black')],
    ],
    stock: [t(7, 'black'), t(8, 'black'), t(9, 'black'), t(2, 'yellow')],
  });

  // Round 1: player 0 opening discard
  engine.discard(0, t(2, 'red').id);
  // Round 1: player 1 draw + discard — melding must be rejected
  engine.drawFromStock(1);
  assert.equal(engine.canMeld(1), false);
  assert.throws(
    () => engine.meld(1, [[t(3, 'blue').id, t(4, 'blue').id, t(5, 'blue').id]]),
    /after the first round/
  );
  engine.discard(1, t(6, 'black').id);

  // Round 2: player 0 may now meld
  assert.equal(engine.round, 2);
  engine.drawFromStock(0);
  assert.equal(engine.canMeld(0), true);
  const result = engine.meld(0, [
    [t(11, 'red').id, t(12, 'red').id, t(13, 'red').id],
    [t(10, 'blue').id, t(10, 'yellow').id, t(10, 'black').id],
  ]);
  assert.equal(result.formations, 2);
  assert.equal(engine.player(0).hasMelded, true);
  assert.equal(engine.table.length, 2);
});

test('first meld under 45 or without a run is rejected by the engine', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'), t(9, 'black'), t(2, 'blue')],
      [t(7, 'blue'), t(8, 'blue'), t(9, 'blue'), t(3, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'black'), t(2, 'yellow')],
  });
  engine.discard(0, t(2, 'blue').id);
  engine.drawFromStock(1);
  engine.discard(1, t(3, 'black').id);

  engine.drawFromStock(0);
  // 4-5-6 run = only 15 points → rejected
  assert.throws(
    () => engine.meld(0, [[t(4, 'red').id, t(5, 'red').id, t(6, 'red').id]]),
    /Initial meld rejected/
  );
  // hand untouched after the failed meld
  assert.equal(engine.player(0).hand.length, 5);
});

// ============ Chain rules (§3 items 4–5) ============

test('before melding you may only draw from the stock', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'), t(9, 'black')],
      [t(7, 'blue'), t(8, 'blue'), t(9, 'blue'), t(10, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'yellow')],
  });
  engine.discard(0, t(9, 'black').id);
  engine.drawFromStock(1);
  engine.discard(1, t(10, 'black').id); // a takeable (non-initial) tile in the chain

  // player 0 has NOT melded → cannot take from chain
  assert.equal(engine.canTakeFromChain(0), false);
  assert.throws(() => engine.takeFromChain(0), /only after melding/);
});

test('after melding you may break the chain, but the tile must be melded this turn', () => {
  const engine = craftedEngine({
    hands: [
      // player 0 will meld in round 2, then in round 3 break the chain
      [t(11, 'red'), t(12, 'red'), t(13, 'red'),
       t(10, 'blue'), t(10, 'yellow'), t(10, 'black'),
       t(7, 'red'), t(8, 'red'), t(2, 'red'), t(3, 'yellow'), t(5, 'black')],
      [t(9, 'red', 2), t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(2, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'yellow'), t(2, 'yellow', 2), t(3, 'black')],
  });

  // Round 1
  engine.discard(0, t(3, 'yellow').id);
  engine.drawFromStock(1);
  engine.discard(1, t(2, 'black').id);

  // Round 2: player 0 melds 60 points
  engine.drawFromStock(0);
  engine.meld(0, [
    [t(11, 'red').id, t(12, 'red').id, t(13, 'red').id],
    [t(10, 'blue').id, t(10, 'yellow').id, t(10, 'black').id],
  ]);
  engine.discard(0, t(2, 'red').id);

  // player 1 discards 9 red — exactly what player 0 needs for 7-8-9
  engine.drawFromStock(1);
  engine.discard(1, t(9, 'red', 2).id);

  // Round 3: player 0 breaks the chain
  assert.equal(engine.canTakeFromChain(0), true);
  const taken = engine.takeFromChain(0);
  assert.equal(taken.tile.number, 9);

  // discarding the taken tile directly is forbidden
  assert.throws(() => engine.discard(0, taken.tile.id), /must be melded/);
  // discarding anything else before melding the taken tile is forbidden too
  const beforeMeldId = engine.player(0).hand.find(
    (x) => x.id !== taken.tile.id && x.number !== 7 && x.number !== 8
  ).id;
  assert.throws(() => engine.discard(0, beforeMeldId), /must be used in a formation/);

  // melding 7-8-9 with the taken tile satisfies the contract
  engine.meld(0, [[t(7, 'red').id, t(8, 'red').id, taken.tile.id]]);
  const safeId = engine.player(0).hand[0].id;
  const result = engine.discard(0, safeId);
  assert.equal(result.nextPlayer, 1);
});

test('with 1–2 tiles in hand the chain cannot be broken (§7)', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red')],           // 2 tiles — must draw from stock
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(9, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black'), t(13, 'yellow')],
  });
  engine.player(0).hasMelded = true;
  engine.firstTurn = false;
  engine.phase = PHASE.AWAIT_DRAW;
  engine.chain = [
    { playerIndex: 1, tile: t(9, 'red', 2), initial: false },
  ];

  assert.equal(engine.canTakeFromChain(0), false);
  assert.throws(() => engine.takeFromChain(0), /must draw from the stock/);
});

test('auto-announce fires when a player ends a turn with ≤2 tiles (§7)', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(9, 'red')],
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(9, 'black')],
    ],
    stock: [t(11, 'black'), t(12, 'black')],
  });
  const result = engine.discard(0, t(9, 'red').id); // ends with 2 tiles
  assert.equal(result.announce, 0);
});

// ============ Closing and stock exhaustion (§7 minimal) ============

test('discarding the final tile after melding closes the game', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(9, 'red'), t(2, 'black')],
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue'), t(9, 'black')],
    ],
    stock: [t(11, 'red'), t(12, 'black'), t(13, 'yellow'), t(10, 'red')],
  });
  // Round 1
  engine.discard(0, t(2, 'black').id);
  engine.drawFromStock(1);
  engine.discard(1, t(9, 'black').id);

  // Round 2: player 0 draws → melds the run → closes with the drawn tile
  const drawn = engine.drawFromStock(0);
  engine.player(0).hasMelded = true; // simulate prior meld so a small meld is allowed
  engine.meld(0, [[t(7, 'red').id, t(8, 'red').id, t(9, 'red').id]]);

  const result = engine.discard(0, drawn.tile.id); // hand empty → closed
  assert.equal(result.gameOver, true);
  assert.equal(result.status, STATUS.CLOSED);
  assert.equal(result.winner, 0);
  assert.equal(engine.status, STATUS.CLOSED);
  // no further actions accepted
  assert.throws(() => engine.drawFromStock(1), /Game is over/);
});

test('drawing from an empty stock ends the game with no winner (§7)', () => {
  const engine = craftedEngine({
    hands: [
      [t(7, 'red'), t(8, 'red'), t(9, 'red')],
      [t(4, 'blue'), t(5, 'blue'), t(6, 'blue')],
    ],
    stock: [], // empty from the start
  });
  engine.discard(0, t(9, 'red').id);
  const result = engine.drawFromStock(1);
  assert.equal(result.gameOver, true);
  assert.equal(result.status, STATUS.STOCK_EXHAUSTED);
  assert.equal(engine.winner, null);
});

// ============ Integrity across a full simulated game ============

test('INTEGRITY: a random 4-player game keeps all 106 tiles accounted for', () => {
  const game = newGame(4, seededRng(7));
  const engine = new GameEngine(game);

  // play up to 60 half-random turns: draw from stock, discard first tile
  engine.discard(0, engine.player(0).hand[0].id);
  for (let i = 0; i < 60 && engine.status === STATUS.ACTIVE; i++) {
    const p = engine.currentPlayer;
    const r = engine.drawFromStock(p);
    if (r.gameOver) break;
    engine.discard(p, engine.player(p).hand[0].id);
  }

  const all = [
    ...engine.players.flatMap((p) => p.hand),
    ...engine.stock,
    ...engine.chain.map((c) => c.tile),
    ...engine.table.flatMap((f) => f.tiles),
    engine.trump.tile,
  ];
  assert.equal(all.length, 106);
  assert.equal(new Set(all.map((x) => x.id)).size, 106);
});

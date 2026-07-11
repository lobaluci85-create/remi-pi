// test/phase3.test.js — Attaching (§6), trump & closing (§7, §7b), scoring (§8)

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTile } = require('../src/tiles');
const { GameEngine, PHASE, STATUS } = require('../src/engine');
const { computeScores, tileScoreValue } = require('../src/scoring');

const t = (number, color, copy = 1) => createTile(number, color, copy);
const joker = (copy = 1) => createTile(null, null, copy);

function craftedEngine({ hands, stock = [], trumpTile = t(6, 'yellow'), doubleGame = false }) {
  const setup = {
    players: hands.map((hand, index) => ({ index, hand })),
    stock,
    trump: { tile: trumpTile, pileIndex: 5, eightTilePileIndex: 6 },
    doubleGame,
    options: {},
  };
  return new GameEngine(setup);
}

/** Fast-forward: mark a player as melded with a formation already on the table. */
function placeFormation(engine, owner, tiles, type = 'run') {
  const contributions = {};
  for (const tile of tiles) contributions[tile.id] = owner;
  const { validateRun, validateGroup } = require('../src/validator');
  const v = type === 'run' ? validateRun(tiles) : validateGroup(tiles);
  if (!v.valid) throw new Error(`placeFormation helper got invalid tiles: ${v.reason}`);
  engine.table.push({ owner, type, tiles: tiles.slice(), resolved: v.resolved, contributions });
  engine.player(owner).hasMelded = true;
  return engine.table.length - 1;
}

/** Skip the opening-turn special state for crafted scenarios. */
function midGame(engine, currentPlayer = 0) {
  engine.firstTurn = false;
  engine.currentPlayer = currentPlayer;
  engine.round = 3;
  engine.phase = PHASE.AWAIT_DISCARD;
}

// ============ §6 — Attaching ============

test('attach extends own run at the end and at the start', () => {
  const engine = craftedEngine({
    hands: [[t(3, 'red'), t(7, 'red'), t(9, 'black')], [t(2, 'blue')]],
    stock: [t(11, 'blue')],
  });
  const fIdx = placeFormation(engine, 0, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  midGame(engine);

  engine.attach(0, fIdx, t(7, 'red').id, 'end');
  engine.attach(0, fIdx, t(3, 'red').id, 'start');
  assert.equal(engine.table[fIdx].tiles.length, 5);
  assert.deepEqual(engine.table[fIdx].tiles.map((x) => x.number), [3, 4, 5, 6, 7]);
  assert.equal(engine.player(0).hand.length, 1);
});

test('attach to ANOTHER player\'s formation works and points go to the attacher', () => {
  const engine = craftedEngine({
    hands: [[t(7, 'red'), t(9, 'black'), t(2, 'red')], [t(2, 'blue'), t(3, 'blue')]],
    stock: [t(11, 'blue')],
  });
  const fIdx = placeFormation(engine, 1, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  engine.player(0).hasMelded = true;
  midGame(engine);

  engine.attach(0, fIdx, t(7, 'red').id, 'end');
  assert.equal(engine.table[fIdx].contributions[t(7, 'red').id], 0); // attacher, not owner
});

test('invalid attach is rejected and the hand is untouched', () => {
  const engine = craftedEngine({
    hands: [[t(9, 'red'), t(2, 'black')], [t(2, 'blue')]],
    stock: [],
  });
  const fIdx = placeFormation(engine, 0, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  midGame(engine);

  assert.throws(() => engine.attach(0, fIdx, t(9, 'red').id, 'end'), /Attach rejected/);
  assert.equal(engine.player(0).hand.length, 2);
  assert.equal(engine.table[fIdx].tiles.length, 3);
});

test('attaching before your own meld is forbidden (§6)', () => {
  const engine = craftedEngine({
    hands: [[t(7, 'red')], [t(2, 'blue')]],
    stock: [],
  });
  const fIdx = placeFormation(engine, 1, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  midGame(engine);
  // player 0 has NOT melded
  assert.throws(() => engine.attach(0, fIdx, t(7, 'red').id), /after your own meld/);
});

test('a joker cannot be attached to another player\'s formation (§6)', () => {
  const engine = craftedEngine({
    hands: [[joker(), t(2, 'black')], [t(2, 'blue')]],
    stock: [],
  });
  const fIdx = placeFormation(engine, 1, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  engine.player(0).hasMelded = true;
  midGame(engine);

  assert.throws(() => engine.attach(0, fIdx, joker().id), /cannot be attached to another player/);
});

// ============ §6 — Joker replacement ============

test('swap a run joker with the real tile and take the joker (must use it)', () => {
  const engine = craftedEngine({
    hands: [[t(5, 'red'), t(9, 'yellow'), t(9, 'blue'), t(2, 'black'), t(3, 'black')], [t(2, 'blue')]],
    stock: [],
  });
  // 4-J-6 red: joker stands for 5 red
  const fIdx = placeFormation(engine, 0, [t(4, 'red'), joker(), t(6, 'red')]);
  midGame(engine);

  const result = engine.swapJoker(0, fIdx, t(5, 'red').id);
  assert.equal(result.replacedWith, t(5, 'red').id);
  // formation is now all-real
  assert.equal(engine.table[fIdx].tiles.some((x) => x.isJoker), false);
  // joker is in hand with a must-use obligation
  assert.ok(engine.player(0).hand.some((x) => x.isJoker));
  assert.throws(() => engine.discard(0, result.joker), /must be melded/);
  // ending the turn without using it is forbidden
  assert.throws(() => engine.discard(0, t(2, 'black').id), /must be used in a formation/);

  // using the joker in a new formation (9y-9b-J group) satisfies the contract
  engine.meld(0, [[t(9, 'yellow').id, t(9, 'blue').id, result.joker]]);
  const end = engine.discard(0, t(2, 'black').id);
  assert.equal(end.nextPlayer, 1);
});

test('wrong tile for the joker swap is rejected', () => {
  const engine = craftedEngine({
    hands: [[t(5, 'blue'), t(2, 'black')], [t(2, 'blue')]],
    stock: [],
  });
  const fIdx = placeFormation(engine, 0, [t(4, 'red'), joker(), t(6, 'red')]);
  midGame(engine);
  // joker stands for 5 RED, not 5 blue
  assert.throws(() => engine.swapJoker(0, fIdx, t(5, 'blue').id), /stands for 5 red/);
});

test('group of 3 with joker: joker locked until the 4th color arrives (§6)', () => {
  const engine = craftedEngine({
    hands: [
      [t(8, 'blue'), t(8, 'black'), t(2, 'black'), t(3, 'black')],
      [t(2, 'blue')],
    ],
    stock: [],
  });
  // group: 8r, 8y, J → joker ambiguous (blue or black)
  const fIdx = placeFormation(engine, 0, [t(8, 'red'), t(8, 'yellow'), joker()], 'group');
  // a separate own run for parking the joker later (11-12-13 red, copy 2)
  const runIdx = placeFormation(engine, 0, [t(11, 'red', 2), t(12, 'red', 2), t(13, 'red', 2)]);
  midGame(engine);

  // direct swap on a 3-group is locked
  assert.throws(() => engine.swapJoker(0, fIdx, t(8, 'blue').id), /only after both missing/);

  // attach the 3rd real color (blue) → group of 4, joker now = 8 black
  engine.attach(0, fIdx, t(8, 'blue').id);
  assert.equal(engine.table[fIdx].tiles.length, 4);

  // attaching the 4th real color (black) performs the swap — attacher takes the joker
  const result = engine.attach(0, fIdx, t(8, 'black').id);
  assert.ok(result.joker, 'the attach should return the taken joker');
  assert.equal(engine.table[fIdx].tiles.filter((x) => x.isJoker).length, 0);
  assert.equal(engine.table[fIdx].tiles.length, 4); // 4 real 8s
  assert.ok(engine.player(0).hand.some((x) => x.isJoker));

  // joker must be used this turn — attach it to own run at the start (joker = 10 red)
  const jokerId = engine.player(0).hand.find((x) => x.isJoker).id;
  engine.attach(0, runIdx, jokerId, 'start');
  const end = engine.discard(0, t(2, 'black').id);
  assert.equal(end.nextPlayer, 1);
});

// ============ §7 — Trump pickup at closing ============

test('trump can be taken only when closing in the same turn', () => {
  const engine = craftedEngine({
    hands: [
      // player 0 melded, holds 12+13 red; trump = 11 red completes the run
      [t(12, 'red'), t(13, 'red'), t(2, 'black')],
      [t(2, 'blue'), t(3, 'blue')],
    ],
    stock: [t(9, 'black')],
    trumpTile: t(11, 'red', 2),
  });
  placeFormation(engine, 0, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  midGame(engine);

  const taken = engine.takeTrump(0);
  assert.equal(taken.tile.id, t(11, 'red', 2).id);

  // discarding without closing is forbidden now
  assert.throws(() => engine.discard(0, t(2, 'black').id), /must close the game this turn|must be used in a formation/);

  // meld 11-12-13 with the trump, then close with the last tile
  engine.meld(0, [[taken.tile.id, t(12, 'red').id, t(13, 'red').id]]);
  const end = engine.discard(0, t(2, 'black').id);
  assert.equal(end.gameOver, true);
  assert.equal(engine.winner, 0);
});

test('trump cannot be taken before melding or twice', () => {
  const engine = craftedEngine({
    hands: [[t(2, 'black')], [t(2, 'blue')]],
    stock: [],
    trumpTile: t(11, 'red', 2),
  });
  midGame(engine);
  assert.throws(() => engine.takeTrump(0), /after melding/);
  engine.player(0).hasMelded = true;
  engine.takeTrump(0);
  assert.throws(() => engine.takeTrump(0), /no longer available/);
});

// ============ §7b — Board closing ============

test('board close: valid board with run + group wins 400', () => {
  const engine = craftedEngine({
    hands: [
      // never melds: run 4-5-6 red + group of 9s + closing tile
      [t(4, 'red'), t(5, 'red'), t(6, 'red'),
       t(9, 'red'), t(9, 'yellow'), t(9, 'blue'), t(2, 'black')],
      [t(2, 'blue'), t(3, 'blue')],
    ],
    stock: [],
  });
  midGame(engine);

  const result = engine.closeFromBoard(0, [
    [t(4, 'red').id, t(5, 'red').id, t(6, 'red').id],
    [t(9, 'red').id, t(9, 'yellow').id, t(9, 'blue').id],
  ], t(2, 'black').id);

  assert.equal(result.boardClose, true);
  assert.equal(engine.status, STATUS.CLOSED);
  assert.equal(engine.winner, 0);

  const scores = computeScores(engine);
  assert.equal(scores[0].base, 400);        // fixed bonus replaces normal scoring
  assert.equal(scores[1].base, -100);       // opponent never melded → −100
});

test('board close without a group (runs only) is rejected — classic board (§7b)', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'),
       t(9, 'blue'), t(10, 'blue'), t(11, 'blue'), t(2, 'black')],
      [t(2, 'blue')],
    ],
    stock: [],
  });
  midGame(engine);
  assert.throws(() => engine.closeFromBoard(0, [
    [t(4, 'red').id, t(5, 'red').id, t(6, 'red').id],
    [t(9, 'blue').id, t(10, 'blue').id, t(11, 'blue').id],
  ], t(2, 'black').id), /at least one run AND one group/);
});

test('board close must cover the whole hand exactly (§7b)', () => {
  const engine = craftedEngine({
    hands: [
      [t(4, 'red'), t(5, 'red'), t(6, 'red'), t(9, 'red'), t(2, 'black')],
      [t(2, 'blue')],
    ],
    stock: [],
  });
  midGame(engine);
  // 9 red left uncovered
  assert.throws(() => engine.closeFromBoard(0, [
    [t(4, 'red').id, t(5, 'red').id, t(6, 'red').id],
  ], t(2, 'black').id), /every tile in hand exactly once/);
});

test('a player who already melded cannot close from the board (§7b)', () => {
  const engine = craftedEngine({
    hands: [[t(4, 'red'), t(5, 'red'), t(6, 'red'), t(2, 'black')], [t(2, 'blue')]],
    stock: [],
  });
  placeFormation(engine, 0, [t(11, 'red'), t(12, 'red'), t(13, 'red')]);
  midGame(engine);
  assert.throws(() => engine.closeFromBoard(0, [
    [t(4, 'red').id, t(5, 'red').id, t(6, 'red').id],
  ], t(2, 'black').id), /never melded/);
});

// ============ §8 — Scoring ============

test('tile score values: 1=25, joker=50, 2–9=5, 10–13=10', () => {
  assert.equal(tileScoreValue(t(1, 'red')), 25);
  assert.equal(tileScoreValue(joker()), 50);
  assert.equal(tileScoreValue(t(7, 'red')), 5);
  assert.equal(tileScoreValue(t(10, 'red')), 10);
  assert.equal(tileScoreValue(t(13, 'red')), 10);
});

test('full scoring: melded + attached − hand, closing bonus, unmelded penalty', () => {
  const engine = craftedEngine({
    hands: [
      [t(2, 'black')],                        // player 0: will close
      [t(1, 'red'), t(10, 'blue')],           // player 1: melded, tiles left in hand
      [t(5, 'red'), t(5, 'blue')],            // player 2: never melded → −100
    ],
    stock: [],
  });
  // player 0 melded a big run: 11-12-13 red = 10+10+10 = 30
  placeFormation(engine, 0, [t(11, 'red'), t(12, 'red'), t(13, 'red')]);
  // player 1 melded a group of 4s = 5+5+5 = 15
  placeFormation(engine, 1, [t(4, 'red'), t(4, 'yellow'), t(4, 'blue')], 'group');
  midGame(engine, 0);

  engine.discard(0, t(2, 'black').id); // closes: hand empty + melded

  const scores = computeScores(engine);
  // player 0: 30 melded + 50 closing = 80
  assert.equal(scores[0].total, 80);
  // player 1: 15 melded − (25 + 10) hand = −20
  assert.equal(scores[1].total, -20);
  // player 2: unmelded when someone closed → flat −100 (hand not counted)
  assert.equal(scores[2].total, -100);
});

test('attached tiles score for the ATTACHER, not the formation owner (§6)', () => {
  const engine = craftedEngine({
    hands: [[t(2, 'black')], [t(7, 'red'), t(3, 'blue'), t(9, 'black')]],
    stock: [],
  });
  const fIdx = placeFormation(engine, 0, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  engine.player(1).hasMelded = true;
  midGame(engine, 1);

  engine.attach(1, fIdx, t(7, 'red').id, 'end'); // +5 goes to player 1
  engine.discard(1, t(3, 'blue').id);

  // player 0 closes by discarding their last tile (already melded)
  engine.phase = PHASE.AWAIT_DISCARD; // stock is empty; closing discard directly
  engine.discard(0, t(2, 'black').id);
  assert.equal(engine.status, STATUS.CLOSED);

  const scores = computeScores(engine);
  // player 0: 15 (own run: 4+5+6 = 5×3) + 50 closing = 65 — WITHOUT the attached 7
  assert.equal(scores[0].total, 65);
  // player 1: +5 (attached 7 red) − 5 (9 black left in hand) = 0
  assert.equal(scores[1].total, 0);
});

test('double game ×2 for everyone; closing with joker ×2 for the closer; they stack ×4', () => {
  const engine = craftedEngine({
    hands: [
      [joker()],           // player 0 closes by discarding the joker
      [t(1, 'red')],       // player 1: melded, a 1 left in hand
    ],
    stock: [],
    doubleGame: true,      // the turned tile was a 1/joker
  });
  placeFormation(engine, 0, [t(11, 'red'), t(12, 'red'), t(13, 'red')]); // 30
  placeFormation(engine, 1, [t(4, 'red'), t(4, 'yellow'), t(4, 'blue')], 'group'); // 15
  midGame(engine, 0);

  engine.discard(0, joker().id); // closes WITH THE JOKER

  assert.equal(engine.closedWithJoker, true);
  const scores = computeScores(engine);
  // player 0: (30 + 50 closing) × 2 (double game) × 2 (joker close) = 320
  assert.equal(scores[0].multiplier, 4);
  assert.equal(scores[0].total, 320);
  // player 1: (15 − 25) × 2 = −20
  assert.equal(scores[1].multiplier, 2);
  assert.equal(scores[1].total, -20);
});

test('trump bonus +50 for the holder; unmelded trump holder nets −50 (§8)', () => {
  const engine = craftedEngine({
    hands: [
      [t(2, 'black')],
      [t(11, 'red', 2), t(5, 'blue')], // player 1 HOLDS the trump twin, never melded
    ],
    stock: [],
    trumpTile: t(11, 'red', 1),
  });
  placeFormation(engine, 0, [t(12, 'red'), t(13, 'red'), t(1, 'red')]);
  midGame(engine, 0);
  engine.discard(0, t(2, 'black').id); // player 0 closes

  const scores = computeScores(engine);
  // player 1: −100 (unmelded) + 50 (trump) = −50 net, per the §8 formula
  assert.equal(scores[1].total, -50);
});

test('stock exhausted: no closing bonus, everyone counts meld − hand (§7)', () => {
  const engine = craftedEngine({
    hands: [
      [t(2, 'black'), t(3, 'black')],
      [t(10, 'blue')],
    ],
    stock: [],
  });
  placeFormation(engine, 0, [t(11, 'red'), t(12, 'red'), t(13, 'red')]); // 30
  placeFormation(engine, 1, [t(4, 'red'), t(4, 'yellow'), t(4, 'blue')], 'group'); // 15
  midGame(engine, 0);
  engine.discard(0, t(2, 'black').id);
  const r = engine.drawFromStock(1); // stock empty → game stops
  assert.equal(r.status, STATUS.STOCK_EXHAUSTED);

  const scores = computeScores(engine);
  assert.equal(scores[0].bonuses.closing, undefined); // nobody gets +50
  assert.equal(scores[0].total, 30 - 5);  // 30 melded − 3 black left in hand
  assert.equal(scores[1].total, 15 - 10); // 15 melded − 10 blue left in hand
});

// ===== §7 closing-tile guard (bug found in live play 08.07.2026) =====

test('a meld that would empty the hand is rejected — keep a closing tile (§7)', () => {
  const engine = craftedEngine({
    hands: [[t(7, 'red'), t(8, 'red'), t(9, 'red')], [t(2, 'blue'), t(3, 'blue')]],
    stock: [],
  });
  engine.player(0).hasMelded = true;
  midGame(engine, 0);
  assert.throws(
    () => engine.meld(0, [[t(7, 'red').id, t(8, 'red').id, t(9, 'red').id]]),
    /keep one tile in hand/
  );
  assert.equal(engine.player(0).hand.length, 3); // untouched
});

test('attaching your last tile is rejected for the same reason (§7)', () => {
  const engine = craftedEngine({
    hands: [[t(7, 'red')], [t(2, 'blue')]],
    stock: [],
  });
  const fIdx = placeFormation(engine, 0, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  midGame(engine, 0);
  assert.throws(() => engine.attach(0, fIdx, t(7, 'red').id, 'end'), /keep one tile in hand/);
});

// ===== Rules refined in live play 08.07.2026 =====

test('trump replaces the draw: 3 tiles → take trump → meld → close', () => {
  const engine = craftedEngine({
    hands: [
      [t(12, 'red'), t(13, 'red'), t(2, 'black')], // exactly 3 tiles
      [t(2, 'blue'), t(3, 'blue')],
    ],
    stock: [t(9, 'black')],
    trumpTile: t(11, 'red', 2),
  });
  placeFormation(engine, 0, [t(4, 'red'), t(5, 'red'), t(6, 'red')]);
  midGame(engine);
  engine.phase = PHASE.AWAIT_DRAW; // start of the turn — trump INSTEAD of drawing

  const taken = engine.takeTrump(0);
  assert.equal(engine.player(0).hand.length, 4);
  engine.meld(0, [[taken.tile.id, t(12, 'red').id, t(13, 'red').id]]);
  const end = engine.discard(0, t(2, 'black').id);
  assert.equal(end.gameOver, true);
  assert.equal(engine.winner, 0);
});

test('a cut is refused when NO formation is possible with that tile', () => {
  const engine = craftedEngine({
    hands: [
      [t(2, 'red'), t(5, 'blue'), t(9, 'yellow'), t(13, 'black')], // junk hand
      [t(2, 'blue'), t(3, 'blue')],
    ],
    stock: [],
  });
  engine.player(0).hasMelded = true;
  midGame(engine);
  engine.phase = PHASE.AWAIT_DRAW;
  engine.chain = [
    { playerIndex: 1, tile: t(3, 'yellow'), initial: true },
    { playerIndex: 1, tile: t(7, 'black'), initial: false }, // nothing matches it
  ];
  assert.equal(engine.canTakeFromChain(0), false);
  assert.throws(() => engine.takeFromChain(0, 1), /No valid formation is possible/);
});

test('a cut with a matching hand is allowed by the feasibility check', () => {
  const engine = craftedEngine({
    hands: [
      [t(6, 'black'), t(8, 'black'), t(2, 'red'), t(4, 'yellow')],
      [t(2, 'blue'), t(3, 'blue')],
    ],
    stock: [],
  });
  engine.player(0).hasMelded = true;
  midGame(engine);
  engine.phase = PHASE.AWAIT_DRAW;
  engine.chain = [
    { playerIndex: 1, tile: t(3, 'yellow'), initial: true },
    { playerIndex: 1, tile: t(7, 'black'), initial: false }, // 6-7-8 black possible
  ];
  assert.equal(engine.canTakeFromChain(0), true);
  const r = engine.takeFromChain(0, 1);
  assert.equal(r.tile.number, 7);
});

test('with a single tile in hand no cut is allowed at all', () => {
  const engine = craftedEngine({
    hands: [[t(7, 'red')], [t(2, 'blue'), t(3, 'blue')]],
    stock: [t(9, 'black')],
  });
  engine.player(0).hasMelded = true;
  midGame(engine);
  engine.phase = PHASE.AWAIT_DRAW;
  engine.chain = [
    { playerIndex: 1, tile: t(3, 'yellow'), initial: true },
    { playerIndex: 1, tile: t(8, 'red'), initial: false },
    { playerIndex: 1, tile: t(9, 'red', 2), initial: false },
    { playerIndex: 1, tile: t(6, 'red', 2), initial: false },
  ];
  assert.equal(engine.canTakeFromChain(0), false);
  // with one tile no formation can include the cut → feasibility blocks it
  assert.throws(() => engine.takeFromChain(0, 1), /No valid formation/);
});

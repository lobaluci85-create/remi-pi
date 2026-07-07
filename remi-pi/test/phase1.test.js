// test/phase1.test.js — Phase 1 automated tests (base + audit)
// Run: node --test

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createDeck, createTile, COLORS } = require('../src/tiles');
const {
  shuffle, buildPiles, determineTrump, deal,
  countPairs, canRefuseGame, newGame,
} = require('../src/setup');
const {
  validateRun, validateGroup, validateFormation,
  initialMeldValue, validateInitialMeld,
} = require('../src/validator');

// Helpers: quick tile. t(6,'yellow') or joker()
const t = (number, color, copy = 1) => createTile(number, color, copy);
const joker = (copy = 1) => createTile(null, null, copy);

// Deterministic RNG for reproducible tests
function seededRng(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

// ============ §1 — Game set ============

test('deck has 106 tiles: 104 numbered + 2 jokers', () => {
  const deck = createDeck();
  assert.equal(deck.length, 106);
  assert.equal(deck.filter((x) => x.isJoker).length, 2);
  // every number+color combination appears exactly twice
  for (const color of COLORS) {
    for (let n = 1; n <= 13; n++) {
      const count = deck.filter((x) => x.number === n && x.color === color).length;
      assert.equal(count, 2, `${color} ${n} must appear twice`);
    }
  }
});

test('all tile ids are unique', () => {
  const deck = createDeck();
  assert.equal(new Set(deck.map((x) => x.id)).size, 106);
});

// ============ §2 — Setup ============

test('shuffling keeps all 106 tiles', () => {
  const shuffled = shuffle(createDeck(), seededRng());
  assert.equal(shuffled.length, 106);
  assert.equal(new Set(shuffled.map((x) => x.id)).size, 106);
});

test('15 piles of 7 + 1 leftover tile', () => {
  const { piles, leftoverTile } = buildPiles(shuffle(createDeck(), seededRng()));
  assert.equal(piles.length, 15);
  piles.forEach((p) => assert.equal(p.length, 7));
  assert.ok(leftoverTile);
});

test('trump 6 yellow: top tile of pile 6 moves onto pile 7', () => {
  const { piles } = buildPiles(shuffle(createDeck(), seededRng()));
  const trumpTile = t(6, 'yellow');
  const topOfPile6 = piles[5][0];
  const result = determineTrump(piles, trumpTile);

  assert.equal(result.trump.pileIndex, 5); // pile 6 (0-based)
  assert.equal(result.piles[5].length, 6);       // lost one tile
  assert.equal(result.piles[6].length, 8);       // received it on top
  assert.equal(result.piles[6][0].id, topOfPile6.id);
  assert.equal(result.doubleGame, false);
});

test('double game when the turned tile is a 1 or a Joker', () => {
  const { piles } = buildPiles(shuffle(createDeck(), seededRng()));
  assert.equal(determineTrump(piles, t(1, 'red')).doubleGame, true);
  assert.equal(determineTrump(piles, joker()).doubleGame, true);
  assert.equal(determineTrump(piles, t(9, 'black')).doubleGame, false);
});

test('dealing: first player 15 tiles, others 14', () => {
  for (const playerCount of [2, 3, 4]) {
    const game = newGame(playerCount, seededRng(playerCount));
    assert.equal(game.players.length, playerCount);
    assert.equal(game.players[0].hand.length, 15);
    for (let i = 1; i < playerCount; i++) {
      assert.equal(game.players[i].hand.length, 14);
    }
    // no tile lost or duplicated anywhere in the game
    const all = [
      ...game.players.flatMap((p) => p.hand),
      ...game.stock,
      game.trump.tile,
    ];
    assert.equal(all.length, 106);
    assert.equal(new Set(all.map((x) => x.id)).size, 106);
  }
});

test('invalid player count throws', () => {
  assert.throws(() => newGame(1, seededRng()));
  assert.throws(() => newGame(5, seededRng()));
});

// ============ §2 — Pairs ("duble") ============

test('pairs are counted correctly (identical number + color)', () => {
  const hand = [
    t(5, 'red', 1), t(5, 'red', 2),         // pair
    t(8, 'black', 1), t(8, 'black', 2),     // pair
    t(8, 'yellow', 1),                       // not a pair with 8 black
    t(12, 'blue', 1), t(12, 'blue', 2),      // pair
  ];
  assert.equal(countPairs(hand).length, 3);
  assert.equal(canRefuseGame(hand), true);
});

test('2 pairs do not allow refusal', () => {
  const hand = [t(5, 'red', 1), t(5, 'red', 2), t(8, 'black', 1), t(8, 'black', 2)];
  assert.equal(canRefuseGame(hand), false);
});

test('two jokers do NOT form a pair (confirmed rule)', () => {
  const hand = [
    joker(1), joker(2),
    t(5, 'red', 1), t(5, 'red', 2),
    t(8, 'black', 1), t(8, 'black', 2),
  ];
  assert.equal(countPairs(hand).length, 2); // only 5-red and 8-black
});

test('refusal depends on the table option', () => {
  const hand3pairs = [
    t(5, 'red', 1), t(5, 'red', 2),
    t(8, 'black', 1), t(8, 'black', 2),
    t(12, 'blue', 1), t(12, 'blue', 2),
  ];
  assert.equal(canRefuseGame(hand3pairs, { refusalAllowed: true }), true);
  assert.equal(canRefuseGame(hand3pairs, { refusalAllowed: false }), false);
});

test('newGame accepts table options and propagates them', () => {
  const game = newGame(4, seededRng(99), { pairExchange: true, refusalAllowed: false });
  assert.equal(game.pairExchangeActive, true);
  assert.equal(game.options.refusalAllowed, false);
  assert.deepEqual(game.refusalEligible, []); // refusal disabled → nobody can refuse
});

// ============ §4 — Runs ============

test('valid run: 4-5-6 red', () => {
  assert.equal(validateRun([t(4, 'red'), t(5, 'red'), t(6, 'red')]).valid, true);
});

test('invalid run: mixed colors', () => {
  assert.equal(validateRun([t(4, 'red'), t(5, 'yellow'), t(6, 'red')]).valid, false);
});

test('invalid run: only 2 tiles', () => {
  assert.equal(validateRun([t(4, 'red'), t(5, 'red')]).valid, false);
});

test('1 at the start: 1-2-3 valid', () => {
  assert.equal(validateRun([t(1, 'black'), t(2, 'black'), t(3, 'black')]).valid, true);
});

test('1 after 13: 12-13-1 valid', () => {
  assert.equal(validateRun([t(12, 'blue'), t(13, 'blue'), t(1, 'blue')]).valid, true);
});

test('13-1-2 is FORBIDDEN', () => {
  assert.equal(validateRun([t(13, 'red'), t(1, 'red'), t(2, 'red')]).valid, false);
});

test('run with 1 joker: 4-J-6 red valid (joker = 5 red)', () => {
  const r = validateRun([t(4, 'red'), joker(), t(6, 'red')]);
  assert.equal(r.valid, true);
  assert.equal(r.resolved[1].number, 5);
  assert.equal(r.resolved[1].color, 'red');
});

test('1 joker with only 1 real tile: invalid', () => {
  assert.equal(validateRun([t(4, 'red'), joker()]).valid, false);
  assert.equal(validateRun([joker(1), t(5, 'red'), joker(2)]).valid, false);
});

test('2 jokers require at least 4 real tiles', () => {
  const invalid5 = validateRun([t(4, 'red'), joker(1), t(6, 'red'), joker(2), t(8, 'red')]);
  assert.equal(invalid5.valid, false);
  const valid6 = validateRun([
    t(4, 'red'), joker(1), t(6, 'red'), t(7, 'red'), joker(2), t(9, 'red'),
  ]);
  assert.equal(valid6.valid, true);
  assert.equal(valid6.resolved[1].number, 5);
  assert.equal(valid6.resolved[4].number, 8);
});

test('joker at the end after 13 becomes a 1: 12-13-J', () => {
  const r = validateRun([t(12, 'black'), t(13, 'black'), joker()]);
  assert.equal(r.valid, true);
  assert.equal(r.resolved[2].number, 1);
});

test('joker cannot go past the top: beyond 14 is invalid', () => {
  const r = validateRun([t(11, 'black'), t(12, 'black'), t(13, 'black'), t(1, 'black'), joker()]);
  assert.equal(r.valid, false);
});

test('AUDIT: maximum run 1-2-...-13 (13 tiles) is valid', () => {
  const tiles = [];
  for (let n = 1; n <= 13; n++) tiles.push(t(n, 'red'));
  assert.equal(validateRun(tiles).valid, true);
});

test('AUDIT: 2-3-...-13-1 (1 at the end) is valid and the 1 is worth 10', () => {
  const tiles = [];
  for (let n = 2; n <= 13; n++) tiles.push(t(n, 'black'));
  tiles.push(t(1, 'black'));
  const r = validateRun(tiles);
  assert.equal(r.valid, true);
  assert.equal(r.resolved[12].number, 1);
  // value: 2-9 → 8×5=40; 10-13 → 4×10=40; 1 after 13 → 10. Total 90.
  assert.equal(initialMeldValue(r), 90);
});

test('AUDIT: reversed order 6-5-4 is NOT valid (tiles are given in placement order)', () => {
  assert.equal(validateRun([t(6, 'red'), t(5, 'red'), t(4, 'red')]).valid, false);
});

test('AUDIT: duplicate tiles in a run (4-4-5) invalid', () => {
  assert.equal(validateRun([t(4, 'red', 1), t(4, 'red', 2), t(5, 'red')]).valid, false);
});

test('AUDIT: gap in a run (4-5-7) invalid', () => {
  assert.equal(validateRun([t(4, 'red'), t(5, 'red'), t(7, 'red')]).valid, false);
});

test('AUDIT: joker BEFORE a 1 (J-1-2 would need value 0) invalid', () => {
  assert.equal(validateRun([joker(), t(1, 'red'), t(2, 'red')]).valid, false);
});

test('AUDIT: J-2-3 valid — the joker becomes a 1 worth 5', () => {
  const r = validateRun([joker(), t(2, 'yellow'), t(3, 'yellow')]);
  assert.equal(r.valid, true);
  assert.equal(r.resolved[0].number, 1);
  assert.equal(initialMeldValue(r), 15); // 5+5+5
});

test('AUDIT: 3 jokers in one formation — rejected', () => {
  const r = validateRun([
    t(4, 'red'), joker(1), joker(2), createTile(null, null, 3), t(8, 'red'),
  ]);
  assert.equal(r.valid, false);
});

test('AUDIT: two consecutive jokers mid-run (4-J-J-7-8-9) valid with 4 reals', () => {
  const r = validateRun([
    t(4, 'blue'), joker(1), joker(2), t(7, 'blue'), t(8, 'blue'), t(9, 'blue'),
  ]);
  assert.equal(r.valid, true);
  assert.equal(r.resolved[1].number, 5);
  assert.equal(r.resolved[2].number, 6);
});

// ============ §4 — Groups ============

test('valid group: 8 red, 8 yellow, 8 blue', () => {
  assert.equal(validateGroup([t(8, 'red'), t(8, 'yellow'), t(8, 'blue')]).valid, true);
});

test('4-color group valid', () => {
  assert.equal(validateGroup([
    t(8, 'red'), t(8, 'yellow'), t(8, 'blue'), t(8, 'black'),
  ]).valid, true);
});

test('invalid group: repeated colors', () => {
  assert.equal(validateGroup([t(8, 'red', 1), t(8, 'red', 2), t(8, 'yellow')]).valid, false);
});

test('invalid group: different numbers', () => {
  assert.equal(validateGroup([t(8, 'red'), t(9, 'yellow'), t(8, 'blue')]).valid, false);
});

test('group with 1 joker valid; with 2 jokers impossible', () => {
  assert.equal(validateGroup([t(8, 'red'), t(8, 'yellow'), joker()]).valid, true);
  assert.equal(validateGroup([t(8, 'red'), t(8, 'yellow'), joker(1), joker(2)]).valid, false);
});

test('5-tile group invalid', () => {
  assert.equal(validateGroup([
    t(8, 'red', 1), t(8, 'yellow'), t(8, 'blue'), t(8, 'black'), t(8, 'red', 2),
  ]).valid, false);
});

// ============ §5 — Initial meld values ============

test('values: 4-5-6 = 15p; 11-12-13 = 30p', () => {
  assert.equal(initialMeldValue(validateRun([t(4, 'red'), t(5, 'red'), t(6, 'red')])), 15);
  assert.equal(initialMeldValue(validateRun([t(11, 'red'), t(12, 'red'), t(13, 'red')])), 30);
});

test('1 in 1-2-3 = 5p (total 15); 1 in 12-13-1 = 10p (total 30)', () => {
  assert.equal(initialMeldValue(validateRun([t(1, 'black'), t(2, 'black'), t(3, 'black')])), 15);
  assert.equal(initialMeldValue(validateRun([t(12, 'black'), t(13, 'black'), t(1, 'black')])), 30);
});

test('group of 1s = 75p', () => {
  assert.equal(initialMeldValue(validateGroup([t(1, 'red'), t(1, 'yellow'), t(1, 'blue')])), 75);
});

test('a joker is worth the tile it replaces', () => {
  // 9-J-11: joker = 10 → 5 + 10 + 10 = 25
  assert.equal(initialMeldValue(validateRun([t(9, 'red'), joker(), t(11, 'red')])), 25);
});

test('AUDIT: joker in a group of 1s is worth 25 (value of the replaced tile)', () => {
  const r = validateGroup([t(1, 'red'), t(1, 'yellow'), joker()]);
  assert.equal(initialMeldValue(r), 75); // 25×3
});

// ============ §5 — Initial meld ============

test('valid meld: run 30p + group 30p = 60 ≥ 45', () => {
  const r = validateInitialMeld([
    [t(11, 'red'), t(12, 'red'), t(13, 'red')],
    [t(10, 'red'), t(10, 'yellow'), t(10, 'black')],
  ]);
  assert.equal(r.valid, true);
  assert.equal(r.total, 60);
});

test('a group of 1s (75p) alone does NOT allow melding — a run is mandatory', () => {
  const r = validateInitialMeld([
    [t(1, 'red'), t(1, 'yellow'), t(1, 'blue')],
  ]);
  assert.equal(r.valid, false);
});

test('under 45 points: rejected', () => {
  const r = validateInitialMeld([
    [t(4, 'red'), t(5, 'red'), t(6, 'red')], // only 15p
  ]);
  assert.equal(r.valid, false);
  assert.equal(r.total, 15);
});

test('invalid formation in the meld: everything rejected', () => {
  const r = validateInitialMeld([
    [t(11, 'red'), t(12, 'red'), t(13, 'red')],
    [t(10, 'red', 1), t(10, 'red', 2), t(10, 'black')], // repeated colors
  ]);
  assert.equal(r.valid, false);
});

test('AUDIT: exactly 45 points passes the threshold', () => {
  // run 10-11-12 = 30 + group of 5s = 15 → exactly 45
  const r = validateInitialMeld([
    [t(10, 'red'), t(11, 'red'), t(12, 'red')],
    [t(5, 'red'), t(5, 'yellow'), t(5, 'black')],
  ]);
  assert.equal(r.valid, true);
  assert.equal(r.total, 45);
});

test('AUDIT: 40 points does NOT pass', () => {
  const r = validateInitialMeld([
    [t(10, 'red'), t(11, 'red'), t(12, 'red'), t(13, 'red')],
  ]);
  assert.equal(r.valid, false);
  assert.equal(r.total, 40);
});

test('AUDIT: validateFormation auto-detects the correct type', () => {
  assert.equal(validateFormation([t(4, 'red'), t(5, 'red'), t(6, 'red')]).type, 'run');
  assert.equal(validateFormation([t(8, 'red'), t(8, 'yellow'), t(8, 'black')]).type, 'group');
  assert.equal(validateFormation([t(4, 'red'), t(8, 'yellow'), t(11, 'black')]).valid, false);
});

// ============ Global integrity ============

test('AUDIT: 200 random games — no tile lost/duplicated, correct hands', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const playerCount = 2 + (seed % 3); // 2, 3, 4
    const game = newGame(playerCount, seededRng(seed));

    assert.equal(game.players[0].hand.length, 15, `seed ${seed}: first player 15`);
    for (let i = 1; i < playerCount; i++) {
      assert.equal(game.players[i].hand.length, 14, `seed ${seed}: player ${i} has 14`);
    }

    const all = [
      ...game.players.flatMap((p) => p.hand),
      ...game.stock,
      game.trump.tile,
    ];
    assert.equal(all.length, 106, `seed ${seed}: total 106`);
    assert.equal(new Set(all.map((x) => x.id)).size, 106, `seed ${seed}: no duplicates`);

    // the trump is never in a hand or in the stock
    const trumpId = game.trump.tile.id;
    assert.ok(!game.stock.some((x) => x.id === trumpId), `seed ${seed}: trump not in stock`);
    assert.ok(
      !game.players.some((p) => p.hand.some((x) => x.id === trumpId)),
      `seed ${seed}: trump not in any hand`
    );

    // double game ↔ the tile is a 1 or a joker
    const expected = game.trump.tile.isJoker || game.trump.tile.number === 1;
    assert.equal(game.doubleGame, expected, `seed ${seed}: double game correct`);
  }
});

test('AUDIT: trump for every number 1–13 moves the tile onto the right pile', () => {
  for (let n = 1; n <= 13; n++) {
    const { piles } = buildPiles(shuffle(createDeck(), seededRng(n)));
    const topOfPile = piles[n - 1][0];
    const r = determineTrump(piles, t(n, 'red'));
    assert.equal(r.trump.pileIndex, n - 1);
    assert.equal(r.piles[n - 1].length, 6, `trump ${n}: pile ${n} keeps 6`);
    assert.equal(r.piles[n].length, 8, `trump ${n}: pile ${n + 1} has 8`);
    assert.equal(r.piles[n][0].id, topOfPile.id, `trump ${n}: moved tile is on top`);
  }
});

test('AUDIT: Joker trump → placed on pile 1, moved tile onto pile 2 (confirmed)', () => {
  const { piles } = buildPiles(shuffle(createDeck(), seededRng(7)));
  const r = determineTrump(piles, joker());
  assert.equal(r.trump.pileIndex, 0);
  assert.equal(r.piles[0].length, 6);
  assert.equal(r.piles[1].length, 8);
  assert.equal(r.doubleGame, true);
});

// ============ Robustness ============

test('AUDIT: empty or tiny inputs return invalid, never crash', () => {
  assert.equal(validateRun([]).valid, false);
  assert.equal(validateGroup([]).valid, false);
  assert.equal(validateRun([t(5, 'red')]).valid, false);
  assert.equal(validateFormation([joker(1), joker(2)]).valid, false);
});

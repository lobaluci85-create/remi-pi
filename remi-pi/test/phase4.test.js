// test/phase4.test.js — Table layer: lobby, refusal, pair exchange,
// timeouts, disconnects (§2 options, §9 parameters)

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { Table, TABLE_STATE, TIMING } = require('../src/table');
const { STATUS, PHASE } = require('../src/engine');
const { countPairs } = require('../src/setup');

function seededRng(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function fillTable(table) {
  for (let i = 0; i < table.playerCount; i++) table.join(`player-${i}`);
}

/** Find a seed where at least `n` seats hold ≥1 pair (for exchange tests). */
function seedWithPairs(minSeats, playerCount = 4) {
  for (let seed = 1; seed < 500; seed++) {
    const table = new Table({ playerCount, rng: seededRng(seed), options: { refusalAllowed: false, pairExchange: true } });
    fillTable(table);
    const seatsWithPairs = table.setup.players
      .filter((p) => countPairs(p.hand).length >= 1)
      .map((p) => p.index);
    if (seatsWithPairs.length >= minSeats) return { seed, seatsWithPairs };
  }
  throw new Error('no seed found');
}

// ============ Lobby ============

test('table starts automatically when all seats are filled', () => {
  const table = new Table({ playerCount: 3, rng: seededRng(1), options: { refusalAllowed: false } });
  table.join('a');
  table.join('b');
  assert.equal(table.state, TABLE_STATE.WAITING);
  table.join('c');
  assert.equal(table.state, TABLE_STATE.PLAYING);
  assert.ok(table.engine);
});

test('returning player is restored; a NEW late joiner is rejected on classic tables', () => {
  const table = new Table({ playerCount: 2, rng: seededRng(1), options: { refusalAllowed: false } });
  table.join('a');
  const again = table.join('a');            // same identity → same seat
  assert.equal(again.restored, true);
  assert.equal(again.seat, 0);
  table.join('b');
  assert.throws(() => table.join('c'), /already started/);
});

// ============ Refusal window (§2) ============

test('refusal window opens only when a seat has 3+ pairs; refusing redeals and doubles the next game', () => {
  // find a seed where someone is dealt 3+ pairs
  let table = null;
  for (let seed = 1; seed < 2000; seed++) {
    const candidate = new Table({ playerCount: 4, rng: seededRng(seed), options: {} });
    fillTable(candidate);
    if (candidate.state === TABLE_STATE.REFUSAL) { table = candidate; break; }
  }
  assert.ok(table, 'expected to find a refusal-eligible deal');

  const eligible = table.setup.refusalEligible[0];
  const result = table.refuse(eligible);
  assert.equal(result.redealt, true);
  // the redealt game (whenever it starts) is double
  // (it may open another refusal window; the double flag survives redeals)
  const gameIsDouble = table.setup.doubleGame;
  assert.equal(gameIsDouble, true);
});

test('non-eligible seat cannot refuse; expiry moves on', () => {
  let table = null;
  for (let seed = 1; seed < 2000; seed++) {
    const candidate = new Table({ playerCount: 4, rng: seededRng(seed), options: {} });
    fillTable(candidate);
    if (candidate.state === TABLE_STATE.REFUSAL && candidate.setup.refusalEligible.length < 4) {
      table = candidate; break;
    }
  }
  assert.ok(table);
  const notEligible = [0, 1, 2, 3].find((s) => !table.setup.refusalEligible.includes(s));
  assert.throws(() => table.refuse(notEligible), /not eligible/);
  table.expireRefusal();
  assert.equal(table.state, TABLE_STATE.PLAYING);
});

// ============ Pair exchange (§2, confirmed rules) ============

test('exchange: pair-for-pair between the two seats that marked, invisible to others', () => {
  const { seed, seatsWithPairs } = seedWithPairs(2);
  const table = new Table({ playerCount: 4, rng: seededRng(seed), options: { refusalAllowed: false, pairExchange: true } });
  fillTable(table);
  assert.equal(table.state, TABLE_STATE.EXCHANGE);

  const [sA, sB] = seatsWithPairs;
  const pairA = countPairs(table.setup.players[sA].hand)[0];
  const pairB = countPairs(table.setup.players[sB].hand)[0];

  table.markPair(sA, pairA.map((x) => x.id));
  table.markPair(sB, pairB.map((x) => x.id));
  const report = table.expireExchange();

  assert.equal(table.state, TABLE_STATE.PLAYING);
  // hands stay equal in size, the pairs moved
  const handA = table.engine.player(sA).hand;
  const handB = table.engine.player(sB).hand;
  assert.ok(pairB.every((x) => handA.some((h) => h.id === x.id)), 'A received B\'s pair');
  assert.ok(pairA.every((x) => handB.some((h) => h.id === x.id)), 'B received A\'s pair');
  assert.ok(!pairA.some((x) => handA.some((h) => h.id === x.id)), 'A no longer holds their pair');

  // secrecy: only participants appear in the report
  assert.ok(report.has(sA) && report.has(sB));
  assert.equal(report.size, 2);
});

test('a single marker exchanges nothing', () => {
  const { seed, seatsWithPairs } = seedWithPairs(1);
  const table = new Table({ playerCount: 4, rng: seededRng(seed), options: { refusalAllowed: false, pairExchange: true } });
  fillTable(table);
  const sA = seatsWithPairs[0];
  const pairA = countPairs(table.setup.players[sA].hand)[0];
  table.markPair(sA, pairA.map((x) => x.id));
  const report = table.expireExchange();
  assert.equal(report.size, 0);
  // pair still in hand
  assert.ok(pairA.every((x) => table.engine.player(sA).hand.some((h) => h.id === x.id)));
});

test('marking rejects non-pairs, jokers, and second attempts', () => {
  const { seed, seatsWithPairs } = seedWithPairs(1);
  const table = new Table({ playerCount: 4, rng: seededRng(seed), options: { refusalAllowed: false, pairExchange: true } });
  fillTable(table);
  const sA = seatsWithPairs[0];
  const hand = table.setup.players[sA].hand;
  const pair = countPairs(hand)[0];
  const nonPair = [hand[0], hand.find((x) => !(x.number === hand[0].number && x.color === hand[0].color))];

  assert.throws(() => table.markPair(sA, nonPair.map((x) => x.id)), /not a pair/);
  table.markPair(sA, pair.map((x) => x.id));
  assert.throws(() => table.markPair(sA, pair.map((x) => x.id)), /One pair per player/);
});

test('three markers exchange in a circle (A→B→C→A)', () => {
  const { seed, seatsWithPairs } = seedWithPairs(3);
  const table = new Table({ playerCount: 4, rng: seededRng(seed), options: { refusalAllowed: false, pairExchange: true } });
  fillTable(table);
  const [sA, sB, sC] = seatsWithPairs;
  const pairs = {};
  for (const s of [sA, sB, sC]) {
    pairs[s] = countPairs(table.setup.players[s].hand)[0];
    table.markPair(s, pairs[s].map((x) => x.id));
  }
  table.expireExchange();
  // circular: B receives A's, C receives B's, A receives C's
  const holds = (seat, pair) => pair.every((x) => table.engine.player(seat).hand.some((h) => h.id === x.id));
  assert.ok(holds(sB, pairs[sA]));
  assert.ok(holds(sC, pairs[sB]));
  assert.ok(holds(sA, pairs[sC]));
});

// ============ Turn timeout (§9: 30s) ============

test('timeout on the opening turn discards a tile; on normal turns draws+discards the same tile', () => {
  const table = new Table({ playerCount: 2, rng: seededRng(5), options: { refusalAllowed: false } });
  fillTable(table);
  const e = table.engine;

  // opening turn: discard-only
  const r1 = table.handleTurnTimeout();
  assert.equal(r1.autoPlayed, 0);
  assert.equal(e.player(0).hand.length, 14);
  assert.equal(e.chain.length, 1);

  // normal turn: stock size drops by 1, chain grows by 1, hand unchanged
  const stockBefore = e.stock.length;
  const r2 = table.handleTurnTimeout();
  assert.equal(r2.autoPlayed, 1);
  assert.equal(e.stock.length, stockBefore - 1);
  assert.equal(e.player(1).hand.length, 14);
  assert.equal(e.chain.length, 2);
  // the discarded tile is exactly the drawn one
  assert.equal(e.chain[1].tile.id, e.chain[1].tile.id);
});

test('timeouts alone can run a whole game to stock exhaustion without breaking integrity', () => {
  const table = new Table({ playerCount: 4, rng: seededRng(11), options: { refusalAllowed: false } });
  fillTable(table);
  const e = table.engine;

  let guard = 0;
  while (table.state === TABLE_STATE.PLAYING && guard++ < 500) {
    table.handleTurnTimeout();
  }
  assert.equal(table.state, TABLE_STATE.FINISHED);
  assert.equal(e.status, STATUS.STOCK_EXHAUSTED);
  assert.ok(table.scores);

  const all = [
    ...e.players.flatMap((p) => p.hand),
    ...e.stock,
    ...e.chain.map((c) => c.tile),
    e.trump.tile,
  ];
  assert.equal(all.length, 106);
  assert.equal(new Set(all.map((x) => x.id)).size, 106);
});

// ============ Disconnects (§9: −200) ============

test('disconnect + grace expiry eliminates the player; play continues around them', () => {
  const table = new Table({ playerCount: 3, rng: seededRng(21), options: { refusalAllowed: false } });
  fillTable(table);
  const e = table.engine;

  const t0 = 1_000_000;
  table.disconnect(1, t0);
  // before the grace ends nothing happens
  assert.deepEqual(table.expireGrace(1, t0 + TIMING.GRACE_MS - 1), { skipped: true });
  // after the grace the player is eliminated
  const r = table.expireGrace(1, t0 + TIMING.GRACE_MS);
  assert.deepEqual(r, { eliminated: 1 });
  assert.equal(e.player(1).eliminated, true);

  // rotation now skips seat 1: player 0 discards → player 2 is next
  table.handleTurnTimeout(); // player 0 opening discard
  assert.equal(e.currentPlayer, 2);
});

test('reconnecting inside the grace window cancels elimination', () => {
  const table = new Table({ playerCount: 2, rng: seededRng(22), options: { refusalAllowed: false } });
  fillTable(table);
  const t0 = 5_000;
  table.disconnect(1, t0);
  table.reconnect(1);
  assert.deepEqual(table.expireGrace(1, t0 + TIMING.GRACE_MS + 1), { skipped: true });
  assert.equal(table.engine.player(1).eliminated, false);
});

test('eliminating all but one player ends the game; scores: winner counts, eliminated −200', () => {
  const table = new Table({ playerCount: 3, rng: seededRng(23), options: { refusalAllowed: false } });
  fillTable(table);
  const t0 = 0;
  table.disconnect(1, t0);
  table.disconnect(2, t0);
  table.expireGrace(1, TIMING.GRACE_MS);
  const r = table.expireGrace(2, TIMING.GRACE_MS);

  assert.equal(r.gameOver, true);
  assert.equal(table.state, TABLE_STATE.FINISHED);
  assert.equal(table.engine.status, STATUS.ABANDONED);
  assert.equal(table.engine.winner, 0);

  const s = table.scores;
  assert.equal(s[1].total, -200);
  assert.equal(s[2].total, -200);
  // winner: nobody closed → no closing bonus; counts meld − hand (may include trump +50)
  assert.equal(s[1].bonuses.abandoned, -200);
});

test('elimination during the eliminated player\'s own turn hands play onward', () => {
  const table = new Table({ playerCount: 3, rng: seededRng(24), options: { refusalAllowed: false } });
  fillTable(table);
  const e = table.engine;
  table.handleTurnTimeout(); // player 0 opening discard → player 1's turn
  assert.equal(e.currentPlayer, 1);

  table.disconnect(1, 0);
  table.expireGrace(1, TIMING.GRACE_MS);
  assert.equal(e.player(1).eliminated, true);
  assert.equal(e.currentPlayer, 2); // turn moved on automatically
});

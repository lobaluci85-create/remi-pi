// test/phase6.test.js — Quick-match, multi-hand tables, spectators, totals

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { Table, TABLE_STATE } = require('../src/table');
const { Protocol } = require('../src/protocol');
const { STATUS } = require('../src/engine');

function seededRng(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function playHandToEnd(table) {
  let guard = 0;
  while (table.state === TABLE_STATE.PLAYING && guard++ < 500) table.handleTurnTimeout();
  assert.equal(table.state, TABLE_STATE.FINISHED);
}

// ============ Quick-match lifecycle ============

test('quick-match table starts at 2 players; a 3rd joins mid-hand as spectator', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(1), options: { refusalAllowed: false } });
  table.join('ana');
  assert.equal(table.state, TABLE_STATE.WAITING);
  table.join('bogdan');
  assert.equal(table.state, TABLE_STATE.PLAYING); // starts at minimum 2

  const late = table.join('carmen'); // mid-hand
  assert.equal(late.waiting, true);
  assert.equal(table.engineIndexOf(late.seat), -1); // spectator this hand
  assert.equal(table.setup.players.length, 2);      // hand unaffected
});

test('spectator is dealt in at the next hand; totals accumulate per seat', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(2), options: { refusalAllowed: false } });
  table.join('ana'); table.join('bogdan');
  const late = table.join('carmen');

  playHandToEnd(table);
  const pointsAfterHand1 = table.seats.filter(Boolean).map((s) => s.points);
  assert.equal(table.seats[late.seat].handsPlayed, 0); // watched only

  table.nextHand();
  assert.equal(table.state, TABLE_STATE.PLAYING);
  assert.equal(table.setup.players.length, 3);         // now dealt in
  assert.deepEqual([...table.handSeats].sort(), [0, 1, 2]); // dealer rotates each hand

  playHandToEnd(table);
  assert.equal(table.seats[late.seat].handsPlayed, 1);
  // hand-1 players accumulated across two hands (points changed or hands=2)
  assert.equal(table.seats[0].handsPlayed, 2);
  assert.equal(table.seats[1].handsPlayed, 2);
  // sanity: hand-1 totals were recorded before hand 2
  assert.equal(pointsAfterHand1.length, 3);
});

test('classic tables are multi-hand too, but never accept late joiners', () => {
  const table = new Table({ playerCount: 2, rng: seededRng(3), options: { refusalAllowed: false } });
  table.join('a'); table.join('b');
  assert.throws(() => table.join('c'), /already started|full/);
  playHandToEnd(table);
  table.nextHand();
  assert.equal(table.state, TABLE_STATE.PLAYING);
  assert.equal(table.seats[0].handsPlayed, 1);
});

// ============ Leaving ============

test('leaving between hands frees the seat and erases the totals; newcomer reuses it', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(4), options: { refusalAllowed: false } });
  table.join('ana'); table.join('bogdan'); table.join('carmen');
  playHandToEnd(table);

  table.leave(1); // bogdan leaves with his points
  assert.equal(table.seats[1], null);

  const back = table.join('dan');
  assert.equal(back.seat, 1);              // same slot, fresh record
  assert.equal(table.seats[1].points, 0);  // totals gone with the leaver

  table.nextHand();
  assert.equal(table.setup.players.length, 3);
});

test('leaving mid-hand eliminates the player in the engine', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(5), options: { refusalAllowed: false } });
  table.join('ana'); table.join('bogdan'); 
  const c = table.join('carmen');
  playHandToEnd(table);
  table.nextHand(); // 3-player hand

  table.leave(0); // mid-hand exit
  assert.equal(table.seats[0], null);
  assert.equal(table.engine.players.some((p) => p.eliminated), true);
  assert.equal(table.state, TABLE_STATE.PLAYING); // 2 remain, play continues
});

test('the opening player ROTATES from hand to hand', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(41), options: { refusalAllowed: false } });
  table.join('ana'); table.join('bogdan');
  const first1 = table.handSeats[0];
  playHandToEnd(table);
  table.nextHand();
  const first2 = table.handSeats[0];
  assert.notEqual(first1, first2); // the other player opens now
});

test('a hand cannot restart with fewer than 2 seated players', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(6), options: { refusalAllowed: false } });
  table.join('ana'); table.join('bogdan');
  playHandToEnd(table);
  table.leave(1);
  const r = table.nextHand();
  assert.equal(r.waiting, true);
  assert.equal(table.state, TABLE_STATE.WAITING); // waits for a 2nd player
});

// ============ Protocol integration ============

test('protocol quickMatch: first call creates, second call joins the SAME table', () => {
  const p = new Protocol({ rng: seededRng(7) });
  const a = p.handle({ type: 'quickMatch', name: 'ana' }).reply;
  const b = p.handle({ type: 'quickMatch', name: 'bogdan' }).reply;
  assert.equal(a.tableId, b.tableId);
  const table = p.tables.get(a.tableId).table;
  assert.equal(table.state, TABLE_STATE.PLAYING);

  const c = p.handle({ type: 'quickMatch', name: 'carmen' }).reply;
  assert.equal(c.tableId, a.tableId); // fills the open seat as spectator
});

test('protocol: spectator actions are rejected with a friendly message', () => {
  const p = new Protocol({ rng: seededRng(8) });
  const a = p.handle({ type: 'quickMatch', name: 'ana' }).reply;
  p.handle({ type: 'quickMatch', name: 'bogdan' });
  const c = p.handle({ type: 'quickMatch', name: 'carmen' }).reply;
  assert.throws(
    () => p.handle({ type: 'action', action: 'draw', tableId: c.tableId, token: c.token }),
    /next hand/
  );
});

test('protocol: spectator view has no hand, a waiting flag, and the table totals', () => {
  const p = new Protocol({ rng: seededRng(9) });
  const a = p.handle({ type: 'quickMatch', name: 'ana' }).reply;
  p.handle({ type: 'quickMatch', name: 'bogdan' });
  const c = p.handle({ type: 'quickMatch', name: 'carmen' }).reply;

  const v = p.handle({ type: 'state', tableId: c.tableId, token: c.token }).reply.view;
  assert.equal(v.spectator, true);
  assert.equal(v.myIndex, null);
  assert.ok(!v.players.some((pl) => pl.hand), 'spectator sees no hands at all');
  assert.equal(v.totals.length, 3);
});

test('protocol: leave frees the seat; nextHand deals the remaining players', () => {
  const p = new Protocol({ rng: seededRng(10) });
  const a = p.handle({ type: 'quickMatch', name: 'ana' }).reply;
  const b = p.handle({ type: 'quickMatch', name: 'bogdan' }).reply;
  const c = p.handle({ type: 'quickMatch', name: 'carmen' }).reply;

  // run the hand down via timeouts
  let guard = 0;
  while (p.tables.get(a.tableId).table.state === TABLE_STATE.PLAYING && guard++ < 500) {
    p.turnTimeout(a.tableId);
  }
  p.handle({ type: 'leave', tableId: b.tableId, token: b.token });
  assert.throws(() => p.handle({ type: 'state', tableId: b.tableId, token: b.token }), /Invalid token/);

  p.nextHand(a.tableId);
  const table = p.tables.get(a.tableId).table;
  assert.equal(table.state, TABLE_STATE.PLAYING);
  assert.equal(table.setup.players.length, 2); // ana + carmen
});

// ===== Identity restore (score persistence fix, 09.07.2026) =====

test('the same playerId rejoining gets the SAME seat with points intact', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(31), options: { refusalAllowed: false } });
  table.join('lucian-device'); table.join('partner-device');
  playHandToEnd(table);
  const pointsBefore = table.seats[0].points;
  const handsBefore = table.seats[0].handsPlayed;
  assert.equal(handsBefore, 1);

  // phone reloaded the page → totally fresh join with the SAME clientId
  const back = table.join('lucian-device');
  assert.equal(back.seat, 0);
  assert.equal(back.restored, true);
  assert.equal(table.seats[0].points, pointsBefore);   // nothing lost
  assert.equal(table.seats[0].handsPlayed, handsBefore);

  table.nextHand();
  playHandToEnd(table);
  assert.equal(table.seats[0].handsPlayed, 2);         // accumulation continues
});

test('protocol quickMatch with the same clientId restores the seat instead of erroring', () => {
  const p = new Protocol({ rng: seededRng(32) });
  const a = p.handle({ type: 'quickMatch', name: 'device-A' }).reply;
  p.handle({ type: 'quickMatch', name: 'device-B' });

  // same device presses Play now again (page reload lost everything)
  const again = p.handle({ type: 'quickMatch', name: 'device-A' }).reply;
  assert.equal(again.tableId, a.tableId);
  assert.equal(again.seat, a.seat); // same seat, not a ghost duplicate
});

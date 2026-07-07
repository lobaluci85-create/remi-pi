// test/phase5.test.js — Protocol layer: routing, PRIVACY, sessions, timers.
// The WebSocket transport is thin glue; everything meaningful is tested here.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { Protocol } = require('../src/protocol');
const { TABLE_STATE } = require('../src/table');

function seededRng(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function freshGame(playerCount = 2, options = { refusalAllowed: false }, seed = 3) {
  const p = new Protocol({ rng: seededRng(seed) });
  const { reply: created } = p.handle({ type: 'createTable', playerCount, options });
  const sessions = [];
  let lastBroadcasts = [];
  for (let i = 0; i < playerCount; i++) {
    const { reply, broadcasts } = p.handle({ type: 'joinTable', tableId: created.tableId, name: `p${i}` });
    sessions.push(reply);
    lastBroadcasts = broadcasts;
  }
  return { p, tableId: created.tableId, sessions, lastBroadcasts };
}

// ============ Flow ============

test('create → join fills seats, starts the game, and pushes state to everyone', () => {
  const { p, tableId, sessions, lastBroadcasts } = freshGame(2);
  assert.equal(sessions[0].seat, 0);
  assert.equal(sessions[1].seat, 1);
  assert.equal(lastBroadcasts.length, 2);
  assert.equal(lastBroadcasts[0].view.state, TABLE_STATE.PLAYING);
});

test('actions route to the engine and broadcast fresh views', () => {
  const { p, tableId, sessions } = freshGame(2);
  const me = sessions[0];

  const view0 = p.handle({ type: 'state', tableId, token: me.token }).reply.view;
  const tileId = view0.players[0].hand[0].id;

  const { broadcasts } = p.handle({
    type: 'action', action: 'discard', tableId, token: me.token, tileId,
  });
  assert.equal(broadcasts.length, 2);
  const after = broadcasts.find((b) => b.seat === 0).view;
  assert.equal(after.players[0].handCount, 14);
  assert.equal(after.currentPlayer, 1);
});

test('invalid tokens, unknown tables, and bad actions throw clean errors', () => {
  const { p, tableId, sessions } = freshGame(2);
  assert.throws(() => p.handle({ type: 'state', tableId, token: 'fake' }), /Invalid token/);
  assert.throws(() => p.handle({ type: 'state', tableId: 'nope', token: sessions[0].token }), /Unknown table/);
  assert.throws(() => p.handle({
    type: 'action', action: 'explode', tableId, token: sessions[0].token,
  }), /Unknown action/);
  // engine rule errors surface too (acting out of turn)
  assert.throws(() => p.handle({
    type: 'action', action: 'draw', tableId, token: sessions[1].token,
  }), /Not player 1's turn|Cannot draw/);
});

// ============ PRIVACY — the critical guarantees ============

test('PRIVACY: a seat sees its own tiles but only counts for others', () => {
  const { p, tableId, sessions } = freshGame(2);
  const v0 = p.handle({ type: 'state', tableId, token: sessions[0].token }).reply.view;
  const v1 = p.handle({ type: 'state', tableId, token: sessions[1].token }).reply.view;

  assert.ok(Array.isArray(v0.players[0].hand), 'seat 0 sees own hand');
  assert.equal(v0.players[1].hand, undefined, 'seat 0 must NOT see seat 1 tiles');
  assert.equal(v0.players[1].handCount, 14);

  assert.ok(Array.isArray(v1.players[1].hand));
  assert.equal(v1.players[0].hand, undefined);
});

test('PRIVACY: the stock order is never exposed — only its count', () => {
  const { p, tableId, sessions } = freshGame(2);
  const v = p.handle({ type: 'state', tableId, token: sessions[0].token }).reply.view;
  assert.equal(typeof v.stockCount, 'number');
  assert.equal(v.stock, undefined);
  const raw = JSON.stringify(v);
  // a 2-player game leaves 48+ tiles in the stock; none of their ids may leak
  const engine = p.tables.get(tableId).table.engine;
  for (const tile of engine.stock.slice(0, 5)) {
    assert.ok(!raw.includes(`"${tile.id}"`), `stock tile ${tile.id} leaked into a view`);
  }
});

test('PRIVACY: pair-exchange marks are visible only to the marker; the swap only to participants', () => {
  // find a seed where at least two seats have a pair
  const { countPairs } = require('../src/setup');
  let ctx = null;
  for (let seed = 1; seed < 500 && !ctx; seed++) {
    const p = new Protocol({ rng: seededRng(seed) });
    const { reply: created } = p.handle({
      type: 'createTable', playerCount: 4,
      options: { refusalAllowed: false, pairExchange: true },
    });
    const sessions = [];
    for (let i = 0; i < 4; i++) {
      sessions.push(p.handle({ type: 'joinTable', tableId: created.tableId }).reply);
    }
    const table = p.tables.get(created.tableId).table;
    if (table.state !== TABLE_STATE.EXCHANGE) continue;
    const withPairs = table.setup.players
      .filter((pl) => countPairs(pl.hand).length >= 1).map((pl) => pl.index);
    if (withPairs.length >= 2) ctx = { p, tableId: created.tableId, sessions, table, withPairs };
  }
  assert.ok(ctx, 'expected a seed with 2+ paired hands');
  const { p, tableId, sessions, table, withPairs } = ctx;
  const { countPairs: cp } = require('../src/setup');
  const [sA, sB] = withPairs;
  const sOther = [0, 1, 2, 3].find((x) => x !== sA && x !== sB);

  // seat A marks; the broadcast goes ONLY to seat A
  const pairA = cp(table.setup.players[sA].hand)[0];
  const markResult = p.handle({
    type: 'markPair', tableId, token: sessions[sA].token, tileIds: pairA.map((x) => x.id),
  });
  assert.equal(markResult.broadcasts.length, 1);
  assert.equal(markResult.broadcasts[0].seat, sA);

  // another seat's view shows no marks at all
  const vOther = p.handle({ type: 'state', tableId, token: sessions[sOther].token }).reply.view;
  assert.equal(vOther.marked, false);

  // seat B marks; window expires; only participants get an exchange report
  const pairB = cp(table.setup.players[sB].hand)[0];
  p.handle({ type: 'markPair', tableId, token: sessions[sB].token, tileIds: pairB.map((x) => x.id) });
  p.exchangeTimeout(tableId);

  const vA = p.handle({ type: 'state', tableId, token: sessions[sA].token }).reply.view;
  const vB = p.handle({ type: 'state', tableId, token: sessions[sB].token }).reply.view;
  const vO = p.handle({ type: 'state', tableId, token: sessions[sOther].token }).reply.view;
  assert.ok(vA.exchange, 'participant A gets the private report');
  assert.ok(vB.exchange, 'participant B gets the private report');
  assert.equal(vO.exchange, undefined, 'non-participants must see nothing');
});

// ============ Sessions & timers ============

test('rejoin with the token restores the seat and marks the player connected', () => {
  const { p, tableId, sessions } = freshGame(2);
  p.playerDisconnected(tableId, sessions[1].token, 1000);
  const table = p.tables.get(tableId).table;
  assert.equal(table.seats[1].connected, false);

  const { reply } = p.handle({ type: 'rejoin', tableId, token: sessions[1].token });
  assert.equal(reply.seat, 1);
  assert.equal(table.seats[1].connected, true);
});

test('turn/exchange/refusal timeout hooks are state-guarded no-ops when not applicable', () => {
  const { p, tableId } = freshGame(2);
  // game is PLAYING → exchange/refusal timeouts do nothing
  assert.deepEqual(p.exchangeTimeout(tableId).broadcasts, []);
  assert.deepEqual(p.refusalTimeout(tableId).broadcasts, []);
  // turn timeout auto-plays and broadcasts to both seats
  const r = p.turnTimeout(tableId);
  assert.equal(r.broadcasts.length, 2);
});

test('a full game driven through the protocol reaches FINISHED with scores in the views', () => {
  const { p, tableId } = freshGame(4, { refusalAllowed: false }, 11);
  let guard = 0;
  while (p.tables.get(tableId).table.state === TABLE_STATE.PLAYING && guard++ < 500) {
    p.turnTimeout(tableId);
  }
  const table = p.tables.get(tableId).table;
  assert.equal(table.state, TABLE_STATE.FINISHED);
  const anyToken = [...p.tables.get(tableId).tokens.keys()][0];
  const v = p.handle({ type: 'state', tableId, token: anyToken }).reply.view;
  assert.ok(Array.isArray(v.scores));
  assert.equal(v.scores.length, 4);
});

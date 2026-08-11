// test/phase8.test.js — Tables survive a server restart

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { Protocol } = require('../src/protocol');
const { TABLE_STATE } = require('../src/table');
const {
  serializeTable, deserializeTable, TablePersistence, MemoryTableStore,
} = require('../src/persist');

function seededRng(seed = 42) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

function twoPlayerTable(rng = seededRng(1)) {
  const p = new Protocol({ rng });
  const a = p.handle({ type: 'quickMatch', playerId: 'pi:ana', displayName: 'ana' }).reply;
  const b = p.handle({ type: 'quickMatch', playerId: 'pi:bogdan', displayName: 'bogdan' }).reply;
  return { p, a, b };
}

// ============ Snapshot fidelity ============

test('a mid-game table survives serialize → deserialize intact', () => {
  const { p, a } = twoPlayerTable();
  const table = p.tables.get(a.tableId).table;

  // play a few turns so the state is interesting
  p.turnTimeout(a.tableId);
  p.turnTimeout(a.tableId);

  const before = table.engine;
  const snap = JSON.parse(JSON.stringify(serializeTable(table))); // through real JSON
  const back = deserializeTable(snap);

  assert.equal(back.state, table.state);
  assert.equal(back.engine.currentPlayer, before.currentPlayer);
  assert.equal(back.engine.round, before.round);
  assert.equal(back.engine.phase, before.phase);
  assert.deepEqual(back.engine.stock.map((t) => t.id), before.stock.map((t) => t.id));
  assert.deepEqual(back.engine.chain.map((c) => c.tile.id), before.chain.map((c) => c.tile.id));
  assert.deepEqual(
    back.engine.players.map((pl) => pl.hand.map((t) => t.id)),
    before.players.map((pl) => pl.hand.map((t) => t.id))
  );
  // seat identities and accumulated points come back
  assert.equal(back.seats[0].playerId, 'pi:ana');
  assert.equal(back.seats[1].name, 'bogdan');
});

test('Maps and Sets (obligations, melded tiles) survive the round trip', () => {
  const { p, a } = twoPlayerTable(seededRng(3));
  const table = p.tables.get(a.tableId).table;
  const e = table.engine;
  // fake an obligation + a melded tile, the two structures JSON forgets
  e.mustUseThisTurn.set('red-7-1', { reason: 'chain', index: 0, by: 1 });
  e.meldedThisTurn.add('blue-3-2');

  const back = deserializeTable(JSON.parse(JSON.stringify(serializeTable(table))));
  assert.equal(back.engine.mustUseThisTurn.get('red-7-1').reason, 'chain');
  assert.equal(back.engine.meldedThisTurn.has('blue-3-2'), true);
  assert.ok(back.engine.mustUseThisTurn instanceof Map);
  assert.ok(back.engine.meldedThisTurn instanceof Set);
});

test('a restored engine still enforces the rules (not just data)', () => {
  const { p, a } = twoPlayerTable(seededRng(5));
  const table = p.tables.get(a.tableId).table;
  const back = deserializeTable(JSON.parse(JSON.stringify(serializeTable(table))));

  const wrongSeat = (back.engine.currentPlayer + 1) % 2;
  assert.throws(() => back.engine.drawFromStock(wrongSeat), /turn/i);
  // and the legal player can still act
  const before = back.engine.player(back.engine.currentPlayer).hand.length;
  back.engine.discard(back.engine.currentPlayer, back.engine.player(back.engine.currentPlayer).hand[0].id);
  assert.equal(back.engine.player((back.engine.currentPlayer + 1) % 2).hand.length >= before - 1, true);
});

// ============ Full restart cycle ============

test('RESTART: tables and tokens come back; players resume with the same token', async () => {
  const { p, a, b } = twoPlayerTable(seededRng(7));
  const store = new MemoryTableStore();
  const persist = new TablePersistence(p, store, { debounceMs: 0 });
  p.turnTimeout(a.tableId); // some progress
  await persist.saveAll();

  // --- server dies, a fresh protocol starts up ---
  const p2 = new Protocol({ rng: seededRng(7) });
  const persist2 = new TablePersistence(p2, store, { debounceMs: 0 });
  const count = await persist2.restore();
  assert.equal(count, 1);

  // the old token still works: the player rejoins their seat
  const view = p2.handle({ type: 'state', tableId: a.tableId, token: a.token }).reply.view;
  assert.equal(view.seat, a.seat);
  assert.equal(view.state, TABLE_STATE.PLAYING);
  assert.ok(view.players.some((pl) => pl.name === 'ana'));

  // and play continues normally after the restart
  const t2 = p2.tables.get(a.tableId).table;
  const cur = t2.engine.currentPlayer;
  assert.doesNotThrow(() => p2.turnTimeout(a.tableId));
  assert.notEqual(t2.engine.currentPlayer, cur);
  void b;
});

test('RESTART: accumulated table points are preserved across the restart', async () => {
  const { p, a } = twoPlayerTable(seededRng(11));
  const table = p.tables.get(a.tableId).table;
  let guard = 0;
  while (table.state === TABLE_STATE.PLAYING && guard++ < 500) p.turnTimeout(a.tableId);
  const points = table.seats.map((s) => s && s.points);
  const hands = table.seats.map((s) => s && s.handsPlayed);

  const store = new MemoryTableStore();
  await new TablePersistence(p, store, { debounceMs: 0 }).saveAll();

  const p2 = new Protocol({ rng: seededRng(11) });
  await new TablePersistence(p2, store, { debounceMs: 0 }).restore();
  const t2 = p2.tables.get(a.tableId).table;
  assert.deepEqual(t2.seats.map((s) => s && s.points), points);
  assert.deepEqual(t2.seats.map((s) => s && s.handsPlayed), hands);
});

test('empty tables are dropped instead of saved', async () => {
  const { p, a, b } = twoPlayerTable(seededRng(13));
  const store = new MemoryTableStore();
  const persist = new TablePersistence(p, store, { debounceMs: 0 });
  await persist.saveAll();
  assert.equal((await store.loadAll()).length, 1);

  p.handle({ type: 'leave', tableId: a.tableId, token: a.token });
  p.handle({ type: 'leave', tableId: b.tableId, token: b.token });
  await persist.saveAll();
  assert.equal((await store.loadAll()).length, 0);
});

test('restored players are marked disconnected until they reconnect', async () => {
  const { p, a } = twoPlayerTable(seededRng(17));
  const store = new MemoryTableStore();
  await new TablePersistence(p, store, { debounceMs: 0 }).saveAll();

  const p2 = new Protocol({ rng: seededRng(17) });
  await new TablePersistence(p2, store, { debounceMs: 0 }).restore();
  const t2 = p2.tables.get(a.tableId).table;
  assert.equal(t2.seats[0].connected, false); // grace timer starts fresh on reconnect
});

test('a corrupt or old-version snapshot is skipped, not crashed on', async () => {
  const store = new MemoryTableStore();
  await store.save('broken', { table: { v: 999, junk: true }, tokens: [] });
  await store.save('garbage', { table: null, tokens: [] });
  const p2 = new Protocol({ rng: seededRng(19) });
  const restored = await new TablePersistence(p2, store, { debounceMs: 0 }).restore();
  assert.equal(restored, 0);
  assert.equal(p2.tables.size, 0);
});

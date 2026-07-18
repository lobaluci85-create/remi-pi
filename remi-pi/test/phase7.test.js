// test/phase7.test.js — Pi integration: profiles, badges, auth, names

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { Profiles, computeBadges, BADGES } = require('../src/db');
const { verifyPiToken } = require('../src/piauth');
const { Table, TABLE_STATE } = require('../src/table');
const { Protocol } = require('../src/protocol');

function seededRng(seed = 42) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

// ============ Badges & career profiles ============

test('badge thresholds: 10/50/100/500/1000 hands', () => {
  assert.deepEqual(computeBadges(9), []);
  assert.deepEqual(computeBadges(10), ['rookie']);
  assert.deepEqual(computeBadges(99), ['rookie', 'regular']);
  assert.deepEqual(computeBadges(500), ['rookie', 'regular', 'steady', 'meldmaster']);
  assert.deepEqual(computeBadges(1000), ['rookie', 'regular', 'steady', 'meldmaster', 'legend']);
  assert.equal(BADGES.length, 5);
});

test('career accumulates across hands; new badges are reported once', async () => {
  const p = new Profiles();
  let r;
  for (let i = 0; i < 9; i++) {
    r = await p.recordHandResult({ uid: 'pi:u1', username: 'lucian', points: 100, won: true });
    assert.deepEqual(r.badgesEarned, []);
  }
  r = await p.recordHandResult({ uid: 'pi:u1', username: 'lucian', points: -30, won: false });
  assert.deepEqual(r.badgesEarned, ['rookie']);   // exactly at hand 10
  assert.equal(r.profile.careerPoints, 870);      // 9×100 − 30
  assert.equal(r.profile.handsPlayed, 10);
  assert.equal(r.profile.wins, 9);

  // the badge is NOT re-earned on hand 11
  r = await p.recordHandResult({ uid: 'pi:u1', username: 'lucian', points: 0, won: false });
  assert.deepEqual(r.badgesEarned, []);
});

test('negative careers are allowed (remi is cruel)', async () => {
  const p = new Profiles();
  const r = await p.recordHandResult({ uid: 'pi:u2', username: 'ghinionist', points: -400, won: false });
  assert.equal(r.profile.careerPoints, -400);
});

// ============ Pi token verification ============

test('verifyPiToken accepts a valid token and returns the identity', async () => {
  const fakeFetch = async (url, opts) => {
    assert.match(url, /api\.minepi\.com\/v2\/me/);
    assert.equal(opts.headers.Authorization, 'Bearer good-token');
    return { ok: true, json: async () => ({ uid: 'uid-77', username: 'lobaluci' }) };
  };
  const me = await verifyPiToken('good-token', fakeFetch);
  assert.deepEqual(me, { uid: 'uid-77', username: 'lobaluci' });
});

test('verifyPiToken rejects bad tokens and empty tokens', async () => {
  await assert.rejects(
    () => verifyPiToken('bad', async () => ({ ok: false, status: 401 })),
    /rejected \(401\)/
  );
  await assert.rejects(() => verifyPiToken('', async () => ({})), /Missing/);
});

// ============ Names travel through table → views → players ============

test('display names reach every player card and the totals', () => {
  const { viewFor } = require('../src/views');
  const table = new Table({ quickMatch: true, rng: seededRng(9), options: { refusalAllowed: false } });
  table.join('pi:aaa', 'lucian');
  table.join('pi:bbb', 'maria');
  const v = viewFor(table, 0);
  assert.equal(v.players[0].name, 'lucian');
  assert.equal(v.players[1].name, 'maria');
  assert.deepEqual(v.totals.map((t) => t.name), ['lucian', 'maria']);
});

test('identity restore keeps the name and can update it', () => {
  const table = new Table({ quickMatch: true, rng: seededRng(10), options: { refusalAllowed: false } });
  table.join('pi:aaa', 'lucian');
  table.join('pi:bbb', 'maria');
  const back = table.join('pi:aaa', 'lucian_updated');
  assert.equal(back.restored, true);
  assert.equal(table.seats[0].name, 'lucian_updated');
});

test('protocol passes playerId + displayName into quick-match seats', () => {
  const p = new Protocol({ rng: seededRng(11) });
  p.handle({ type: 'quickMatch', playerId: 'pi:xyz', displayName: 'pioneer_ro', name: 'fallback' });
  const entry = [...p.tables.values()][0];
  assert.equal(entry.table.seats[0].playerId, 'pi:xyz');
  assert.equal(entry.table.seats[0].name, 'pioneer_ro');
});

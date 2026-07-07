// src/validator.js — Valid formations (§4) + initial meld values (§5)
// RO terms: suită = run, terță = group, etalare = meld(ing), formație = formation

/**
 * RUN ("suită"): minimum 3 consecutive tiles, same color.
 * 1 may sit at the start (1-2-3) or after 13 (12-13-1). Never 13-1-2.
 * Tiles are given IN PLACEMENT ORDER (jokers in their positions).
 *
 * Returns { valid, reason?, resolved? } — resolved = what each tile
 * represents (jokers receive the number + color of the replaced tile).
 */
function validateRun(tiles) {
  if (tiles.length < 3) return invalid('A run has at least 3 tiles');

  const reals = tiles.filter((t) => !t.isJoker);
  const jokers = tiles.length - reals.length;
  const err = checkJokers(reals.length, jokers);
  if (err) return invalid(err);

  const color = reals[0].color;
  if (!reals.every((t) => t.color === color)) {
    return invalid('All tiles in a run must share one color');
  }

  // Possible starting value for position 0: each real tile at position i
  // forces start = value(tile) - i. Tile 1 may count as 1 or 14.
  const starts = new Set();
  const firstRealIdx = tiles.findIndex((t) => !t.isJoker);
  const candidates = tiles[firstRealIdx].number === 1
    ? [1 - firstRealIdx, 14 - firstRealIdx]
    : [tiles[firstRealIdx].number - firstRealIdx];

  for (const start of candidates) {
    if (sequenceFits(tiles, start)) starts.add(start);
  }
  if (starts.size === 0) {
    return invalid('Tiles do not form a valid consecutive sequence');
  }

  const start = Math.min(...starts); // prefer the "low" 1 when both fit
  const resolved = tiles.map((t, i) => {
    const value = start + i;
    return {
      tile: t,
      number: value === 14 ? 1 : value,
      positionValue: value, // 14 = "1 after 13"
      color,
    };
  });
  return { valid: true, type: 'run', resolved };
}

function sequenceFits(tiles, start) {
  if (start < 1) return false;
  const end = start + tiles.length - 1;
  // 1..13 normally; 14 allowed ONLY as the last position (…-12-13-1). Never 13-1-2.
  if (end > 14) return false;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    if (t.isJoker) continue;
    const expected = start + i;
    const expectedNumber = expected === 14 ? 1 : expected;
    if (expected === 14 && i !== tiles.length - 1) return false;
    if (t.number !== expectedNumber) return false;
  }
  return true;
}

/**
 * GROUP ("terță"): 3–4 tiles with the same number, DIFFERENT colors.
 * With 2 jokers you would need at least 4 real tiles → impossible in a
 * group (max 4 tiles total), so at most 1 joker per group — this falls
 * out of the joker rule naturally.
 */
function validateGroup(tiles) {
  if (tiles.length < 3 || tiles.length > 4) {
    return invalid('A group has 3 or 4 tiles');
  }

  const reals = tiles.filter((t) => !t.isJoker);
  const jokers = tiles.length - reals.length;
  const err = checkJokers(reals.length, jokers);
  if (err) return invalid(err);

  const number = reals[0].number;
  if (!reals.every((t) => t.number === number)) {
    return invalid('All tiles in a group must share one number');
  }

  const colors = reals.map((t) => t.color);
  if (new Set(colors).size !== colors.length) {
    return invalid('Colors in a group must be different');
  }

  const resolved = tiles.map((t) => ({
    tile: t,
    number,
    color: t.isJoker ? null : t.color, // a joker may take any free color
  }));
  return { valid: true, type: 'group', resolved };
}

/** Joker rule (§4): 1 joker → min 2 real tiles; 2 jokers → min 4 real tiles. */
function checkJokers(reals, jokers) {
  if (jokers > 2) return 'At most 2 jokers per formation';
  if (jokers === 1 && reals < 2) return 'With 1 joker: at least 2 real tiles';
  if (jokers === 2 && reals < 4) return 'With 2 jokers: at least 4 real tiles';
  return null;
}

/** Try both types — useful for generic validation on the server. */
function validateFormation(tiles) {
  const run = validateRun(tiles);
  if (run.valid) return run;
  const group = validateGroup(tiles);
  if (group.valid) return group;
  return invalid(`Not a run (${run.reason}) and not a group (${group.reason})`);
}

/**
 * VALUE of a formation at INITIAL MELD (§5):
 *   2–9 = 5 | 10–13 = 10 | 1 in 1-2-3 = 5 | 1 in 12-13-1 = 10
 *   1 in a group = 25 | Joker = value of the replaced tile
 */
function initialMeldValue(formation) {
  if (!formation.valid) throw new Error('Invalid formation');
  let total = 0;
  for (const r of formation.resolved) {
    total += tileValue(r, formation.type);
  }
  return total;
}

function tileValue(resolved, type) {
  const n = resolved.number;
  if (n === 1) {
    if (type === 'group') return 25;
    return resolved.positionValue === 14 ? 10 : 5; // 12-13-1 vs 1-2-3
  }
  if (n >= 2 && n <= 9) return 5;
  return 10; // 10–13
}

/**
 * INITIAL MELD (§5): minimum 45 points + at least one run is mandatory.
 * A group of 1s (75p) does NOT allow melding without a run — confirmed.
 */
function validateInitialMeld(formations) {
  const validated = formations.map((f) => validateFormation(f));
  const bad = validated.find((v) => !v.valid);
  if (bad) return { valid: false, reason: bad.reason };

  if (!validated.some((v) => v.type === 'run')) {
    return { valid: false, reason: 'Initial meld requires at least one run' };
  }

  const total = validated.reduce((s, v) => s + initialMeldValue(v), 0);
  if (total < 45) {
    return { valid: false, reason: `Only ${total} points — minimum is 45`, total };
  }
  return { valid: true, total, formations: validated };
}

function invalid(reason) {
  return { valid: false, reason };
}

module.exports = {
  validateRun,
  validateGroup,
  validateFormation,
  initialMeldValue,
  validateInitialMeld,
};

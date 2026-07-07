// src/scoring.js — Final scoring (Rulebook §8)
// RO terms: punctaj = score, bonus atu = trump bonus, neetalat = unmelded

const { STATUS } = require('./engine');

/**
 * Post-meld tile values (§5 retroactive / §8):
 *   1 = 25 | Joker = 50 | 2–9 = 5 | 10–13 = 10
 * Hand tiles subtract at the same values (1 in hand = −25; ⚠️ joker in
 * hand = −50 by symmetry — the rulebook lists only the 1 explicitly).
 */
function tileScoreValue(tile) {
  if (tile.isJoker) return 50;
  if (tile.number === 1) return 25;
  if (tile.number >= 2 && tile.number <= 9) return 5;
  return 10; // 10–13
}

const CLOSING_BONUS = 50;        // §7
const TRUMP_BONUS = 50;          // §2
const UNMELDED_PENALTY = 100;    // §8
const BOARD_CLOSE_BONUS = 400;   // §7b — replaces normal scoring
const ABANDON_PENALTY = 200;     // §9 — disconnect/abandon, replaces normal scoring

/** Find who holds the tile identical to the trump (the other copy). */
function findTrumpHolder(engine) {
  const trump = engine.trump.tile;
  const matches = (t) =>
    trump.isJoker ? t.isJoker && t.id !== trump.id
                  : t.number === trump.number && t.color === trump.color && t.id !== trump.id;

  // melded/attached contributions count (§2: must meld to keep the bonus)
  for (const f of engine.table) {
    for (const tile of f.tiles) {
      if (matches(tile)) return { player: f.contributions[tile.id], melded: true };
    }
  }
  for (const p of engine.players) {
    const held = p.hand.find(matches);
    if (held) return { player: p.index, melded: false };
  }
  return null; // still in stock or in the chain → no bonus
}

/**
 * Compute final scores for a finished game.
 * Returns [{ player, base, bonuses: {...}, multiplier, total }]
 */
function computeScores(engine) {
  if (engine.status === STATUS.ACTIVE) {
    throw new Error('The game is not over yet');
  }

  const closed = engine.status === STATUS.CLOSED;
  const trumpHolder = findTrumpHolder(engine);

  return engine.players.map((p) => {
    const bonuses = {};
    let base = 0;

    const isBoardWinner = closed && engine.boardClose && engine.winner === p.index;
    const isUnmeldedLoser = closed && !p.hasMelded && engine.winner !== p.index;

    if (p.eliminated) {
      // §9: disconnect/abandon penalty replaces normal scoring
      base = -ABANDON_PENALTY;
      bonuses.abandoned = -ABANDON_PENALTY;
    } else if (isBoardWinner) {
      // §7b: fixed bonus replaces normal scoring
      base = BOARD_CLOSE_BONUS;
      bonuses.boardClose = BOARD_CLOSE_BONUS;
    } else if (isUnmeldedLoser) {
      // §8: unmelded when someone closes → flat −100, hand not counted
      base = -UNMELDED_PENALTY;
      bonuses.unmelded = -UNMELDED_PENALTY;
    } else {
      // melded tiles + attached tiles (recovered per contributor, §6/§8)
      for (const f of engine.table) {
        for (const tile of f.tiles) {
          if (f.contributions[tile.id] === p.index) base += tileScoreValue(tile);
        }
      }
      // minus tiles left in hand
      for (const tile of p.hand) base -= tileScoreValue(tile);

      if (closed && engine.winner === p.index) {
        base += CLOSING_BONUS; // §7
        bonuses.closing = CLOSING_BONUS;
      }
    }

    // §2 trump bonus: +50 to the holder (announced automatically online).
    // Unmelded holder when someone closes: −100 + 50 = −50 net (§8 formula).
    if (trumpHolder && trumpHolder.player === p.index && !isBoardWinner && !p.eliminated) {
      base += TRUMP_BONUS;
      bonuses.trump = TRUMP_BONUS;
    }

    // Multipliers (§8): double game ×2 for everyone; closing with a joker
    // ×2 for the closer; they stack (×4).
    // ✅ The abandon penalty (§9) is administrative — always flat −200.
    let multiplier = 1;
    if (!p.eliminated) {
      if (engine.doubleGame) multiplier *= 2;
      if (closed && engine.closedWithJoker && engine.winner === p.index) multiplier *= 2;
    }

    return {
      player: p.index,
      base,
      bonuses,
      multiplier,
      total: base * multiplier,
    };
  });
}

module.exports = { computeScores, tileScoreValue, findTrumpHolder,
  CLOSING_BONUS, TRUMP_BONUS, UNMELDED_PENALTY, BOARD_CLOSE_BONUS };

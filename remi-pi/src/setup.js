// src/setup.js — Game setup (Rulebook §2)
// Shuffle, 15 piles × 7, trump (atu), dealing 15/14, pairs (duble).
// RO terms: grămadă = pile, atu = trump, dublă = pair, stivă = stock, mână = hand

const { createDeck, tilesIdentical } = require('./tiles');

/**
 * Fisher–Yates shuffle. rng is injectable for deterministic tests
 * (default Math.random; production server will use crypto).
 */
function shuffle(tiles, rng = Math.random) {
  const t = tiles.slice();
  for (let i = t.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [t[i], t[j]] = [t[j], t[i]];
  }
  return t;
}

/** 15 face-down piles of 7 tiles each + 1 leftover tile. */
function buildPiles(shuffledTiles) {
  if (shuffledTiles.length !== 106) {
    throw new Error(`Invalid deck: ${shuffledTiles.length} tiles (must be 106)`);
  }
  const piles = [];
  for (let p = 0; p < 15; p++) {
    piles.push(shuffledTiles.slice(p * 7, p * 7 + 7));
  }
  const leftoverTile = shuffledTiles[105];
  return { piles, leftoverTile };
}

/**
 * Determine the trump — "atu" (§2 item 2):
 * - the leftover tile is turned face up → it is the trump
 * - count N piles (N = tile's number); the top tile of pile N moves
 *   onto pile N+1; the trump stays visible on pile N
 * - double game if the turned tile is a 1 or a Joker (§2 item 4)
 *
 * ✅ CONFIRMED: if the turned tile is a Joker, it is placed on the first
 * pile in line (pile 1), and the moved tile goes onto pile 2.
 *
 * Piles are 0-indexed internally; "pile N" in the rulebook = index N-1.
 * N can only be 1–13, so pile N+1 always exists (at most pile 14).
 */
function determineTrump(piles, leftoverTile) {
  const n = leftoverTile.isJoker ? 1 : leftoverTile.number;
  const trumpPileIndex = n - 1;
  const nextPileIndex = trumpPileIndex + 1;

  const newPiles = piles.map((p) => p.slice());
  const movedTile = newPiles[trumpPileIndex].shift(); // top tile of pile N
  newPiles[nextPileIndex].unshift(movedTile);         // goes on top of pile N+1

  return {
    piles: newPiles,
    trump: {
      tile: leftoverTile,          // stays visible on pile N (§7: usable only at closing)
      pileIndex: trumpPileIndex,
      eightTilePileIndex: nextPileIndex, // the 8-tile pile — goes to the first player
    },
    doubleGame: leftoverTile.isJoker || leftoverTile.number === 1,
  };
}

/**
 * Dealing (§2 item 3): the first player receives 15 tiles — they take
 * the 8-tile pile (the one that received the moved tile during trump
 * determination) plus a normal 7-tile pile. Everyone else takes two
 * 7-tile piles (14 tiles).
 *
 * The trump pile is NOT dealt — it stays in the stock with the trump
 * on top, unusable until closing (§7).
 *
 * Draw stock = the undealt piles, in order; the trump pile goes LAST
 * into the stock (the trump tile itself is kept separate, on top).
 */
function deal(piles, trump, playerCount) {
  if (playerCount < 2 || playerCount > 4) {
    throw new Error('Player count must be 2, 3 or 4');
  }

  // Piles available for dealing: all except the trump pile
  // and the 8-tile pile (reserved for the first player).
  const available = [];
  for (let i = 0; i < piles.length; i++) {
    if (i !== trump.pileIndex && i !== trump.eightTilePileIndex) available.push(i);
  }

  const players = [];
  let cursor = 0;

  // First player: the 8-tile pile + one 7-tile pile = 15 tiles
  players.push({
    index: 0,
    hand: [...piles[trump.eightTilePileIndex], ...piles[available[cursor]]],
  });
  cursor += 1;

  // Everyone else: two 7-tile piles = 14 tiles
  for (let p = 1; p < playerCount; p++) {
    const hand = [
      ...piles[available[cursor]],
      ...piles[available[cursor + 1]],
    ];
    players.push({ index: p, hand });
    cursor += 2;
  }

  // Stock: remaining piles in order, trump pile at the bottom
  const stock = [];
  for (let i = cursor; i < available.length; i++) {
    stock.push(...piles[available[i]]);
  }
  stock.push(...piles[trump.pileIndex]);

  return { players, stock, trump };
}

/**
 * Count pairs ("duble") in a hand — a pair = 2 identical tiles (number + color).
 * ✅ CONFIRMED: jokers never form a pair (enforced in tilesIdentical).
 */
function countPairs(hand) {
  const pairs = [];
  const used = new Set();
  for (let i = 0; i < hand.length; i++) {
    if (used.has(i)) continue;
    for (let k = i + 1; k < hand.length; k++) {
      if (used.has(k)) continue;
      if (tilesIdentical(hand[i], hand[k])) {
        pairs.push([hand[i], hand[k]]);
        used.add(i);
        used.add(k);
        break;
      }
    }
  }
  return pairs;
}

/**
 * ✅ CONFIRMED — Table options for pairs (set when the table is created):
 *   refusalAllowed: with 3+ pairs a player may refuse the game
 *                   (reshuffle, next game is double)
 *   pairExchange:   pairs may enter the player-to-player exchange (differentiator)
 * Both may be active at once — the player with 3+ pairs chooses.
 */
const DEFAULT_TABLE_OPTIONS = {
  refusalAllowed: true,   // classic rule
  pairExchange: false,    // differentiator — default OFF (Rummy 45 compatibility)
};

/** A player with 3+ pairs may refuse the game, if the table allows it (§2). */
function canRefuseGame(hand, options = DEFAULT_TABLE_OPTIONS) {
  return options.refusalAllowed && countPairs(hand).length >= 3;
}

/** Orchestrator: a complete new game, ready for the first turn. */
function newGame(playerCount, rng = Math.random, options = {}) {
  const opts = { ...DEFAULT_TABLE_OPTIONS, ...options };
  const deck = createDeck();
  const shuffled = shuffle(deck, rng);
  const { piles, leftoverTile } = buildPiles(shuffled);
  const { piles: pilesAfterTrump, trump, doubleGame } = determineTrump(piles, leftoverTile);
  const { players, stock } = deal(pilesAfterTrump, trump, playerCount);
  return {
    players,
    stock,
    trump,
    doubleGame,
    options: opts,
    refusalEligible: players
      .filter((p) => canRefuseGame(p.hand, opts))
      .map((p) => p.index),
    pairExchangeActive: opts.pairExchange,
  };
}

module.exports = {
  shuffle,
  buildPiles,
  determineTrump,
  deal,
  countPairs,
  canRefuseGame,
  newGame,
  DEFAULT_TABLE_OPTIONS,
};

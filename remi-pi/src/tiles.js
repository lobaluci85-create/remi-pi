// src/tiles.js — Game set (Rulebook §1)
// 106 tiles: 1–13 × 4 colors × 2 sets (104) + 2 jokers
// RO terms: piesă = tile, culoare = color, set de joc = game set

const COLORS = ['red', 'yellow', 'blue', 'black'];

/**
 * Create a tile.
 * @param {number|null} number 1–13, or null for a joker
 * @param {string|null} color one of COLORS, or null for a joker
 * @param {number} copy 1 or 2 (which duplicate set)
 */
function createTile(number, color, copy) {
  const isJoker = number === null;
  return {
    id: isJoker ? `joker-${copy}` : `${color}-${number}-${copy}`,
    number,
    color,
    isJoker,
  };
}

/** Create the full unshuffled set of 106 tiles. */
function createDeck() {
  const deck = [];
  for (let copy = 1; copy <= 2; copy++) {
    for (const color of COLORS) {
      for (let number = 1; number <= 13; number++) {
        deck.push(createTile(number, color, copy));
      }
    }
  }
  deck.push(createTile(null, null, 1));
  deck.push(createTile(null, null, 2));
  return deck;
}

/**
 * Two tiles are identical (number + color) — used for pairs ("duble").
 * Jokers never count as identical (confirmed rule: jokers form no pair).
 */
function tilesIdentical(a, b) {
  if (a.isJoker || b.isJoker) return false;
  return a.number === b.number && a.color === b.color;
}

module.exports = { COLORS, createTile, createDeck, tilesIdentical };

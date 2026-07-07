// src/views.js — Per-seat sanitized game views.
// SECURITY RULE: a client must never receive another player's hand tiles
// or the stock order. Everything a modified client could exploit stays
// server-side; each seat gets only what a player at a physical table sees.

const { TABLE_STATE } = require('./table');

/** Public shape of a tile (already visible to everyone). */
function publicTile(tile) {
  return { id: tile.id, number: tile.number, color: tile.color, isJoker: tile.isJoker };
}

/** What `seat` is allowed to see right now. */
function viewFor(table, seat) {
  const base = {
    state: table.state,
    seat,
    playerCount: table.playerCount,
    options: table.options,
  };

  if (table.state === TABLE_STATE.WAITING) {
    return { ...base, seatsFilled: table.seats.length };
  }

  const players = table.setup.players.map((p, i) => {
    const engineP = table.engine ? table.engine.player(i) : null;
    const hand = engineP ? engineP.hand : p.hand;
    return {
      index: i,
      handCount: hand.length,                    // count only for others
      hand: i === seat ? hand.map(publicTile) : undefined, // full hand only for self
      hasMelded: engineP ? engineP.hasMelded : false,
      eliminated: engineP ? engineP.eliminated : false,
      connected: table.seats[i] ? table.seats[i].connected : true,
    };
  });

  const view = {
    ...base,
    players,
    doubleGame: table.setup.doubleGame,
    trump: publicTile(table.setup.trump.tile),   // face up — public
  };

  if (table.state === TABLE_STATE.REFUSAL) {
    // only tell each seat about THEIR eligibility; not who else can refuse
    view.canRefuse = table.setup.refusalEligible.includes(seat);
    return view;
  }

  if (table.state === TABLE_STATE.EXCHANGE) {
    view.exchangeOpen = true;
    view.marked = table.markedPairs.has(seat);   // own mark only — secrecy
    return view;
  }

  // PLAYING / FINISHED
  const e = table.engine;
  view.currentPlayer = e.currentPlayer;
  view.phase = e.phase;
  view.round = e.round;
  view.stockCount = e.stock.length;              // count, never the order
  view.chain = e.chain.map((c) => ({
    playerIndex: c.playerIndex,
    tile: publicTile(c.tile),
    initial: c.initial,
  }));
  view.table = e.table.map((f, idx) => ({
    index: idx,
    owner: f.owner,
    type: f.type,
    tiles: f.tiles.map(publicTile),
  }));
  view.trumpTaken = e.trumpTakenBy !== null;
  view.status = e.status;
  view.legalActions = e.status === 'active' ? e.legalActions(seat) : [];

  // own private exchange report (post-swap), if any
  if (table.exchangeReport && table.exchangeReport.has(seat)) {
    view.exchange = table.exchangeReport.get(seat);
  }

  if (table.state === TABLE_STATE.FINISHED) {
    view.winner = e.winner;
    view.scores = table.scores;
    view.boardClose = e.boardClose;
    view.closedWithJoker = e.closedWithJoker;
  }
  return view;
}

module.exports = { viewFor, publicTile };

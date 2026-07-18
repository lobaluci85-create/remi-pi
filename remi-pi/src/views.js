// src/views.js — Per-seat sanitized game views.
// SECURITY RULE: a client must never receive another player's hand tiles
// or the stock order. Everything a modified client could exploit stays
// server-side; each seat gets only what a player at a physical table sees.

const { TABLE_STATE } = require('./table');
const { findTrumpHolder, tileScoreValue } = require('./scoring');

/** Public shape of a tile (already visible to everyone). */
function publicTile(tile) {
  return { id: tile.id, number: tile.number, color: tile.color, isJoker: tile.isJoker };
}

/** What `seat` (a TABLE seat) is allowed to see right now. */
function viewFor(table, seat) {
  const myIndex = table.engineIndexOf(seat); // engine index this hand; −1 = spectator
  const base = {
    state: table.state,
    seat,
    myIndex: myIndex >= 0 ? myIndex : null,
    spectator: myIndex < 0,
    quickMatch: !!table.quickMatch,
    playerCount: table.playerCount,
    options: table.options,
    totals: table.seats
      .map((st, i) => st && { seat: i, name: st.name || null, points: st.points, hands: st.handsPlayed, connected: st.connected, waiting: !!st.waiting })
      .filter(Boolean),
  };

  if (table.state === TABLE_STATE.WAITING || !table.setup) {
    return { ...base, seatsFilled: table.seats.filter(Boolean).length };
  }

  const players = table.setup.players.map((p, i) => {
    const engineP = table.engine ? table.engine.player(i) : null;
    const hand = engineP ? engineP.hand : p.hand;
    const tableSeat = table.handSeats ? table.handSeats[i] : i;
    let meldedPoints = 0;
    if (table.engine) {
      for (const f of table.engine.table) {
        for (const tile of f.tiles) if (f.contributions[tile.id] === i) meldedPoints += tileScoreValue(tile);
      }
    }
    return {
      index: i,
      tableSeat,
      name: table.seats[tableSeat] ? (table.seats[tableSeat].name || null) : null,
      me: i === myIndex,
      meldedPoints,
      // opponents' counts stay hidden until the "final tiles" zone (≤3)
      handCount: (i === myIndex || hand.length <= 3) ? hand.length : null,
      hand: i === myIndex ? hand.map(publicTile) : undefined,
      hasMelded: engineP ? engineP.hasMelded : false,
      eliminated: engineP ? engineP.eliminated : false,
      connected: table.seats[tableSeat] ? table.seats[tableSeat].connected : true,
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
    view.canRefuse = myIndex >= 0 && table.setup.refusalEligible.includes(myIndex);
    // you decide with your tiles in front of you, like at the table
    if (myIndex >= 0) view.myHand = table.setup.players[myIndex].hand.map(publicTile);
    return view;
  }

  if (table.state === TABLE_STATE.EXCHANGE) {
    view.exchangeOpen = true;
    view.marked = myIndex >= 0 && table.markedPairs.has(myIndex); // own mark only — secrecy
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
  // pending must-use tiles for the CURRENT player (return button in the UI)
  if (myIndex >= 0 && e.currentPlayer === myIndex && e.mustUseThisTurn.size > 0) {
    view.mustUse = [...e.mustUseThisTurn.keys()];
  }
  // §2: the trump ("atu") holder is announced — the system does it automatically
  const th = findTrumpHolder(e);
  view.trumpHolderIndex = th ? th.player : null;
  // running melded points for THIS viewer (final §8 values)
  if (myIndex >= 0) {
    let pts = 0;
    for (const f of e.table) {
      for (const tile of f.tiles) if (f.contributions[tile.id] === myIndex) pts += tileScoreValue(tile);
    }
    view.myMeldedPoints = pts;
  }
  view.status = e.status;
  view.legalActions = (e.status === 'active' && myIndex >= 0) ? e.legalActions(myIndex) : [];

  // own private exchange report (post-swap), if any
  if (myIndex >= 0 && table.exchangeReport && table.exchangeReport.has(myIndex)) {
    view.exchange = table.exchangeReport.get(myIndex);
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

// src/db.js — Player profiles: career points, hands, wins, badges.
// Uses PostgreSQL when DATABASE_URL is present (Railway); otherwise a
// clean in-memory fallback so tests and local play work without a DB.

const BADGES = [
  { hands: 10,   id: 'rookie',     en: 'Rookie',       ro: 'Ucenic',              icon: '🂠' },
  { hands: 50,   id: 'regular',    en: 'Regular',      ro: 'Jucător de club',     icon: '🀄' },
  { hands: 100,  id: 'steady',     en: 'Steady Hand',  ro: 'Mână sigură',         icon: '✋' },
  { hands: 500,  id: 'meldmaster', en: 'Meld Master',  ro: 'Maestrul etalării',   icon: '👑' },
  { hands: 1000, id: 'legend',     en: 'Legend',       ro: 'Legendă de club',     icon: '🏆' },
];

function computeBadges(handsPlayed) {
  return BADGES.filter((b) => handsPlayed >= b.hands).map((b) => b.id);
}

// ---------- storage backends ----------

class MemoryStore {
  constructor() { this.rows = new Map(); }
  async get(uid) { return this.rows.get(uid) || null; }
  async upsert(row) { this.rows.set(row.uid, row); return row; }
}

class PgStore {
  constructor() {
    // lazy-require so environments without the package still run the memory path
    const { Pool } = require('pg');
    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes('railway') ? { rejectUnauthorized: false } : undefined,
    });
    this.ready = this.pool.query(`
      CREATE TABLE IF NOT EXISTS profiles (
        uid TEXT PRIMARY KEY,
        username TEXT,
        career_points BIGINT NOT NULL DEFAULT 0,
        hands_played INT NOT NULL DEFAULT 0,
        wins INT NOT NULL DEFAULT 0,
        badges JSONB NOT NULL DEFAULT '[]',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
  }
  async get(uid) {
    await this.ready;
    const r = await this.pool.query('SELECT * FROM profiles WHERE uid = $1', [uid]);
    if (!r.rows[0]) return null;
    const row = r.rows[0];
    return {
      uid: row.uid, username: row.username,
      careerPoints: Number(row.career_points),
      handsPlayed: row.hands_played, wins: row.wins,
      badges: row.badges,
    };
  }
  async upsert(row) {
    await this.ready;
    await this.pool.query(`
      INSERT INTO profiles (uid, username, career_points, hands_played, wins, badges, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6, now())
      ON CONFLICT (uid) DO UPDATE SET
        username = EXCLUDED.username,
        career_points = EXCLUDED.career_points,
        hands_played = EXCLUDED.hands_played,
        wins = EXCLUDED.wins,
        badges = EXCLUDED.badges,
        updated_at = now()
    `, [row.uid, row.username, row.careerPoints, row.handsPlayed, row.wins, JSON.stringify(row.badges)]);
    return row;
  }
}

class Profiles {
  constructor(store) {
    this.store = store ||
      (process.env.DATABASE_URL ? new PgStore() : new MemoryStore());
  }

  async getProfile(uid) {
    return (await this.store.get(uid)) || {
      uid, username: null, careerPoints: 0, handsPlayed: 0, wins: 0, badges: [],
    };
  }

  /** Called once per finished hand per Pi player. Returns any NEW badges. */
  async recordHandResult({ uid, username, points, won }) {
    const p = await this.getProfile(uid);
    const before = new Set(p.badges);
    p.username = username || p.username;
    p.careerPoints += points;
    p.handsPlayed += 1;
    if (won) p.wins += 1;
    p.badges = computeBadges(p.handsPlayed);
    await this.store.upsert(p);
    const earned = p.badges.filter((b) => !before.has(b));
    return { profile: p, badgesEarned: earned };
  }

  async touch(uid, username) {
    const p = await this.getProfile(uid);
    p.username = username || p.username;
    await this.store.upsert(p);
    return p;
  }
}

module.exports = { Profiles, MemoryStore, BADGES, computeBadges };

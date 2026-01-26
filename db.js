const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, 'data.db');
const db = new Database(dbPath);

// Enable foreign keys
db.pragma('foreign_keys = ON');

// Create tweets table
db.exec(`
  CREATE TABLE IF NOT EXISTS tweets (
    tweet_id TEXT PRIMARY KEY,
    username TEXT,
    user_id TEXT,
    created_at TEXT,
    text TEXT,
    url TEXT,
    raw_json TEXT
  )
`);

// Create bets table
db.exec(`
  CREATE TABLE IF NOT EXISTS bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tweet_id TEXT,
    bettor_name TEXT,
    sport TEXT,
    description TEXT,
    book TEXT,
    risk_units REAL,
    to_win_units REAL,
    odds TEXT,
    bet_date TEXT,
    result TEXT,
    raw_extraction_json TEXT,
    created_at TEXT,
    username TEXT,
    FOREIGN KEY(tweet_id) REFERENCES tweets(tweet_id)
  )
`);

// Create indexes
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_bets_username ON bets(username);
  CREATE INDEX IF NOT EXISTS idx_bets_bet_date ON bets(bet_date);
  CREATE INDEX IF NOT EXISTS idx_tweets_username ON tweets(username);
`);

// Create unique index for deduplication
// Note: SQLite treats NULL as distinct in unique constraints, so we handle duplicates in code
// This index helps with lookups but we also check before insert
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_bets_unique 
  ON bets(tweet_id, description, odds, risk_units, to_win_units)
`);

// Prepared statements
const insertTweet = db.prepare(`
  INSERT OR IGNORE INTO tweets (tweet_id, username, user_id, created_at, text, url, raw_json)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const insertBet = db.prepare(`
  INSERT INTO bets (
    tweet_id, bettor_name, sport, description, book, risk_units, to_win_units,
    odds, bet_date, result, raw_extraction_json, created_at, username
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const getBetsByUsername = db.prepare(`
  SELECT bettor_name, sport, description, book, risk_units, to_win_units, odds, bet_date, result
  FROM bets
  WHERE username = ?
  ORDER BY bet_date DESC, id DESC
  LIMIT 300
`);

const getTweetById = db.prepare(`
  SELECT tweet_id FROM tweets WHERE tweet_id = ?
`);

module.exports = {
  db,
  insertTweet,
  insertBet,
  getBetsByUsername,
  getTweetById
};

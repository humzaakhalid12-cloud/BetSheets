const { Pool } = require('pg');

// Parse connection string from environment or use provided one
const connectionString = process.env.DATABASE_URL || 'postgres://417dfd7c967e23d547c475a804a4109a4063ac1e0c954c692fbb058a8c6e121d:sk_Y3JqlRv3zLCz9IBcIjp20@db.prisma.io:5432/postgres?sslmode=require';

const pool = new Pool({
  connectionString,
  ssl: {
    rejectUnauthorized: false
  }
});

// Test connection
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('Database connection error:', err);
  } else {
    console.log('Connected to PostgreSQL database');
  }
});

// Initialize database schema
async function initializeDatabase() {
  const client = await pool.connect();
  try {
    // Create tweets table
    await client.query(`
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
    await client.query(`
      CREATE TABLE IF NOT EXISTS bets (
        id SERIAL PRIMARY KEY,
        tweet_id TEXT,
        bettor_name TEXT,
        sport TEXT,
        description TEXT,
        book TEXT,
        risk_units DOUBLE PRECISION,
        to_win_units DOUBLE PRECISION,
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
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_bets_username ON bets(username);
      CREATE INDEX IF NOT EXISTS idx_bets_bet_date ON bets(bet_date);
      CREATE INDEX IF NOT EXISTS idx_tweets_username ON tweets(username);
    `);

    // Create unique constraint for deduplication
    // Note: PostgreSQL treats NULL as distinct in unique constraints
    // We'll handle duplicates in the application code by catching unique violations
    try {
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_bets_unique 
        ON bets(tweet_id, description, odds, risk_units, to_win_units)
      `);
    } catch (error) {
      // Index might already exist with different definition, ignore
      if (!error.message.includes('already exists')) {
        throw error;
      }
    }
  } finally {
    client.release();
  }
}

// Initialize on module load
initializeDatabase().catch(err => {
  console.error('Error initializing database:', err);
});

// Database operation functions
async function insertTweet(tweetId, username, userId, createdAt, text, url, rawJson) {
  const query = `
    INSERT INTO tweets (tweet_id, username, user_id, created_at, text, url, raw_json)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (tweet_id) DO NOTHING
    RETURNING tweet_id
  `;
  const result = await pool.query(query, [tweetId, username, userId, createdAt, text, url, rawJson]);
  return result.rows.length > 0;
}

async function insertBet(tweetId, bettorName, sport, description, book, riskUnits, toWinUnits, odds, betDate, result, rawExtractionJson, createdAt, username) {
  // Check for duplicate first (PostgreSQL unique index with NULLs is tricky)
  const checkQuery = `
    SELECT id FROM bets 
    WHERE tweet_id = $1 
      AND (description = $2 OR (description IS NULL AND $2 IS NULL))
      AND (odds = $3 OR (odds IS NULL AND $3 IS NULL))
      AND (risk_units = $4 OR (risk_units IS NULL AND $4 IS NULL))
      AND (to_win_units = $5 OR (to_win_units IS NULL AND $5 IS NULL))
    LIMIT 1
  `;
  const checkResult = await pool.query(checkQuery, [tweetId, description, odds, riskUnits, toWinUnits]);
  
  if (checkResult.rows.length > 0) {
    return false; // Duplicate exists
  }

  const query = `
    INSERT INTO bets (
      tweet_id, bettor_name, sport, description, book, risk_units, to_win_units,
      odds, bet_date, result, raw_extraction_json, created_at, username
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    RETURNING id
  `;
  try {
    const result = await pool.query(query, [
      tweetId, bettorName, sport, description, book, riskUnits, toWinUnits,
      odds, betDate, result, rawExtractionJson, createdAt, username
    ]);
    return result.rows.length > 0;
  } catch (error) {
    // Handle unique constraint violation as fallback
    if (error.code === '23505') {
      return false;
    }
    throw error;
  }
}

async function getBetsByUsername(username) {
  const query = `
    SELECT bettor_name, sport, description, book, risk_units, to_win_units, odds, bet_date, result
    FROM bets
    WHERE username = $1
    ORDER BY bet_date DESC, id DESC
    LIMIT 300
  `;
  const result = await pool.query(query, [username]);
  return result.rows;
}

async function getTweetById(tweetId) {
  const query = `
    SELECT tweet_id FROM tweets WHERE tweet_id = $1
  `;
  const result = await pool.query(query, [tweetId]);
  return result.rows.length > 0 ? result.rows[0] : null;
}

module.exports = {
  pool,
  insertTweet,
  insertBet,
  getBetsByUsername,
  getTweetById
};

/*
 * Setup Instructions:
 * 1) cp .env.example .env and fill in your keys
 * 2) npm install
 * 3) npm start
 * 4) open http://localhost:3000
 */

require('dotenv').config();
const express = require('express');
const path = require('path');
const { pool, insertTweet, insertBet, getBetsByUsername, getTweetById } = require('./db');
const { parseTweetToBets } = require('./parseBets');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static('public'));

// Helper: Parse username from profile URL
function parseUsernameFromUrl(profileUrl) {
  try {
    const url = new URL(profileUrl);
    const match = url.pathname.match(/\/([^\/]+)$/);
    if (match) {
      return match[1];
    }
    throw new Error('Invalid URL format');
  } catch (error) {
    throw new Error('Invalid profile URL');
  }
}

// Helper: Fetch user ID from X API
async function fetchUserId(username) {
  const url = `https://api.x.com/2/users/by/username/${username}`;
  const response = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${process.env.X_BEARER_TOKEN}`
    }
  });

  if (response.status === 401 || response.status === 403) {
    throw new Error('X API authentication failed (401/403)');
  }
  if (response.status === 429) {
    throw new Error('X API rate limit exceeded (429)');
  }
  if (!response.ok) {
    throw new Error(`X API error: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  if (!data.data || !data.data.id) {
    throw new Error('User not found');
  }
  return data.data.id;
}

// Helper: Fetch tweets with pagination
async function fetchTweets(userId, daysBack) {
  const tweets = [];
  let nextToken = null;
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysBack);

  do {
    let url = `https://api.x.com/2/users/${userId}/tweets?max_results=100&tweet.fields=created_at,text,lang,entities,public_metrics,referenced_tweets,possibly_sensitive,source`;
    if (nextToken) {
      url += `&pagination_token=${nextToken}`;
    }

    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${process.env.X_BEARER_TOKEN}`
      }
    });

    if (response.status === 401 || response.status === 403) {
      throw new Error('X API authentication failed (401/403)');
    }
    if (response.status === 429) {
      throw new Error('X API rate limit exceeded (429)');
    }
    if (!response.ok) {
      throw new Error(`X API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    if (data.data) {
      for (const tweet of data.data) {
        const tweetDate = new Date(tweet.created_at);
        if (tweetDate < cutoffDate) {
          // Stop if we've gone too far back
          return { tweets, nextToken: null };
        }
        tweets.push(tweet);
      }
    }

    nextToken = data.meta?.next_token || null;
  } while (nextToken);

  return { tweets, nextToken: null };
}

// Helper: Process tweets with concurrency limit
async function processTweetsWithLimit(tweets, username, limit = 2) {
  const results = { inserted: 0, skipped: 0, betsInserted: 0, betsSkipped: 0, errors: [] };
  const queue = [...tweets];
  const inProgress = new Set();
  
  async function processNext() {
    if (queue.length === 0) return;
    
    const tweet = queue.shift();
    const promise = (async () => {
      try {
        // Check if tweet already exists
        const existing = await getTweetById(tweet.id);
        if (existing) {
          results.skipped++;
          return;
        }

        // Insert tweet
        const tweetUrl = `https://x.com/${username}/status/${tweet.id}`;
        const tweetInserted = await insertTweet(
          tweet.id,
          username,
          tweet.author_id || '',
          tweet.created_at,
          tweet.text,
          tweetUrl,
          JSON.stringify(tweet)
        );
        if (tweetInserted) {
          results.inserted++;
        } else {
          results.skipped++;
          return;
        }

        // Parse bet if needed
        const parsed = await parseTweetToBets({
          bettorName: username,
          tweetText: tweet.text,
          tweetCreatedAtISO: tweet.created_at
        });

        if (parsed.is_bet_post && parsed.bets.length > 0) {
          for (const bet of parsed.bets) {
            const betInserted = await insertBet(
              tweet.id,
              bet.bettor_name,
              bet.sport,
              bet.description,
              bet.book,
              bet.risk_units,
              bet.to_win_units,
              bet.odds,
              bet.bet_date,
              bet.result,
              JSON.stringify(bet),
              tweet.created_at,
              username
            );
            if (betInserted) {
              results.betsInserted++;
            } else {
              results.betsSkipped++;
            }
          }
        }
      } catch (error) {
        results.errors.push(`Tweet ${tweet.id}: ${error.message}`);
        console.error(`Error processing tweet ${tweet.id}:`, error);
      } finally {
        inProgress.delete(promise);
        if (queue.length > 0) {
          await processNext();
        }
      }
    })();

    inProgress.add(promise);
    await promise;
  }

  // Start up to 'limit' concurrent processes
  const promises = [];
  for (let i = 0; i < Math.min(limit, tweets.length); i++) {
    promises.push(processNext());
  }
  await Promise.all(promises);

  return results;
}

// POST /import
app.post('/import', async (req, res) => {
  try {
    const { profileUrl, daysBack = 30, parse = true } = req.body;

    if (!profileUrl) {
      return res.status(400).json({ error: 'profileUrl is required' });
    }

    // Parse username
    let username;
    try {
      username = parseUsernameFromUrl(profileUrl);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    // Fetch user ID
    let user_id;
    try {
      user_id = await fetchUserId(username);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    // Fetch tweets
    let tweets;
    try {
      const result = await fetchTweets(user_id, daysBack);
      tweets = result.tweets;
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    // Insert tweets and parse bets
    let tweetsInserted = 0;
    let tweetsSkipped = 0;
    let betsInserted = 0;
    let betsSkipped = 0;
    const errors = [];

    if (parse) {
      // Only process tweets that don't exist yet
      const newTweets = [];
      for (const tweet of tweets) {
        const existing = await getTweetById(tweet.id);
        if (!existing) {
          newTweets.push(tweet);
        }
      }
      
      const processResults = await processTweetsWithLimit(newTweets, username, 2);
      tweetsInserted = processResults.inserted;
      tweetsSkipped = processResults.skipped + (tweets.length - newTweets.length);
      betsInserted = processResults.betsInserted;
      betsSkipped = processResults.betsSkipped;
      errors.push(...processResults.errors);
    } else {
      // Just insert tweets without parsing
      for (const tweet of tweets) {
        const existing = await getTweetById(tweet.id);
        if (existing) {
          tweetsSkipped++;
          continue;
        }

        const tweetUrl = `https://x.com/${username}/status/${tweet.id}`;
        const inserted = await insertTweet(
          tweet.id,
          username,
          tweet.author_id || '',
          tweet.created_at,
          tweet.text,
          tweetUrl,
          JSON.stringify(tweet)
        );
        if (inserted) {
          tweetsInserted++;
        } else {
          tweetsSkipped++;
        }
      }
    }

    res.json({
      username,
      user_id,
      tweets_inserted: tweetsInserted,
      tweets_skipped: tweetsSkipped,
      bets_inserted: betsInserted,
      bets_skipped: betsSkipped,
      errors
    });
  } catch (error) {
    console.error('Import error:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET /bets
app.get('/bets', async (req, res) => {
  try {
    const { username } = req.query;
    if (!username) {
      return res.status(400).json({ error: 'username query parameter is required' });
    }

    const bets = await getBetsByUsername(username);
    res.json({ bets });
  } catch (error) {
    console.error('Get bets error:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /query
app.post('/query', async (req, res) => {
  try {
    const { sql } = req.body;
    if (!sql) {
      return res.status(400).json({ error: 'sql is required' });
    }

    // Only allow SELECT statements
    const trimmedSql = sql.trim().toUpperCase();
    if (!trimmedSql.startsWith('SELECT')) {
      return res.status(400).json({ error: 'Only SELECT statements are allowed' });
    }

    const result = await pool.query(sql);
    res.json({ rows: result.rows });
  } catch (error) {
    console.error('Query error:', error);
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});

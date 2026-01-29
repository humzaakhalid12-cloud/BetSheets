/*
 * Setup Instructions (backend only):
 * 1) cp .env.example .env and fill in your keys
 *    - APIFY_TOKEN
 *    - GEMINI_API_KEY
 *    - GEMINI_MODEL (optional, default: gemini-2.5-flash)
 *    - APIFY_ACTOR (optional, default: apify/twitter-scraper)
 *    - APIFY_MAX_TWEETS (optional, default: 200)
 *    - DATABASE_URL (Postgres / Prisma connection string)
 * 2) npm install
 * 3) (If using Prisma) npx prisma migrate dev
 * 4) npm start
 * 5) open http://localhost:3000
 */

require('dotenv').config();
const express = require('express');
const path = require('path');
const { ApifyClient } = require('apify-client');
const db = require('./db');
const { pool, insertTweet, insertBet, getBetsByUsername, getTweetById } = db;
const { parseTweetToBets } = require('./parseBets');

const app = express();
const PORT = 3000;

const apifyToken = process.env.APIFY_TOKEN;
const apifyClient = apifyToken ? new ApifyClient({ token: apifyToken }) : null;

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

// Helper: Get author handle from Apify item (normalized lowercase, strip leading @)
function getItemAuthorHandle(item) {
  const raw =
    item.author?.userName ||
    item.author?.username ||
    item.author?.screenName ||
    item.user?.screen_name ||
    item.username ||
    item.userName ||
    item.handle ||
    null;
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase();
  return s.startsWith('@') ? s.slice(1) : s;
}

// Helper: Extract tweet_id from Apify item (try multiple fields; return string or null)
function extractTweetId(item, username) {
  if (item.tweetId != null) return String(item.tweetId);
  if (item.statusId != null) return String(item.statusId);
  if (item.id != null) {
    const idStr = String(item.id);
    if (/^\d+$/.test(idStr)) return idStr;
  }
  if (item.tweet?.id != null) return String(item.tweet.id);
  if (item.url && typeof item.url === 'string') {
    const m = item.url.match(/status\/(\d+)/);
    if (m) return m[1];
  }
  return null;
}

// Helper: Parse created_at to Date or null
function parseCreatedAt(item) {
  const raw =
    item.createdAt ??
    item.created_at ??
    item.time ??
    item.tweet?.created_at ??
    item.timestamp ??
    null;
  if (raw == null) return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Helper: Extract text from Apify item (null if missing or empty)
function extractText(item) {
  const raw =
    item.fullText ??
    item.text ??
    item.content ??
    item.tweet?.full_text ??
    item.tweet?.text ??
    '';
  const s = typeof raw === 'string' ? raw.trim() : String(raw).trim();
  return s.length > 0 ? s : null;
}

// Normalize one Apify item to our tweet shape; return null if invalid
function normalizeApifyItem(item, username) {
  const tweet_id = extractTweetId(item, username);
  if (!tweet_id) return null;

  const createdDate = parseCreatedAt(item);
  if (!createdDate) return null;

  const text = extractText(item);
  if (text == null) return null;

  const url = item.url && typeof item.url === 'string'
    ? item.url
    : `https://x.com/${username}/status/${tweet_id}`;

  return {
    id: tweet_id,
    created_at: createdDate.toISOString(),
    text,
    author_id: item.userId ?? item.user_id ?? username,
    url,
    _raw: item
  };
}

// Redact first item for debug (id-like, url, time, text length, author fields only)
function redactSampleItem(item) {
  if (!item || typeof item !== 'object') return null;
  return {
    id: item.id,
    tweetId: item.tweetId,
    statusId: item.statusId,
    url: item.url,
    createdAt: item.createdAt,
    created_at: item.created_at,
    time: item.time,
    timestamp: item.timestamp,
    textLength: typeof item.text === 'string' ? item.text.length : null,
    fullTextLength: typeof item.fullText === 'string' ? item.fullText.length : null,
    author: item.author,
    user: item.user ? { screen_name: item.user.screen_name } : undefined,
    username: item.username,
    userName: item.userName,
    handle: item.handle
  };
}

// Helper: Fetch tweets using Apify Twitter/X scraper (target user's tweets only)
async function fetchTweetsFromApify({ username, daysBack }) {
  if (!apifyClient) {
    throw new Error('APIFY_TOKEN is not configured');
  }

  const actorId = process.env.APIFY_ACTOR || 'apify/twitter-scraper';
  const maxTweets = parseInt(process.env.APIFY_MAX_TWEETS || '200', 10);
  const targetHandle = (username || '').trim().toLowerCase().replace(/^@/, '');

  const input = {
    customMapFunction: '(object) => { return { ...object } }',
    includeSearchTerms: false,
    maxItems: maxTweets,
    onlyImage: false,
    onlyQuote: false,
    onlyTwitterBlue: false,
    onlyVerifiedUsers: false,
    onlyVideo: false,
    sort: 'Latest',
    startUrls: [`https://x.com/${username}`],
    tweetLanguage: 'en',
    twitterHandles: [username],
    searchTerms: []
  };

  const run = await apifyClient.actor(actorId).call(input);
  const datasetId = run.defaultDatasetId;
  const { items } = await apifyClient.dataset(datasetId).listItems({ limit: maxTweets });

  const rawItems = items || [];
  const apify_total_items = rawItems.length;

  const firstItem = rawItems[0];
  const apify_sample_keys = firstItem ? Object.keys(firstItem).slice(0, 30) : [];
  const apify_sample_item = redactSampleItem(firstItem);

  // Author filter: only keep items where author === target; track missing/mismatch
  let author_missing_count = 0;
  let author_mismatch_count = 0;
  const afterAuthorFilter = [];
  for (const item of rawItems) {
    const authorHandle = getItemAuthorHandle(item);
    if (authorHandle == null) {
      author_missing_count++;
      afterAuthorFilter.push(item);
      continue;
    }
    if (authorHandle !== targetHandle) {
      author_mismatch_count++;
      continue;
    }
    afterAuthorFilter.push(item);
  }
  const apify_after_author_filter = afterAuthorFilter.length;
  const filtered_out_not_author = author_mismatch_count;

  // Skip retweets then normalize
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysBack);

  const normalizedAll = [];
  for (const item of afterAuthorFilter) {
    if (
      item.isRetweet ||
      item.retweetedStatus ||
      item.retweet ||
      (typeof item.fullText === 'string' && item.fullText.startsWith('RT ')) ||
      (typeof item.text === 'string' && item.text.startsWith('RT '))
    ) {
      continue;
    }
    const tweet = normalizeApifyItem(item, username);
    if (tweet) normalizedAll.push(tweet);
  }

  const normalized_count = normalizedAll.length;
  const normalized_valid_count = normalizedAll.filter(
    t => t.id && t.created_at && t.text
  ).length;

  const tweets = normalizedAll.filter(t => new Date(t.created_at) >= cutoffDate);

  return {
    tweets,
    apify_total_items,
    apify_after_author_filter,
    filtered_out_not_author,
    author_missing_count,
    author_mismatch_count,
    normalized_count,
    normalized_valid_count,
    apify_sample_keys,
    apify_sample_item
  };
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

    // Fetch tweets from Apify (target user only)
    let apifyResult;
    try {
      apifyResult = await fetchTweetsFromApify({ username, daysBack });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    const {
      tweets,
      apify_total_items,
      apify_after_author_filter,
      filtered_out_not_author,
      author_missing_count,
      author_mismatch_count,
      normalized_count,
      normalized_valid_count,
      apify_sample_keys,
      apify_sample_item
    } = apifyResult;

    let tweetsInserted = 0;
    let tweetsSkipped = 0;
    let betsInserted = 0;
    let betsSkipped = 0;
    const errors = [];
    const newlyInsertedTweets = [];

    for (const tweet of tweets) {
      try {
        const existing = await getTweetById(tweet.id);
        if (existing) {
          tweetsSkipped++;
          continue;
        }
        const tweetUrl = tweet.url || `https://x.com/${username}/status/${tweet.id}`;
        const rawJson = tweet._raw != null ? JSON.stringify(tweet._raw) : JSON.stringify(tweet);
        const inserted = await insertTweet(
          tweet.id,
          username,
          tweet.author_id || '',
          tweet.created_at,
          tweet.text,
          tweetUrl,
          rawJson
        );
        if (inserted) {
          tweetsInserted++;
          newlyInsertedTweets.push(tweet);
        } else {
          tweetsSkipped++;
        }
      } catch (err) {
        errors.push(`Tweet ${tweet.id}: ${err.message}`);
      }
    }

    if (parse && newlyInsertedTweets.length > 0) {
      const PARSE_CONCURRENCY = 2;
      const queue = [...newlyInsertedTweets];
      let head = 0;
      async function runOne() {
        while (head < queue.length) {
          const tweet = queue[head++];
          try {
            const parsed = await parseTweetToBets({
              bettorName: username,
              tweetText: tweet.text,
              tweetCreatedAtISO: tweet.created_at
            });
            if (parsed.is_bet_post && parsed.bets && parsed.bets.length > 0) {
              for (const bet of parsed.bets) {
                try {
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
                  if (betInserted) betsInserted++;
                  else betsSkipped++;
                } catch (e) {
                  errors.push(`Bet tweet ${tweet.id}: ${e.message}`);
                }
              }
            }
          } catch (e) {
            errors.push(`Parse tweet ${tweet.id}: ${e.message}`);
          }
        }
      }
      await Promise.all([runOne(), runOne()]);
    }

    res.json({
      username,
      apify_total_items,
      apify_after_author_filter,
      filtered_out_not_author,
      author_missing_count,
      author_mismatch_count,
      normalized_count,
      normalized_valid_count,
      tweets_inserted: tweetsInserted,
      tweets_skipped: tweetsSkipped,
      bets_inserted: betsInserted,
      bets_skipped: betsSkipped,
      apify_sample_keys,
      apify_sample_item,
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

db.ready.then(() => {
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

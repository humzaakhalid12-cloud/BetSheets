# Bet Sheets

A minimal Node.js application that imports X (Twitter) posts from a profile, uses OpenAI to extract betting information, and stores them in a queryable PostgreSQL database.

## Quick Start

1. **Copy environment file:**
   ```bash
   cp .env.example .env
   ```

2. **Edit `.env` and add your API keys** (see "Manual Configuration" below)

3. **Install dependencies:**
   ```bash
   npm install
   ```

4. **Start the server:**
   ```bash
   npm start
   ```

5. **Open in browser:**
   ```
   http://localhost:3000
   ```

## Manual Configuration

You **must** manually configure these values in the `.env` file:

### Required API Keys

1. **X_BEARER_TOKEN** - Your X (Twitter) API v2 Bearer Token
   - Get it from: https://developer.twitter.com/en/portal/dashboard
   - Create a new app/project and generate a Bearer Token

2. **OPENAI_API_KEY** - Your OpenAI API Key
   - Get it from: https://platform.openai.com/api-keys
   - Create a new secret key

3. **OPENAI_MODEL** - (Optional) OpenAI model to use
   - Default: `gpt-4.1-mini`
   - Can be changed to: `gpt-4o-mini`, `gpt-4`, `gpt-3.5-turbo`, etc.

4. **DATABASE_URL** - PostgreSQL connection string
   - Already configured in `.env.example` with Prisma connection string
   - Can be overridden if needed

### Example `.env` file:
```
X_BEARER_TOKEN=your_actual_x_bearer_token_here
OPENAI_API_KEY=sk-your_actual_openai_api_key_here
OPENAI_MODEL=gpt-4.1-mini
DATABASE_URL=postgres://your_connection_string_here
```

## File Structure

### Core Application Files

- **`server.js`** - Express server with API endpoints:
  - `POST /import` - Imports tweets from X profile and extracts bets
  - `GET /bets?username=...` - Retrieves bets for a username
  - `POST /query` - Executes custom SQL SELECT queries
  - Serves static files from `public/` directory

- **`db.js`** - PostgreSQL database setup and operations:
  - Creates `tweets` and `bets` tables
  - Sets up indexes for performance
  - Provides async database functions
  - Connects to PostgreSQL using connection string from `DATABASE_URL`

- **`parseBets.js`** - OpenAI integration for bet extraction:
  - `parseTweetToBets()` function that uses OpenAI to extract betting information
  - Handles implied betting logic (ML, over/under, units, etc.)
  - Returns structured JSON with bet details

### Frontend

- **`public/index.html`** - Minimal web UI:
  - Form to import X profile posts
  - Table to view extracted bets
  - Custom SQL query interface
  - Plain HTML + inline JavaScript (no frameworks)

### Configuration

- **`package.json`** - Node.js project configuration:
  - Dependencies: express, better-sqlite3, openai, dotenv
  - Start script: `npm start`

- **`.env.example`** - Template for environment variables
- **`.env`** - Your actual API keys (create this from `.env.example`)

### Generated Files

- **`node_modules/`** - Dependencies (created by `npm install`)
- **`package-lock.json`** - Dependency lock file

## Database Schema

### `tweets` Table
- `tweet_id` (PRIMARY KEY)
- `username`, `user_id`, `created_at`, `text`, `url`, `raw_json`

### `bets` Table
- `id` (AUTOINCREMENT PRIMARY KEY)
- `tweet_id` (FOREIGN KEY to tweets)
- `bettor_name`, `sport`, `description`, `book`
- `risk_units`, `to_win_units`, `odds`
- `bet_date`, `result`
- `raw_extraction_json`, `created_at`, `username`

## Usage

1. **Import Posts:**
   - Enter X profile URL (e.g., `https://x.com/username`)
   - Set days back (default: 30)
   - Click "Import + Parse"
   - The app will fetch tweets and extract betting information

2. **View Bets:**
   - Enter username
   - Click "Load Bets"
   - View up to 300 most recent bets

3. **Custom Queries:**
   - Write SQL SELECT queries
   - Click "Run Query"
   - View JSON results

## Features

- ✅ Imports X/Twitter posts via API v2
- ✅ Extracts betting information using OpenAI
- ✅ Handles implied betting logic (ML, totals, props, units)
- ✅ Deduplicates bets automatically
- ✅ Stores data in PostgreSQL database
- ✅ Concurrency limiting for API calls
- ✅ Error handling for API failures

## Notes

- The database tables are created automatically on first run
- Re-importing the same profile will skip duplicate tweets and bets
- OpenAI parsing has a concurrency limit of 2 requests at a time
- Result grading is not implemented (bets show "N/A" unless explicitly stated in tweet)
- Uses PostgreSQL database (connection string in `DATABASE_URL`)

## Troubleshooting

- **"X API authentication failed"** - Check your `X_BEARER_TOKEN` in `.env`
- **"OpenAI API error"** - Verify your `OPENAI_API_KEY` is correct
- **Port 3000 already in use** - Change `PORT` in `server.js` or stop the other process
- **Database errors** - Check your `DATABASE_URL` connection string in `.env`

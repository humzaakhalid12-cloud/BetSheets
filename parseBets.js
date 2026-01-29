const { GoogleGenerativeAI } = require('@google/generative-ai');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

const genAI = GEMINI_API_KEY ? new GoogleGenerativeAI(GEMINI_API_KEY) : null;

/**
 * Parse a tweet to extract betting information using Gemini
 * @param {Object} params
 * @param {string} params.bettorName - The username of the bettor
 * @param {string} params.tweetText - The text content of the tweet
 * @param {string} params.tweetCreatedAtISO - ISO date string of when tweet was created
 * @returns {Promise<Object>} { is_bet_post: boolean, bets: [...] }
 * 
 * TODO: Add gradeResults() integration to automatically update bet results
 * based on actual game outcomes. This would query sports data APIs and
 * update the result field from "N/A" to "WIN", "LOSS", or "PUSH".
 */
function safeParseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Try to extract first JSON object
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      const candidate = text.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function parseTweetToBets({ bettorName, tweetText, tweetCreatedAtISO }) {
  if (!genAI) {
    console.error('GEMINI_API_KEY is not configured');
    return { is_bet_post: false, bets: [] };
  }

  const systemPrompt = `You are a betting data extraction assistant. Extract betting information from tweets.

Extraction rules:
1. Use implied logic common in betting tweets:
   - "ML" = moneyline, "over/under" = totals, player props like "PTS", "REB", etc.
   - Units formats: "1u", "0.5u", "2 units", "risk 1.2u to win 1u"
   - If only one unit value appears (e.g., "1u"), treat it as risk_units and set to_win_units=null unless explicitly stated
   - If no units, set both null
   - If no book, set book="N/A"
   - If no odds, set odds=null

2. Description should be simplified and human-readable:
   - Examples: "Andre Iguodala points over 3.5", "Devils moneyline", "Lakers -2.5"

3. Do NOT invent teams/players/lines/odds that are not in the tweet.

4. If tweet contains multiple picks, return multiple bet objects.

5. If tweet is not a bet, return is_bet_post=false and bets=[].

6. bet_date should default to the tweet's date (YYYY-MM-DD). Only interpret "tomorrow" if clearly stated (then add 1 day).

7. result:
   - If tweet explicitly indicates: "✅", "W", "WIN" -> "WIN"
   - If tweet explicitly indicates: "❌", "LOSS", "L" -> "LOSS"
   - If tweet explicitly indicates: "push", "PUSH" -> "PUSH"
   - Otherwise set "N/A"

8. Always set bettor_name to the profile username unless tweet explicitly states otherwise.

Return ONLY valid JSON. No commentary.`;

  const userPrompt = `Extract betting information from this tweet.

Bettor (profile username): ${bettorName}
Tweet ISO timestamp: ${tweetCreatedAtISO}
Tweet text:
${tweetText}

Return JSON in this exact format (types are examples, not literals):
{
  "is_bet_post": true or false,
  "bets": [
    {
      "bettor_name": "string",
      "sport": "string",
      "description": "string",
      "book": "string",
      "risk_units": number or null,
      "to_win_units": number or null,
      "odds": "string or null",
      "bet_date": "YYYY-MM-DD",
      "result": "WIN" | "LOSS" | "PUSH" | "N/A"
    }
  ]
}

Remember:
- Do NOT invent teams/players/lines/odds that are not in the tweet.
- If the tweet is not a bet, respond with {"is_bet_post": false, "bets": []}.`;

  try {
    const model = genAI.getGenerativeModel({
      model: GEMINI_MODEL,
      systemInstruction: systemPrompt
    });

    const result = await model.generateContent({
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }]
        }
      ],
      generationConfig: {
        responseMimeType: 'application/json'
      }
    });

    const content = result.response.text();
    const parsed = safeParseJson(content) || { is_bet_post: false, bets: [] };

    // Validate structure
    if (typeof parsed.is_bet_post !== 'boolean') {
      parsed.is_bet_post = false;
    }
    if (!Array.isArray(parsed.bets)) {
      parsed.bets = [];
    }

    // Validate each bet
    parsed.bets = parsed.bets.map(bet => ({
      bettor_name: bet.bettor_name || bettorName,
      sport: bet.sport || 'N/A',
      description: bet.description || 'N/A',
      book: bet.book || 'N/A',
      risk_units: bet.risk_units !== undefined && bet.risk_units !== null ? Number(bet.risk_units) : null,
      to_win_units: bet.to_win_units !== undefined && bet.to_win_units !== null ? Number(bet.to_win_units) : null,
      odds: bet.odds || null,
      bet_date: bet.bet_date || tweetCreatedAtISO.split('T')[0],
      result: bet.result || 'N/A'
    }));

    return parsed;
  } catch (error) {
    console.error('Error parsing tweet with OpenAI:', error);
    // Return safe default on error
    return {
      is_bet_post: false,
      bets: []
    };
  }
}

module.exports = { parseTweetToBets };

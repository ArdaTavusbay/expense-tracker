const { google } = require('googleapis');

const RATE_LIMIT_MAP = new Map();
const MAX_REQUESTS_PER_DAY = 20;

function getRateLimitKey(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim() || 'unknown';
}

function checkRateLimit(ip) {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const entry = RATE_LIMIT_MAP.get(ip);

  if (!entry || now - entry.windowStart > dayMs) {
    RATE_LIMIT_MAP.set(ip, { count: 1, windowStart: now });
    return { allowed: true, remaining: MAX_REQUESTS_PER_DAY - 1 };
  }

  if (entry.count >= MAX_REQUESTS_PER_DAY) {
    return { allowed: false, remaining: 0 };
  }

  entry.count++;
  return { allowed: true, remaining: MAX_REQUESTS_PER_DAY - entry.count };
}

function formatDateForSheets(dateStr) {
  // Keep DD.MM.YYYY format as text for Google Sheets
  if (!dateStr || !dateStr.includes('.')) return '';
  return dateStr; // Keep original format
}

function formatTimestamp() {
  // Format timestamp as DD.MM.YYYY HH:MM
  const now = new Date();
  const day = String(now.getDate()).padStart(2, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const year = now.getFullYear();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return `${day}.${month}.${year} ${hours}:${minutes}`;
}

async function validateGoogleToken(accessToken) {
  try {
    const response = await fetch(`https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${accessToken}`);
    if (!response.ok) {
      throw new Error('Invalid token');
    }
    const data = await response.json();

    if (!data.scope || !data.scope.includes('https://www.googleapis.com/auth/spreadsheets')) {
      throw new Error('Insufficient permissions');
    }

    if (data.expires_in <= 0) {
      throw new Error('Token expired');
    }

    return { valid: true, email: data.email };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

async function appendToUserGoogleSheet(rows, accessToken, sheetId) {
  if (!accessToken || !sheetId) {
    throw new Error('Missing access token or sheet ID');
  }

  const validation = await validateGoogleToken(accessToken);
  if (!validation.valid) {
    throw new Error(`Token validation failed: ${validation.error}`);
  }

  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });

  const sheets = google.sheets({ version: 'v4', auth });

  // Check if headers exist in row 1
  try {
    const headerCheck = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'A1:F1'
    });

    const firstRow = headerCheck.data.values?.[0] || [];
    const expectedHeaders = ['Tarama Zamanı', 'Tarih', 'Açıklama', 'Tutar', 'Para Birimi', 'Kategori'];

    // Check if headers are missing or incorrect
    const hasHeaders = firstRow.length > 0 &&
                       firstRow.some(cell => expectedHeaders.includes(cell));

    if (!hasHeaders) {
      // Add headers
      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: 'A1:F1',
        valueInputOption: 'RAW',
        requestBody: {
          values: [expectedHeaders]
        }
      });
    }
  } catch (err) {
    if (err.code === 404) {
      throw new Error('Sheet not found. Please check your Sheet ID.');
    } else if (err.code === 403) {
      throw new Error('Permission denied. Ensure you have edit access.');
    }
    // If error is something else, continue anyway - the append might still work
  }

  // Prepare expense data
  const timestamp = formatTimestamp();
  const values = rows.map(row => [
    timestamp,
    formatDateForSheets(row.date),
    row.description || '',
    row.amount || 0,
    row.currency || 'TRY',
    row.category || ''
  ]);

  // Append data
  try {
    await sheets.spreadsheets.values.append({
      spreadsheetId: sheetId,
      range: 'A:F',
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values }
    });
  } catch (err) {
    if (err.code === 404) {
      throw new Error('Sheet not found. Please check your Sheet ID.');
    } else if (err.code === 403) {
      throw new Error('Permission denied. Ensure you have edit access.');
    }
    throw err;
  }
}

const SYSTEM_PROMPT = `You are an expense extraction assistant that reads handwritten notebook pages.

CRITICAL LANGUAGE INSTRUCTIONS:
- The notebook is written in Turkish. Preserve ALL Turkish characters exactly: ğ, ü, ş, ç, ı, ö, Ğ, Ü, Ş, Ç, İ, Ö
- Common Turkish names/words you may see: Dedeoğlu, Şükrü, Güneş, İstanbul, Çarşı, Ödeme, Fatura, Market, Bakkal, Eczane, Benzin, Kira
- Do NOT transliterate: ğ stays ğ (not g), ş stays ş (not s), ü stays ü (not u), ç stays ç (not c), ı stays ı (not i), ö stays ö (not o)
- If you see "×" or "x" between a quantity and price (e.g. "2×105.00"), multiply them for the total amount

EXTRACTION RULES:
- Extract every expense line you can read
- date: use the page date if visible (format: DD.MM.YYYY), otherwise leave empty string
- description: the item name, preserve original Turkish spelling exactly
- amount: final numeric amount only (if "2×105.00=210.00" → amount is 210.00)
- currency: TRY unless you see $ € £ symbols. Default to TRY
- category: choose one of: Yiyecek, Ulaşım, Alışveriş, Fatura, Sağlık, Eğlence, Diğer

Return ONLY a valid JSON array, no markdown, no explanation, no extra text.
Each item: {"date":"","description":"","amount":0,"currency":"TRY","category":"Diğer"}
If nothing readable, return empty array: []`;

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const ip = getRateLimitKey(req);
  const { allowed, remaining } = checkRateLimit(ip);

  if (!allowed) {
    return res.status(429).json({
      error: 'daily_limit',
      message: 'Günlük tarama limitine ulaştınız. Yarın tekrar deneyin. / Daily scan limit reached. Try again tomorrow.'
    });
  }

  const { image, mediaType, accessToken, sheetId } = req.body;

  if (!image || !mediaType) {
    return res.status(400).json({ error: 'Missing image or mediaType' });
  }

  if (!accessToken || !sheetId) {
    return res.status(401).json({
      error: 'authentication_required',
      message: 'Please sign in with Google to continue.'
    });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'API key not configured' });
  }

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 1500,
        system: SYSTEM_PROMPT,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: image } },
            { type: 'text', text: 'Extract all expense entries from this handwritten notebook page.' }
          ]
        }]
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(500).json({ error: 'Claude API error', detail: data });
    }

    const text = data.content?.map(b => b.text || '').join('') || '';

    let rows = [];
    try {
      const clean = text.replace(/```json|```/g, '').trim();
      const start = clean.indexOf('[');
      const end = clean.lastIndexOf(']');
      if (start !== -1 && end !== -1) {
        rows = JSON.parse(clean.slice(start, end + 1));
      }
    } catch {
      rows = [];
    }

    // Attempt to sync to Google Sheets (best-effort, non-blocking)
    let sheetsStatus = { success: false, error: null };
    if (rows && rows.length > 0) {
      try {
        await appendToUserGoogleSheet(rows, accessToken, sheetId);
        sheetsStatus.success = true;
      } catch (err) {
        sheetsStatus.error = err.message;
        console.error('Google Sheets sync failed:', err);
      }
    }

    return res.status(200).json({
      rows,
      remaining,
      sheetsSync: sheetsStatus
    });
  } catch (err) {
    return res.status(500).json({ error: 'Server error', message: err.message });
  }
}

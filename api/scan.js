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

  const { image, mediaType } = req.body;
  if (!image || !mediaType) {
    return res.status(400).json({ error: 'Missing image or mediaType' });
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

    return res.status(200).json({ rows, remaining });
  } catch (err) {
    return res.status(500).json({ error: 'Server error', message: err.message });
  }
}

const config = require('../config');

const withTimeout = async (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('AI request timed out')), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const generateReply = async ({ message, settings, productContext }) => {
  if (!settings || !settings.aiEnabled) return null;

  const provider = String(settings.provider || process.env.AI_PROVIDER || '').toLowerCase();
  if (!provider || provider === 'rule-based' || provider === 'none') return null;

  const systemPrompt =
    'You are a helpful e-commerce shopping assistant. Use only the provided product data. ' +
    'Never invent prices, stock, ratings, discounts, or order status. Keep answers concise.';

  const userPrompt = `${message}\n\nProduct context: ${JSON.stringify(productContext || []).slice(0, 4000)}`;

  try {
    if (provider === 'openai') {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) return null;
      const model = settings.model || process.env.OPENAI_MODEL || 'gpt-4o-mini';
      const res = await withTimeout(
        fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt }
            ],
            temperature: 0.3,
            max_tokens: 300
          })
        }),
        10000
      );
      if (!res.ok) return null;
      const data = await res.json();
      return data?.choices?.[0]?.message?.content?.trim() || null;
    }

    if (provider === 'gemini') {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) return null;
      const model = settings.model || process.env.GEMINI_MODEL || 'gemini-1.5-flash';
      const res = await withTimeout(
        fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }]
          })
        }),
        10000
      );
      if (!res.ok) return null;
      const data = await res.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }
  } catch (err) {
    console.warn('AI provider failed:', err.message);
  }

  return null;
};

module.exports = { generateReply };

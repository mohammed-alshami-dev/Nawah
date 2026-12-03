// Text generation through free-tier providers: Gemini first, Groq when it fails or runs out of quota.
// Both are plain HTTPS calls (no SDK). Keys stay on the server. Prompts and replies are never logged.
const GEMINI_MODEL = () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GROQ_MODEL = () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const TIMEOUT_MS = 45000;
const RETRY_DELAY_MS = Number(process.env.AI_RETRY_DELAY_MS) || 2000;

async function request(url, headers, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

const PROVIDERS = [
  { name: 'gemini', key: () => process.env.GEMINI_API_KEY,
    async call(system, user) {
      const data = await request(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL())}:generateContent`,
        { 'x-goog-api-key': process.env.GEMINI_API_KEY }, // header, not the URL: URLs end up in logs
        { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.3 } });
      return (data.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    } },
  { name: 'groq', key: () => process.env.GROQ_API_KEY,
    async call(system, user) {
      const data = await request('https://api.groq.com/openai/v1/chat/completions', { authorization: `Bearer ${process.env.GROQ_API_KEY}` },
        { model: GROQ_MODEL(), messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' }, temperature: 0.3 });
      return data.choices?.[0]?.message?.content || '';
    } },
];

// AI_DEV_FAKE=1 (local preview only) answers with canned data; pages say so clearly.
const isFake = () => process.env.AI_DEV_FAKE === '1' && process.env.COOKIE_SECURE !== '1';
const aiReady = () => isFake() || PROVIDERS.some((p) => p.key());

// models sometimes wrap the object in fences or add a sentence around it: keep the outermost {...}
function parseJson(text) {
  const clean = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(clean); } catch (error) {
    const start = clean.indexOf('{'), end = clean.lastIndexOf('}');
    if (start < 0 || end <= start) throw error;
    return JSON.parse(clean.slice(start, end + 1));
  }
}

// `accept` turns the raw object into a safe result, or returns null.
// A malformed or unusable reply is retried once with the same provider (they are intermittent);
// an HTTP error (quota, outage) moves straight on to the next provider.
async function generate(system, user, accept, fake) {
  if (isFake()) return accept(fake());
  for (const provider of PROVIDERS) {
    if (!provider.key()) continue;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = accept(parseJson(await provider.call(system, user)));
        if (result) return result;
        console.warn(`AI ${provider.name}: unusable reply (attempt ${attempt})`);
      } catch (error) {
        // a 5xx is usually a short overload: wait a moment and try once more; anything else (quota, bad key) moves on
        if (!(error instanceof SyntaxError)) {
          console.warn(`AI ${provider.name} failed:`, error.message, `(attempt ${attempt})`);
          if (!/^HTTP 5\d\d$/.test(error.message) || attempt === 2) break;
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
          continue;
        }
        console.warn(`AI ${provider.name}: invalid JSON (attempt ${attempt})`);
      }
    }
  }
  return null;
}

module.exports = { aiReady, isFake, generate };

// Cloudflare Turnstile: a quick "are you human?" check, shown only to a network that has already sent many
// sign-ups or idea assessments (a busy campus Wi-Fi still gets through after one tap; a script does not).
// Off unless TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are both set (free at dash.cloudflare.com, "Turnstile").
const { esc } = require('./views');

const ORIGIN = 'https://challenges.cloudflare.com';
const siteKey = () => String(process.env.TURNSTILE_SITE_KEY || '').trim();
const enabled = () => Boolean(siteKey() && String(process.env.TURNSTILE_SECRET_KEY || '').trim());

let verifier = async (token, ip) => {
  const body = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip || '' });
  const res = await fetch(`${ORIGIN}/turnstile/v0/siteverify`, { method: 'POST', body, signal: AbortSignal.timeout(8000) });
  return (await res.json()).success === true;
};
// true when the visitor passed the check (any failure to reach Cloudflare counts as not passed)
async function verify(token, ip) {
  const value = String(token || '');
  if (!value || value.length > 2048) return false;
  try { return await verifier(value, ip); } catch (error) { console.error('Turnstile check failed:', error.message); return false; }
}
// the widget inside a server-rendered form; it adds the cf-turnstile-response field itself
const widget = (req) => `<div class="cf-turnstile" data-sitekey="${esc(siteKey())}" data-language="${req.lang === 'en' ? 'en' : 'ar'}"></div><script src="${ORIGIN}/turnstile/v0/api.js" async defer></script>`;

module.exports = { ORIGIN, enabled, siteKey, verify, widget, setVerifier: (fn) => { verifier = fn; } };

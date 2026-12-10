const express = require('express');
const path = require('path');
const { sessionMiddleware } = require('./auth');
const { SECURE, ROOT } = require('./config');

const { colorValue } = require('./repo');
const { timing, stats } = require('./db');
const { contrastText, page, emptyState } = require('./views');
const { reportError } = require('./alerts');
const turnstile = require('./turnstile');

const app = express();
app.disable('x-powered-by');
// behind Render/Heroku-style proxies req.ip must be the real visitor, or every visitor shares one address and one
// set of rate limits (sign-in, sign-up, idea assessment). On Render (which sets RENDER) this is on by default;
// TRUST_PROXY=1 turns it on elsewhere, TRUST_PROXY=0 turns it off.
if (process.env.TRUST_PROXY === '1' || (process.env.RENDER && process.env.TRUST_PROXY !== '0')) app.set('trust proxy', 1);
// Only these sites may show Nawah inside a frame (the portfolio runs it live in a project frame).
// FRAME_ANCESTORS overrides the list; 'none' blocks framing completely, as before.
const FRAME_ANCESTORS = process.env.FRAME_ANCESTORS || "'self' https://mohammed-portfolio-cts.pages.dev https://*.mohammed-portfolio-cts.pages.dev";
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (SECURE) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  const ts = turnstile.enabled() ? ' ' + turnstile.ORIGIN : ''; // the human check, when it is switched on
  res.setHeader('Content-Security-Policy', `default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'${ts}; frame-src 'self'${ts}; connect-src 'self'${ts}; form-action 'self'; frame-ancestors ` + FRAME_ANCESTORS);
  next();
});
// SERVER_TIMING=1: adds a Server-Timing header (browser DevTools > Network > Timing) and logs slow requests
if (process.env.SERVER_TIMING === '1') {
  app.use((req, res, next) => {
    if (req.path.startsWith('/static/')) return next();
    const st = { n: 0, ms: 0 }, t0 = process.hrtime.bigint(), c0 = stats.connects;
    const writeHead = res.writeHead;
    res.writeHead = function (...args) {
      if (!res.headersSent) {
        const total = Number(process.hrtime.bigint() - t0) / 1e6;
        res.setHeader('Server-Timing', `db;dur=${st.ms.toFixed(0)};desc="${st.n} queries", app;dur=${(total - st.ms).toFixed(0)}, total;dur=${total.toFixed(0)}`);
        console.log(`[timing] ${req.method} ${req.path} total=${total.toFixed(0)}ms db=${st.ms.toFixed(0)}ms queries=${st.n} new_connections=${stats.connects - c0}`);
      }
      return writeHead.apply(this, args);
    };
    timing.run(st, next);
  });
}
app.use('/static', express.static(path.join(ROOT, 'public'), { maxAge: 0, etag: true, lastModified: true }));
app.use(express.urlencoded({ extended: false, limit: '200kb' }));
app.use(sessionMiddleware);
// per-user limit on writes (spam / runaway scripts): 120 POSTs per minute
const writes = new Map();
app.use((req, res, next) => {
  if (req.method !== 'POST' || !req.user) return next();
  const now = Date.now(), w = writes.get(req.user.id) || { start: now, n: 0 };
  if (now - w.start > 60000) { w.start = now; w.n = 0; }
  w.n++; writes.set(req.user.id, w);
  if (writes.size > 5000) for (const [k, v] of writes) if (now - v.start > 60000) writes.delete(k);
  if (w.n > 120) return res.status(429).set('Retry-After', '60').send('Too many requests. Try again in a minute.');
  next();
});
app.get('/sw.js', async (req, res) => {
  res.set('Service-Worker-Allowed', '/').set('Cache-Control', 'no-cache').type('application/javascript').sendFile(path.join(ROOT, 'public', 'sw.js'));
});
app.get('/language/:lang', async (req, res) => {
  const lang = req.params.lang === 'en' ? 'en' : 'ar';
  res.setHeader('Set-Cookie', `lang=${lang}; SameSite=Lax; Path=/; Max-Age=31536000${SECURE ? '; Secure' : ''}`);
  let target = '/';
  const returnTo = String(req.query.returnTo || '');
  // same-site paths only: "//host" and "/\\host" are treated by browsers as other sites
  if (/^\/(?![/\\])[^\u0000-\u001f\\]*$/.test(returnTo)) target = returnTo;
  res.redirect(target);
});
app.get('/theme.css', async (req, res) => {
  const accent = await colorValue('accent'), darkAccent = await colorValue('darkAccent');
  const brand = (c) => `--brand-primary:${c};--brand-ink:${contrastText(c)};`;
  res.type('text/css').set('Cache-Control', 'no-store').send(
    `:root,:root[data-theme="light"]{${brand(accent)}--page:${(await colorValue('lightPage'))};--surface:${(await colorValue('lightSurface'))};--ink:${(await colorValue('lightText'))}}` +
    `:root[data-theme="dark"]{${brand(darkAccent)}--page:${(await colorValue('darkPage'))};--surface:${(await colorValue('darkSurface'))};--ink:${(await colorValue('darkText'))}}`
  );
});

// routes
app.use(require('./routes/leads').router);
for (const name of ['landing', 'privacy', 'auth', 'reset', 'signup', 'team', 'plan', 'admin', 'projects', 'notifications', 'attachments', 'dashboard', 'flow', 'deadlines', 'progress', 'manage', 'supervise', 'export', 'search', 'profile', 'sections']) app.use(require('./routes/' + name));

// unknown paths and unexpected errors: generic pages, details only in the server log
const notFound = (req, res) => {
  const en = req.lang === 'en';
  res.status(404).send(page(req, en ? 'Not found' : 'غير موجود', emptyState('404', en ? 'Not found' : 'الصفحة غير موجودة',
    en ? 'Sorry, the page you are looking for does not exist.' : 'عذرًا، الصفحة التي تبحث عنها غير موجودة.', `<a class="btn" href="/">${en ? 'Back to home' : 'العودة إلى الرئيسية'}</a>`)));
};
app.use(notFound);
// A number in the address that is not a whole number, or is too big for the database ("/sections/abc",
// "/sections/99999999999"), is a page that does not exist: 404, not a server error and not an alert email.
const BAD_NUMBER = new Set(['22P02', '22003']);
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (BAD_NUMBER.has(err?.code) && !res.headersSent) return notFound(req, res);
  console.error('Unhandled error on', req.method, req.path, '-', err?.message);
  // the route pattern (/sections/:id), not the address, so the same failure on different pages counts once
  reportError(`${req.method} ${req.route?.path || req.path}`, err);
  if (res.headersSent) return;
  const en = req.lang === 'en';
  try {
    res.status(500).send(page(req, en ? 'Error' : 'خطأ', emptyState('warn', en ? 'Something went wrong.' : 'حدث خطأ ما.',
      en ? 'Please try again.' : 'حاول مرة أخرى بعد قليل.', `<a class="btn" href="/">${en ? 'Try again' : 'حاول مرة أخرى'}</a>`)));
  } catch { res.status(500).send('Something went wrong. Please try again.'); }
});

module.exports = { app };

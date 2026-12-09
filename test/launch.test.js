// Launch readiness: sign-up is never blocked by the AI's limits, forgotten passwords can be reset by email,
// odd numbers in addresses are "not found" (not server errors), link previews and the privacy page exist.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-launch-'));
const outbox = path.join(tmp, 'outbox');
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: outbox, APP_URL: 'https://example.test', AI_DEV_FAKE: '1', COOKIE_SECURE: '0', CONTACT_EMAIL: 'hello@example.test' });
let pgs, app, ready, pool, server, base;
test.before(async () => {
  pgs = await start();
  process.env.DATABASE_URL = pgs.url;
  ({ app, ready, pool } = require('../server.js'));
  await ready;
  server = app.listen(0);
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => { server.close(); await pool.end(); await pgs.stop(); });

const mails = (to) => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort() : []).map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8'))).filter((m) => m.to === to);
const send = (url, body, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const where = (r) => r.headers.get('location') || '';
const sid = (r) => (r.headers.getSetCookie().find((c) => c.startsWith('sid=')) || '').split(';')[0];
const leadOf = (r) => (r.headers.getSetCookie().find((c) => c.startsWith('lead=')) || '').split(';')[0];
const idea = { title: 'منصة حجز مختبرات', description: 'منصة لحجز مختبرات الحاسوب في الجامعة ومتابعة الأجهزة المتاحة.', weeks: '12', size: '3', specialties: 'backend', consent: '1' };

test('when the AI preview is used up for the day, the idea is saved and sign-up still works', async () => {
  // a busy day: the landing page's daily AI allowance is spent
  const now = Date.now();
  await pool.query('INSERT INTO ai_usage(project_id,user_id,created_at) SELECT 0,0,$1 FROM generate_series(1,40)', [now]);
  const r = await send('/api/assess', idea);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(await r.json(), { preview: null, saved: true });
  const lead = leadOf(r);
  assert.ok(lead, 'the browser gets its sign-up pass');
  assert.strictEqual((await get('/register', lead)).status, 200, 'the sign-up form opens');

  const reg = await send('/register', { name: 'ليان', email: 'layan@example.com', specialty: 'backend', team: 'فريق المختبر', new: 'layan-pass-1', confirm: 'layan-pass-1' }, lead);
  const token = where(reg).match(/t=([a-f0-9]{48})/)[1];
  const code = mails('layan@example.com').pop().text.match(/\b\d{6}\b/)[0];
  const ok = await send('/verify', { t: token, code });
  assert.match(where(ok), /^\/plan\?created=1/, 'the account and team are created');
  const plan = await (await get('/plan', sid(ok))).text();
  assert.match(plan, /منصة حجز مختبرات/, 'the planner opens with the saved idea filled in');
});

test('the AI limits never stop a whole campus (one address) from signing up', async () => {
  for (let i = 0; i < 12; i++) assert.strictEqual((await send('/api/assess', { ...idea, title: 'فكرة ' + i })).status, 200, 'attempt ' + (i + 1));
});

test('forgot password: a one-time link by email; the answer never reveals whether the address exists', async () => {
  const bcrypt = require('bcryptjs');
  const u = (await pool.query("INSERT INTO users(username,name,pass_hash,email,email_verified_at) VALUES('noor','نور',$1,'noor@example.com',$2) RETURNING id", [await bcrypt.hash('old-password-1', 4), new Date().toISOString()])).rows[0];
  const login = await get('/login');
  assert.match(await login.text(), /href="\/forgot"/, 'the sign-in page links to it');
  const session = sid(await send('/login', { identifier: 'noor@example.com', password: 'old-password-1' }));
  assert.ok(session);

  assert.strictEqual(where(await send('/forgot', { email: 'nobody@example.com' })), '/forgot?sent=1');
  assert.strictEqual(mails('nobody@example.com').length, 0);
  assert.strictEqual(where(await send('/forgot', { email: 'NOOR@example.com' })), '/forgot?sent=1', 'same answer for a real address');
  const link = mails('noor@example.com').pop().text.match(/https:\/\/example\.test\/reset\?t=([a-f0-9]{64})/);
  assert.ok(link, 'the email carries the link');
  const t = link[1];
  assert.strictEqual((await pool.query('SELECT COUNT(*)::int n FROM password_resets WHERE token_hash=$1', [t])).rows[0].n, 0, 'only a hash is stored');

  assert.strictEqual((await get('/reset?t=' + 'f'.repeat(64))).status, 410, 'an unknown link');
  assert.strictEqual((await get('/reset?t=' + t)).status, 200);
  assert.match(where(await send('/reset', { t, new: 'short', confirm: 'short' })), /e=short/);
  assert.match(where(await send('/reset', { t, new: 'brand-new-pass', confirm: 'other-pass-11' })), /e=match/);
  assert.strictEqual(where(await send('/reset', { t, new: 'brand-new-pass', confirm: 'brand-new-pass' })), '/login?reset=1');
  assert.match(await (await get('/login?reset=1')).text(), /form-success/);

  assert.strictEqual((await send('/reset', { t, new: 'another-pass-2', confirm: 'another-pass-2' })).status, 410, 'the link works once');
  assert.strictEqual(where(await get('/', session)), '/login', 'old sessions are signed out');
  assert.strictEqual(where(await send('/login', { identifier: 'noor@example.com', password: 'old-password-1' })), '/login?e=invalid');
  assert.strictEqual(where(await send('/login', { identifier: 'noor@example.com', password: 'brand-new-pass' })), '/?welcome=1');

  // an expired link no longer works
  await send('/forgot', { email: 'noor@example.com' });
  const t2 = mails('noor@example.com').pop().text.match(/reset\?t=([a-f0-9]{64})/)[1];
  await pool.query('UPDATE password_resets SET expires_at=1 WHERE user_id=$1', [u.id]);
  assert.strictEqual((await get('/reset?t=' + t2)).status, 410);
});

test('odd numbers in addresses are "not found", not server errors', async () => {
  const bcrypt = require('bcryptjs');
  await pool.query("INSERT INTO users(username,name,pass_hash,email,email_verified_at) VALUES('sami','سامي',$1,'sami@example.com',$2)", [await bcrypt.hash('sami-pass-11', 4), new Date().toISOString()]);
  const cookie = sid(await send('/login', { identifier: 'sami@example.com', password: 'sami-pass-11' }));
  for (const url of ['/sections/abc', '/sections/1.5', '/sections/2147483648', '/users/2147483648', '/attachments/abc', '/notifications/abc/open', '/project/2147483648']) {
    assert.ok([302, 303, 404].includes((await get(url, cookie)).status), url);
  }
});

test('link previews, search engines and the privacy page', async () => {
  const html = await (await get('/')).text();
  assert.match(html, /<meta property="og:image" content="https:\/\/example\.test\/static\/og-image\.png">/);
  assert.match(html, /<meta property="og:title" content="[^"]+">/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
  assert.doesNotMatch(html, /%BASE%/);
  assert.match(html, /href="\/privacy"/);
  const img = await get('/static/og-image.png');
  assert.strictEqual(img.status, 200);
  assert.strictEqual(img.headers.get('content-type'), 'image/png');
  assert.match(await (await get('/robots.txt')).text(), /Allow: \/privacy/);
  assert.strictEqual(where(await get('/favicon.ico')), '/static/nawah-mark.png');
  const privacy = await get('/privacy');
  assert.strictEqual(privacy.status, 200);
  const text = await privacy.text();
  assert.match(text, /Google Gemini/);
  assert.match(text, /mailto:hello@example\.test/);
  assert.strictEqual(where(await get('/terms')), '/privacy');
});

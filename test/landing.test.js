// The public front page and its links into the platform.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tendro-landing-'));
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1' });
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

const get = (url, cookie = '') => fetch(base + url, { redirect: 'manual', headers: { cookie } });

test('visitors see the landing page; it links to sign-up and sign-in and obeys the security policy', async () => {
  const res = await get('/');
  assert.strictEqual(res.status, 200);
  const html = await res.text();
  assert.match(html, /href="#idea"/); assert.match(html, /href="\/login"/);
  // the "create account" link only works after an assessment: the server checks, not the page
  assert.strictEqual((await get('/register')).status, 403);
  // the platform's CSP allows no inline styles or scripts and no external assets
  assert.ok(!/ style="|<style|<script>| on\w+="/.test(html), 'inline code would be blocked');
  assert.ok(!/(href|src)="https?:/.test(html.replace(/<link rel="canonical"[^>]*>/, '')), 'external asset');
  for (const asset of ['/static/landing.css', '/static/landing.js']) assert.strictEqual((await get(asset)).status, 200, asset);
  assert.ok(!fs.readFileSync(path.join(__dirname, '../public/landing.css'), 'utf8').includes('googleapis'));
  for (const name of ['إبراهيم', 'هدى']) assert.ok(!html.includes(name), 'a real member name is on the public page');
});

test('language follows the platform cookie', async () => {
  assert.match(await (await get('/', 'lang=en')).text(), /<html lang="en" dir="ltr"/);
  assert.match(await (await get('/', 'lang=ar')).text(), /<html lang="ar" dir="rtl"/);
});

test('members keep their dashboard, and an expired session goes to sign-in', async () => {
  const expired = await get('/', 'sid=expired');
  assert.strictEqual(expired.status, 302); assert.strictEqual(expired.headers.get('location'), '/login');
  const pw = Object.fromEntries(fs.readFileSync(path.join(tmp, 'initial-passwords.txt'), 'utf8').trim().split('\n').map((l) => l.split('\t')));
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ identifier: 'huda', password: pw['هدى'] }).toString() });
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const home = await (await get('/', cookie)).text();
  assert.match(home, /class="topbar"/);
  assert.strictEqual((await get('/welcome', cookie)).status, 200);
});

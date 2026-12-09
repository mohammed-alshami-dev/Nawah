// Landing-page assessment -> sign-up pass -> account with the idea's full plan. The AI is replaced by a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tendro-leads-'));
const outbox = path.join(tmp, 'outbox');
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', GEMINI_API_KEY: 'test-key', MAIL_DEV_OUTBOX: outbox, APP_URL: 'https://example.test',
  LEAD_ASSESS_PER_IP_DAY: '5', AI_DAILY_LANDING: '50', AI_RETRY_DELAY_MS: '5' });
process.env.GOOGLE_TRANSLATE_API_KEY = 'x';

const realFetch = global.fetch;
const sent = [];
let planReply = null;
global.fetch = async (url, options) => {
  if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, options);
  sent.push(options.body);
  if (!planReply) return new Response('{}', { status: 500 });
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(planReply) }] } }] });
};
const task = (n) => ({ id: 't' + n, title: 'Secret task ' + n, description: 'd', phase: n < 3 ? 1 : 2, member: 'M1', days: 4, depends_on: n > 1 ? [{ id: 't' + (n - 1), type: 'mandatory' }] : [] });
const goodPlan = () => ({ feasibility: 'feasible', summary: 'S'.repeat(400), estimated_weeks: 9, requirements: ['a', 'b'], risks: ['r'], phases: ['Analysis', 'Build'], tasks: [1, 2, 3, 4, 5, 6].map(task) });

let pgs, app, ready, pool, server, base;
test.before(async () => {
  pgs = await start();
  process.env.DATABASE_URL = pgs.url;
  require('../src/config');
  delete process.env.GOOGLE_TRANSLATE_API_KEY;
  ({ app, ready, pool } = require('../server.js'));
  await ready;
  server = app.listen(0);
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => { server.close(); await pool.end(); await pgs.stop(); });

// an array of pairs lets a field repeat, like a browser form with several ticked boxes
const post = (url, body, cookie = '', headers = {}) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, ...headers }, body: new URLSearchParams(body).toString() });
const get = (url, cookie = '') => fetch(base + url, { redirect: 'manual', headers: { cookie } });
const where = (r) => r.headers.get('location') || '';
const cookieOf = (r, name) => (r.headers.getSetCookie().find((c) => c.startsWith(name + '=')) || '').split(';')[0];
const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
const lastMailTo = (to) => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort() : []).map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8'))).filter((m) => m.to === to).pop();

const idea = (o = {}) => ({ title: 'Clinic booking', description: 'A website where students book university clinic appointments. Write to ali@uni.edu or 0599123456.', weeks: '10', size: '3', tech: 'Node', consent: '1', website: '', ...o });
let pass;

test('assessment: validation, bots and personal details', async () => {
  planReply = goodPlan();
  for (const bad of [{ consent: '' }, { description: 'too short' }, { weeks: '1' }, { size: '9' }, { title: '' }, { website: 'http://spam.test' }]) {
    assert.strictEqual((await post('/api/assess', idea(bad))).status, 400, JSON.stringify(bad));
  }
  assert.strictEqual((await post('/api/assess', idea(), '', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.strictEqual(sent.length, 0, 'no AI call for rejected input');
  const res = await post('/api/assess', [...Object.entries(idea()), ['specialties', 'backend'], ['specialties', 'design'], ['specialties', 'hacker']]);
  assert.strictEqual(res.status, 200);
  pass = cookieOf(res, 'lead');
  assert.match(pass, /^lead=[a-f0-9]{48}$/);
  assert.match(res.headers.getSetCookie().join(), /HttpOnly/);
  for (const secret of ['ali@uni.edu', '0599123456']) assert.ok(!sent[0].includes(secret), 'sent ' + secret);
  assert.match(sent[0], /M1 \(backend\), M2 \(design\), M3/);
});

test('visitors get a teaser, never the whole plan', async () => {
  const res = await post('/api/assess', idea());
  const raw = await res.text(), p = JSON.parse(raw).preview;
  assert.strictEqual(p.tasks.length, 3); assert.strictEqual(p.locked, 3); assert.strictEqual(p.total, 6); assert.strictEqual(p.links, 5);
  assert.ok(p.summary.length <= 220);
  for (const hidden of ['Secret task 4', 'Secret task 5', 'Secret task 6']) assert.ok(!raw.includes(hidden), hidden + ' leaked');
  assert.ok(!raw.includes('token'), 'the sign-up pass travels only as an HttpOnly cookie');
});

test('without an assessment there is no sign-up, with one there is', async () => {
  const closed = await get('/register');
  assert.strictEqual(closed.status, 403);
  assert.match(await closed.text(), /href="\/welcome#idea"/);
  const open = await get('/register', pass);
  assert.strictEqual(open.status, 200);
  assert.match(await open.text(), /Clinic booking/);
});

test('signing up with the pass creates the team, the project and the full plan', async () => {
  const r = await post('/register', { name: 'Lina Test', email: 'lina@example.com', specialty: 'backend', team: 'Team Lina', new: 'sup3r-secret', confirm: 'sup3r-secret' }, pass);
  const t = where(r).match(/t=([a-f0-9]{48})/)[1];
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM users WHERE email=$1', ['lina@example.com'])).n, 0, 'nothing before the email is verified');
  const code = lastMailTo('lina@example.com').text.match(/\b\d{6}\b/)[0];
  const ok = await post('/verify', { t, code });
  assert.strictEqual(where(ok), '/plan?created=1');
  assert.match(ok.headers.getSetCookie().join(), /lead=;.*Max-Age=0/);
  const leader = cookieOf(ok, 'sid');
  const user = await one("SELECT * FROM users WHERE email='lina@example.com'");
  const project = await one('SELECT p.* FROM projects p JOIN team_members tm ON tm.team_id=p.team_id WHERE tm.user_id=$1 AND tm.role=$2', [user.id, 'leader']);
  assert.strictEqual(project.name, 'Clinic booking');
  // first the team: the plan is rebuilt on the real members' specialities
  const roster = await (await get('/plan', leader)).text();
  assert.match(roster, /name="spec_1"/); assert.ok(!roster.includes('Secret task 6'), 'no plan before the team is described');
  const csrf = roster.match(/name="_csrf" value="([^"]+)"/)[1];
  const built = await post('/plan/team', { _csrf: csrf, project_id: project.id, spec_0: 'backend', name_1: 'Omar', spec_1: 'design' }, leader);
  assert.strictEqual(where(built), '/plan');
  const review = await (await get('/plan', leader)).text();
  assert.match(review, /Secret task 6/); assert.match(review, /Omar/);
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM sections WHERE project_id=$1', [project.id])).n, 0, 'nothing before the leader approves');
  assert.strictEqual((await one("SELECT status FROM leads WHERE user_id=$1", [user.id])).status, 'used');
  // one assessment, one account
  assert.strictEqual((await get('/register', pass)).status, 403);
  assert.strictEqual((await post('/register', { name: 'X', email: 'x2@example.com', specialty: 'backend', team: 'T', new: 'sup3r-secret', confirm: 'sup3r-secret' }, pass)).status, 403);
  assert.ok(!(await (await get('/', leader)).text()).includes('مقدمة عن الموضوع'), 'nothing from other teams');
});

test('two sign-ups racing on one pass open a single account', async () => {
  const res = await post('/api/assess', idea({ title: 'Race' }));
  const p = cookieOf(res, 'lead');
  const start = async (email) => where(await post('/register', { name: 'R', email, specialty: 'backend', team: 'T', new: 'sup3r-secret', confirm: 'sup3r-secret' }, p)).match(/t=([a-f0-9]{48})/)[1];
  const [t1, t2] = [await start('r1@example.com'), await start('r2@example.com')];
  const c1 = lastMailTo('r1@example.com').text.match(/\b\d{6}\b/)[0], c2 = lastMailTo('r2@example.com').text.match(/\b\d{6}\b/)[0];
  await Promise.all([post('/verify', { t: t1, code: c1 }), post('/verify', { t: t2, code: c2 })]);
  assert.strictEqual((await one("SELECT COUNT(*)::int n FROM users WHERE email IN ('r1@example.com','r2@example.com')")).n, 1);
});

test('per-visitor AI limit and AI failures never block signing up', async () => {
  planReply = null; // provider down: the idea is saved without a preview and the visitor can still sign up
  const down = await post('/api/assess', idea({ title: 'Other' }));
  assert.strictEqual(down.status, 200);
  assert.deepStrictEqual(JSON.parse(await down.text()), { preview: null, saved: true });
  assert.ok(cookieOf(down, 'lead'), 'a sign-up pass all the same');
  planReply = goodPlan();
  const kinds = [];
  for (let i = 0; i < 12; i++) kinds.push(JSON.parse(await (await post('/api/assess', idea({ title: 'Idea ' + i }))).text()).preview ? 'ai' : 'saved');
  // earlier tests in this file used some of this address's AI previews already
  assert.strictEqual((await one("SELECT COUNT(*)::int n FROM leads WHERE plan<>'null'")).n, 5, 'AI previews stop at the per-address limit (LEAD_ASSESS_PER_IP_DAY=5 here)');
  assert.deepStrictEqual(kinds.slice(-2), ['saved', 'saved'], 'then the idea is just saved');
});

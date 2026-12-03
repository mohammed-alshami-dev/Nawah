// The planning assistant. The AI providers are replaced by stubs: no key and no network is used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tendro-plan-'));
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', GEMINI_API_KEY: 'test-gemini-key', GROQ_API_KEY: 'test-groq-key', AI_DAILY_PER_PROJECT: '8' });
// keep config.js from loading a real translation key out of a developer's .env
process.env.GOOGLE_TRANSLATE_API_KEY = 'x';

const realFetch = global.fetch;
const calls = [];
let reply = { gemini: null, groq: null }; // an object is returned as the model's JSON; a number is an HTTP error
global.fetch = async (url, options) => {
  const who = String(url).includes('generativelanguage.googleapis.com') ? 'gemini' : String(url).includes('api.groq.com') ? 'groq' : null;
  if (!who) return realFetch(url, options);
  calls.push({ who, url: String(url), headers: options.headers, body: options.body });
  const r = reply[who];
  if (typeof r === 'number' || r === null) return new Response('{}', { status: r || 500 });
  const content = typeof r === 'string' ? r : JSON.stringify(r);
  return Response.json(who === 'gemini' ? { candidates: [{ content: { parts: [{ text: content }] } }] } : { choices: [{ message: { content } }] });
};

let pgs, app, ready, pool, server, base, planner;
test.before(async () => {
  pgs = await start();
  process.env.DATABASE_URL = pgs.url;
  require('../src/config');
  delete process.env.GOOGLE_TRANSLATE_API_KEY;
  ({ app, ready, pool } = require('../server.js'));
  planner = require('../src/planner');
  await ready;
  server = app.listen(0);
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => { server.close(); await pool.end(); await pgs.stop(); });

const send = (url, body, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: { cookie } });
const html = async (url, cookie) => (await get(url, cookie)).text();
const where = (r) => r.headers.get('location') || '';
const one = async (sql, params) => (await pool.query(sql, params)).rows[0];

async function person(name, specialty, teamId, role) {
  const bcrypt = require('bcryptjs');
  const u = await one("INSERT INTO users(username,name,pass_hash,email,specialty) VALUES($1,$2,$3,$4,$5) RETURNING id", [name, 'Name-' + name, await bcrypt.hash('password-123', 4), name + '@example.com', specialty]);
  await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  const r = await send('/login', { identifier: name + '@example.com', password: 'password-123' }, '');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  return { id: u.id, cookie };
}

const task = (id, extra = {}) => ({ id, title: 'Task ' + id, description: 'desc', phase: 1, member: 'M1', days: 3, depends_on: [], ...extra });
const goodPlan = () => ({ feasibility: 'feasible', summary: 'Looks fine', estimated_weeks: 9, requirements: ['db'], risks: ['time'], phases: ['Study <b>', 'Build', 'Test'],
  tasks: [task('a', { title: '<script>alert(1)</script>', depends_on: [{ id: 'd', type: 'mandatory' }] }), task('b', { phase: 2, member: 'M2', depends_on: [{ id: 'a', type: 'mandatory' }] }),
    task('c', { phase: 2, member: 'M9', depends_on: [{ id: 'a', type: 'helpful' }, { id: 'c' }, { id: 'zzz' }] }), task('d', { phase: 3, depends_on: [{ id: 'b', type: 'mandatory' }] }), task('e', { phase: 99, days: -4 })] });

test('model output is cleaned: bad values clamped, unknown members dropped, cycles broken', () => {
  const plan = planner.acceptPlan(goodPlan(), [{ id: 11, label: 'M1' }, { id: 22, label: 'M2' }]);
  assert.strictEqual(plan.tasks.length, 5);
  assert.strictEqual(plan.tasks[2].owner, null);
  assert.deepStrictEqual(plan.tasks[2].deps, [{ on: 0, type: 'helpful' }]);
  assert.strictEqual(plan.tasks[4].phase, 3); assert.strictEqual(plan.tasks[4].days, 1);
  // a -> d -> b -> a was a loop: it must not survive
  const visit = (i, seen) => { assert.ok(!seen.has(i), 'cycle'); for (const d of plan.tasks[i].deps) visit(d.on, new Set([...seen, i])); };
  plan.tasks.forEach((_, i) => visit(i, new Set()));
  for (const junk of [null, {}, { tasks: 'x' }, { phases: [], tasks: [] }, { phases: ['p'], tasks: [task('a')] }]) assert.strictEqual(planner.acceptPlan(junk, [{ id: 1, label: 'M1' }]), null);
});

let leader, member, outsider, projectId, teamId, csrf;
test('only the leader of an empty project can use the assistant', async () => {
  teamId = (await one("INSERT INTO teams(name) VALUES('Plan team') RETURNING id")).id;
  projectId = (await one("INSERT INTO projects(team_id,name) VALUES($1,'Clinic booking') RETURNING id", [teamId])).id;
  leader = await person('lead', 'backend', teamId, 'leader');
  member = await person('mate', 'design', teamId, 'member');
  assert.match(await html('/', leader.cookie), /href="\/plan"/);
  assert.ok(!/href="\/plan"/.test(await html('/', member.cookie)));
  assert.strictEqual((await get('/plan', member.cookie)).status, 403);
  csrf = (await html('/plan', leader.cookie)).match(/name="_csrf" value="([^"]+)"/)[1];
  assert.strictEqual((await send('/plan/start', { _csrf: 'bad', project_id: projectId }, leader.cookie)).status, 403);
});

const input = () => ({ _csrf: csrf, project_id: projectId, description: 'A system to book clinic appointments. Contact ali@uni.edu or 0599123456 now.', weeks: '10', tech: 'Node', consent: '1' });

test('interview: consent is required, personal details never leave the server', async () => {
  reply = { gemini: { questions: ['Who are the users?', 'Web or mobile?', 'x', 'y'] }, groq: null };
  assert.match(where(await send('/plan/start', { ...input(), consent: '' }, leader.cookie)), /e=input/);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(where(await send('/plan/start', input(), leader.cookie)), '/plan');
  const call = calls.at(-1);
  assert.strictEqual(call.who, 'gemini');
  for (const secret of ['ali@uni.edu', '0599123456', 'Name-lead', 'lead@example.com', 'Plan team']) assert.ok(!call.body.includes(secret), 'sent ' + secret);
  assert.match(call.body, /M1 \(backend\), M2 \(design\)/);
  assert.ok(!call.url.includes('test-gemini-key'), 'the key is not in the URL');
  const page = await html('/plan', leader.cookie);
  assert.match(page, /Who are the users\?/); assert.strictEqual((page.match(/name="answer_/g) || []).length, 3);
});

test('a reply wrapped in extra text still parses; a malformed reply is retried once', async () => {
  const { generate } = require('../src/ai');
  const accept = (raw) => (raw && raw.ok ? raw : null);
  reply = { gemini: 'Here is the plan:\n```json\n{"ok":true}\n```\nGood luck!', groq: null };
  assert.deepStrictEqual(await generate('s', 'u', accept), { ok: true });
  // first reply broken, second fine: one retry with the same provider, Groq is not needed
  const before = calls.length;
  let n = 0;
  reply = { gemini: null, groq: null };
  const real = global.fetch;
  global.fetch = async (url, options) => {
    if (!String(url).includes('generativelanguage')) return real(url, options);
    calls.push({ who: 'gemini', url: String(url), body: options.body });
    const text = ++n === 1 ? '{"ok":tr' : '{"ok":true}';
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  };
  try { assert.deepStrictEqual(await generate('s', 'u', accept), { ok: true }); } finally { global.fetch = real; }
  assert.deepStrictEqual(calls.slice(before).map((c) => c.who), ['gemini', 'gemini']);
});

test('when Gemini fails Groq answers; when both fail the input is kept', async () => {
  reply = { gemini: 429, groq: 'not json at all' };
  assert.match(where(await send('/plan/generate', { _csrf: csrf, project_id: projectId, answer_0: 'patients' }, leader.cookie)), /e=busy/);
  assert.match(await html('/plan', leader.cookie), /patients/);
  reply = { gemini: 429, groq: goodPlan() };
  assert.strictEqual(where(await send('/plan/generate', { _csrf: csrf, project_id: projectId, answer_0: 'patients' }, leader.cookie)), '/plan');
  assert.deepStrictEqual(calls.slice(-2).map((c) => c.who), ['gemini', 'groq']);
});

test('the review page escapes model text, and nothing is saved before approval', async () => {
  const page = await html('/plan', leader.cookie);
  assert.ok(!page.includes('<script>alert(1)'));
  assert.match(page, /&lt;script&gt;alert\(1\)/);
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM sections WHERE project_id=$1', [projectId])).n, 0);
});

test('approval creates sections and dependencies that show in the work flow, exactly once', async () => {
  outsider = (await one("SELECT id FROM users WHERE username='huda'")).id;
  const fields = { _csrf: csrf, project_id: projectId };
  for (let i = 0; i < 5; i++) Object.assign(fields, { ['title_' + i]: i === 0 ? 'Edited <i>title</i>' : 'Task ' + i, ['phase_' + i]: String(i < 2 ? 1 : 2), ['owner_' + i]: String(i === 1 ? outsider : member.id), ['keep_' + i]: '1' });
  assert.match(where(await send('/plan/approve', { _csrf: csrf, project_id: projectId, keep_0: '1' }, leader.cookie)), /e=empty/);
  delete fields.keep_4;
  const [a, b] = await Promise.all([send('/plan/approve', fields, leader.cookie), send('/plan/approve', fields, leader.cookie)]);
  assert.ok([where(a), where(b)].includes('/flow'));
  const rows = (await pool.query('SELECT * FROM sections WHERE project_id=$1 ORDER BY pos', [projectId])).rows;
  assert.strictEqual(rows.length, 4);
  assert.strictEqual(rows[1].owner_id, null, 'a person from another team cannot be assigned');
  assert.strictEqual(rows[1].edit_mode, 'team');
  assert.ok((await one('SELECT COUNT(*)::int n FROM section_deps d JOIN sections s ON s.id=d.section_id WHERE s.project_id=$1', [projectId])).n >= 2);
  for (const url of ['/', '/flow', '/sections/' + rows[0].id]) {
    const page = await html(url, member.cookie);
    assert.ok(!page.includes('<i>title</i>') && !page.includes('Study <b>'), 'unescaped on ' + url);
    assert.match(page, /Edited &lt;i&gt;title/, url);
  }
  assert.match(await html('/', member.cookie), /Study &lt;b&gt;/);
  assert.strictEqual(where(await get('/plan', leader.cookie)), '/flow');
});

test('daily quota stops further calls to the providers', async () => {
  const other = (await one("INSERT INTO projects(team_id,name) VALUES($1,'Second') RETURNING id", [teamId])).id;
  const cookie = leader.cookie + '; project=' + other;
  for (let i = 0; i < 8; i++) await pool.query('INSERT INTO ai_usage(project_id,user_id,created_at) VALUES($1,$2,$3)', [other, 999, Date.now()]);
  const before = calls.length;
  assert.match(where(await send('/plan/start', { ...input(), project_id: other }, cookie)), /e=quota/);
  assert.strictEqual(calls.length, before);
  // a stale form from another project does nothing
  assert.strictEqual(where(await send('/plan/start', input(), cookie)), '/plan');
  assert.strictEqual(calls.length, before);
});

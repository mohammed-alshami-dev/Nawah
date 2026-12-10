// The planning assistant. The AI providers are replaced by stubs: no key and no network is used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tendro-plan-'));
const outbox = path.join(tmp, 'outbox');
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', GEMINI_API_KEY: 'test-gemini-key', GROQ_API_KEY: 'test-groq-key', AI_DAILY_PER_PROJECT: '12', AI_RETRY_DELAY_MS: '5', MAIL_DEV_OUTBOX: outbox, APP_URL: 'https://example.test' });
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

const outsiderId = () => outsiderUid;
let outsiderUid = 0;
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
  outsiderUid = (await one("SELECT id FROM users WHERE username='huda'")).id;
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

test('a short overload (503) is retried once; a quota error (429) is not', async () => {
  const { generate } = require('../src/ai');
  const accept = (raw) => (raw && raw.ok ? raw : null);
  const real = global.fetch;
  const run = async (statuses) => {
    const seen = [];
    global.fetch = async (url, options) => {
      if (!String(url).includes('generativelanguage') && !String(url).includes('api.groq.com')) return real(url, options);
      const who = String(url).includes('groq') ? 'groq' : 'gemini';
      const status = who === 'gemini' ? statuses.shift() : 500;
      seen.push(who + ':' + status);
      return status === 200 ? Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }) : new Response('{}', { status });
    };
    try { return { result: await generate('s', 'u', accept), seen }; } finally { global.fetch = real; }
  };
  let r = await run([503, 200]);
  assert.deepStrictEqual(r.result, { ok: true }); assert.deepStrictEqual(r.seen, ['gemini:503', 'gemini:200']);
  r = await run([429, 200]);
  assert.strictEqual(r.result, null); assert.deepStrictEqual(r.seen, ['gemini:429', 'groq:500', 'groq:500']);
});

const team = (rows) => {
  const body = { _csrf: csrf, project_id: projectId };
  rows.forEach((r, i) => { if (r.uid) body['uid_' + i] = r.uid; body['name_' + i] = r.name || ''; body['spec_' + i] = r.spec || ''; if (r.email) body['email_' + i] = r.email; });
  return send('/plan/team', body, leader.cookie);
};

test('no plan without the team: answers lead to the team step, which needs names and specialities', async () => {
  const before = calls.length;
  assert.strictEqual(where(await send('/plan/generate', { _csrf: csrf, project_id: projectId, answer_0: 'patients' }, leader.cookie)), '/plan');
  assert.strictEqual(calls.length, before, 'answering does not call the AI');
  const page = await html('/plan', leader.cookie);
  assert.match(page, /name="spec_0"/); assert.match(page, /value="Name-lead"/); assert.match(page, /value="Name-mate"/);
  for (const [rows, code] of [
    [[{ spec: 'backend' }], 'roster'], // only the leader, although someone else is on the team
    [[{}], 'roster'],
    [[{ spec: 'backend' }, { name: 'Sara' }], 'roster'], // a member without a speciality
    [[{ spec: 'backend' }, { name: 'Sara', spec: 'design', email: 'not-an-email' }], 'roster-email'],
    [[{ spec: 'backend' }, { name: 'A', spec: 'design', email: 'a@example.com' }, { name: 'B', spec: 'ai', email: 'A@example.com' }], 'roster-email'],
  ]) assert.match(where(await team(rows)), new RegExp('e=' + code + '$'), JSON.stringify(rows));
  assert.strictEqual(calls.length, before, 'no AI call for an incomplete team');
  const approve = await send('/plan/approve', { _csrf: csrf, project_id: projectId, keep_0: '1' }, leader.cookie);
  assert.notStrictEqual(where(approve), '/flow');
});

test('the plan is built on the team: specialities only, never names or emails; Groq takes over when Gemini fails', async () => {
  reply = { gemini: 429, groq: 'not json at all' };
  const rows = [{ spec: 'backend' }, { uid: member.id, spec: 'design' }, { name: 'Sara Hidden', spec: 'frontend', email: 'sara@example.com' }, { uid: outsiderId(), name: 'Intruder', spec: 'ai' }];
  assert.match(where(await team(rows)), /e=busy/);
  reply = { gemini: 429, groq: goodPlan() };
  assert.strictEqual(where(await team(rows)), '/plan');
  assert.deepStrictEqual(calls.slice(-2).map((c) => c.who), ['gemini', 'groq']);
  const body = calls.at(-1).body;
  assert.match(body, /M1 \(backend\), M2 \(design\), M3 \(frontend\)/);
  for (const secret of ['Sara Hidden', 'sara@example.com', 'Name-mate', 'Intruder']) assert.ok(!body.includes(secret), 'sent ' + secret);
  const draft = JSON.parse((await one('SELECT roster FROM plan_drafts WHERE project_id=$1', [projectId])).roster);
  assert.deepStrictEqual(draft.map((r) => r.name), ['Name-lead', 'Name-mate', 'Sara Hidden'], 'someone from another team is not added');
  const page = await html('/plan', leader.cookie);
  assert.match(page, /Sara Hidden/); assert.match(page, /href="\/plan\?team=edit"/);
});

test('the review page escapes model text, and nothing is saved before approval', async () => {
  const page = await html('/plan', leader.cookie);
  assert.ok(!page.includes('<script>alert(1)'));
  assert.match(page, /&lt;script&gt;alert\(1\)/);
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM sections WHERE project_id=$1', [projectId])).n, 0);
});

test('approval creates sections and dependencies that show in the work flow, exactly once', async () => {
  const fields = { _csrf: csrf, project_id: projectId };
  // slots: 0 leader, 1 mate (joined), 2 Sara (not joined, has an email); 9 is not a slot
  for (let i = 0; i < 5; i++) Object.assign(fields, { ['title_' + i]: i === 0 ? 'Edited <i>title</i>' : 'Task ' + i, ['phase_' + i]: String(i < 2 ? 1 : 2), ['owner_' + i]: ['1', '9', '2', '0', '1'][i], ['keep_' + i]: '1' });
  assert.match(where(await send('/plan/approve', { _csrf: csrf, project_id: projectId, keep_0: '1' }, leader.cookie)), /e=empty/);
  delete fields.keep_4;
  const [a, b] = await Promise.all([send('/plan/approve', fields, leader.cookie), send('/plan/approve', fields, leader.cookie)]);
  assert.deepStrictEqual([where(a), where(b)].sort(), ['/flow', '/plan'], 'a double click shows no error');
  assert.strictEqual(where(await get('/plan', leader.cookie)), '/flow');
  const rows = (await pool.query('SELECT * FROM sections WHERE project_id=$1 ORDER BY pos', [projectId])).rows;
  assert.strictEqual(rows.length, 4);
  assert.strictEqual(rows[0].owner_id, member.id);
  assert.strictEqual(rows[1].owner_id, null, 'an unknown slot leaves the task unassigned');
  assert.strictEqual(rows[1].edit_mode, 'team');
  // Sara was invited when the plan was approved, and owns her task
  const sara = await one("SELECT id,name,must_change_password FROM users WHERE email='sara@example.com'");
  assert.ok(sara && sara.must_change_password);
  assert.strictEqual(sara.name, 'Sara Hidden', 'the invited account takes the name the leader wrote');
  assert.strictEqual(rows[2].owner_id, sara.id);
  assert.strictEqual(fs.readdirSync(outbox).filter((f) => fs.readFileSync(path.join(outbox, f), 'utf8').includes('sara@example.com')).length, 1, 'invited exactly once');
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
  for (let i = 0; i < Number(process.env.AI_DAILY_PER_PROJECT); i++) await pool.query('INSERT INTO ai_usage(project_id,user_id,created_at) VALUES($1,$2,$3)', [other, 999, Date.now()]);
  const before = calls.length;
  assert.match(where(await send('/plan/start', { ...input(), project_id: other }, cookie)), /e=quota/);
  assert.strictEqual(calls.length, before);
  // a stale form from another project does nothing
  assert.strictEqual(where(await send('/plan/start', input(), cookie)), '/plan');
  assert.strictEqual(calls.length, before);
});

test('a student working alone is asked once, then gets a plan sized for one person with every task theirs', async () => {
  const t = (await one("INSERT INTO teams(name) VALUES('Solo') RETURNING id")).id;
  const solo = await person('solo', '', t, 'leader');
  const project = (await one("INSERT INTO projects(team_id,name) VALUES($1,'Solo project') RETURNING id", [t])).id;
  await pool.query('INSERT INTO plan_drafts(project_id,input,questions,updated_at) VALUES($1,$2,$3,$4)', [project, JSON.stringify({ title: 'Solo', description: 'x'.repeat(40), weeks: 10, answers: [] }), '[]', Date.now()]);
  const token = (await one('SELECT csrf FROM sessions WHERE id=$1', [solo.cookie.slice(4)])).csrf;
  const submit = (extra) => send('/plan/team', { _csrf: token, project_id: project, ...extra }, solo.cookie);
  const before = calls.length;

  assert.match(where(await submit({})), /e=roster$/, 'a speciality is still needed');
  const ask = where(await submit({ spec_0: 'backend' }));
  assert.strictEqual(ask, '/plan?team=alone&spec=backend');
  assert.match(await html(ask, solo.cookie), /name="solo" value="1"/);
  assert.match(await html('/plan?team=edit&spec=backend', solo.cookie), /value="backend" selected/, 'going back keeps the speciality');
  assert.ok(!(await html('/plan?team=alone&spec=%22%3E%3Cb%3E', solo.cookie)).includes('"><b>'));
  assert.strictEqual(calls.length, before, 'no AI call before the answer');

  reply = { gemini: 500, groq: 'not json' };
  assert.match(where(await submit({ spec_0: 'backend', solo: '1' })), /e=busy/);
  assert.match(await html('/plan', solo.cookie), /value="backend" selected/, 'the team step is kept when the AI fails');
  reply = { gemini: goodPlan() };
  assert.strictEqual(where(await submit({ spec_0: 'backend', solo: '1' })), '/plan');
  assert.match(calls.at(-1).body, /One student does this project alone/);
  const plan = JSON.parse((await one('SELECT plan FROM plan_drafts WHERE project_id=$1', [project])).plan);
  assert.ok(plan.tasks.length && plan.tasks.every((x) => x.owner === 0));

  const fields = { _csrf: token, project_id: project };
  plan.tasks.forEach((x, i) => Object.assign(fields, { ['title_' + i]: x.title, ['phase_' + i]: String(x.phase), ['owner_' + i]: String(x.owner), ['keep_' + i]: '1' }));
  assert.strictEqual(where(await send('/plan/approve', fields, solo.cookie)), '/flow');
  const rows = (await pool.query('SELECT owner_id FROM sections WHERE project_id=$1', [project])).rows;
  assert.ok(rows.length >= 4 && rows.every((r) => r.owner_id === solo.id));
});

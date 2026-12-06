// The writing assistant inside a section: editors get a draft, better wording or review notes (canned in preview mode),
// nothing is saved by it, supervisors and outsiders cannot use it, and it has its own daily limit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-sectionai-'));
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: path.join(tmp, 'outbox'), APP_URL: 'https://example.test',
  AI_DEV_FAKE: '1', COOKIE_SECURE: '0', AI_DAILY_SECTION_PER_USER: '5' }); // canned answers: never the real keys from .env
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

const send = (url, body, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, 'x-requested-with': 'fetch' }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: { cookie } });
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
async function person(name, teamId, role) {
  const bcrypt = require('bcryptjs');
  const u = await one('INSERT INTO users(username,name,pass_hash,email,specialty) VALUES($1,$1,$2,$3,$4) RETURNING id', [name, await bcrypt.hash('password-123', 4), name + '@example.com', 'backend']);
  if (teamId) await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  const r = await send('/login', { identifier: name + '@example.com', password: 'password-123' }, '');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const csrf = (await (await get('/password', cookie)).text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { id: u.id, cookie, csrf };
}
const ask = (who, id, action, content) => send(`/sections/${id}/ai`, { _csrf: who.csrf, action, ...(content === undefined ? {} : { content }) }, who.cookie);
let writer, sup, outsider, sectionId;

test('setup', async () => {
  const teamId = (await one("INSERT INTO teams(name) VALUES('فريق المساعد') RETURNING id")).id;
  const projectId = (await one("INSERT INTO projects(team_id,name,brief) VALUES($1,'منصة العيادات',$2) RETURNING id", [teamId, JSON.stringify({ description: 'حجز مواعيد' })])).id;
  writer = await person('Lina', teamId, 'leader');
  sup = await person('DrSaad', teamId, 'supervisor');
  outsider = await person('Nobody', null);
  sectionId = (await one("INSERT INTO sections(unit,pos,title,project_id,owner_id,content) VALUES(1,0,'المقدمة',$1,$2,'') RETURNING id", [projectId, writer.id])).id;
});

test('the section page shows the assistant to editors only', async () => {
  assert.match(await (await get(`/sections/${sectionId}`, writer.cookie)).text(), /id="ai-box"[\s\S]*data-ai="draft"[\s\S]*section-ai\.js/);
  assert.doesNotMatch(await (await get(`/sections/${sectionId}`, sup.cookie)).text(), /ai-box|section-ai\.js/);
});

test('a draft for an empty section; nothing is saved', async () => {
  const r = await ask(writer, sectionId, 'draft', '');
  assert.strictEqual(r.status, 200);
  const data = await r.json();
  assert.strictEqual(data.action, 'draft');
  assert.match(data.text, /المقدمة/);
  assert.match(data.text, /منصة العيادات/);
  assert.strictEqual((await one('SELECT content FROM sections WHERE id=$1', [sectionId])).content, '');
  assert.strictEqual(Number((await one('SELECT COUNT(*) n FROM section_versions WHERE section_id=$1', [sectionId])).n), 0);
  assert.strictEqual(Number((await one("SELECT COUNT(*) n FROM ai_usage WHERE kind='section' AND user_id=$1", [writer.id])).n), 1);
});

test('improve and review need some text; review returns notes', async () => {
  const short = await ask(writer, sectionId, 'improve', 'قصير');
  assert.strictEqual(short.status, 400);
  assert.match((await short.json()).error, /اكتب بضعة أسطر/);
  const text = 'يهدف هذا المشروع إلى تسهيل حجز المواعيد في العيادات للمرضى والأطباء.';
  const improved = await (await ask(writer, sectionId, 'improve', text)).json();
  assert.ok(improved.text.startsWith(text));
  const review = await (await ask(writer, sectionId, 'review', text)).json();
  assert.ok(Array.isArray(review.notes) && review.notes.length >= 2);
  assert.strictEqual((await ask(writer, sectionId, 'translate', text)).status, 400, 'unknown actions are refused');
});

test('supervisors and outsiders cannot use it; the daily limit applies', async () => {
  assert.strictEqual((await ask(sup, sectionId, 'draft', '')).status, 403);
  assert.strictEqual((await ask(outsider, sectionId, 'draft', '')).status, 404);
  assert.strictEqual((await send(`/sections/${sectionId}/ai`, { action: 'draft' }, writer.cookie)).status, 403, 'needs the form token');
  // 3 calls used so far (draft, improve, review; refused requests are not counted); the limit is 5
  assert.strictEqual((await ask(writer, sectionId, 'draft', '')).status, 200);
  assert.strictEqual((await ask(writer, sectionId, 'draft', '')).status, 200);
  const over = await ask(writer, sectionId, 'draft', '');
  assert.strictEqual(over.status, 429);
  assert.match((await over.json()).error, /للحد اليومي/);
});

// The progress page: correct totals, per-member and per-phase numbers, who has been quiet, supervisor never listed,
// and nobody outside the team can see it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-progress-'));
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: path.join(tmp, 'outbox'), APP_URL: 'https://example.test' });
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

const send = (url, body, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: { cookie } });
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
async function person(name, teamId, role) {
  const bcrypt = require('bcryptjs');
  const u = await one('INSERT INTO users(username,name,pass_hash,email,specialty) VALUES($1,$1,$2,$3,$4) RETURNING id', [name, await bcrypt.hash('password-123', 4), name + '@example.com', 'backend']);
  if (teamId) await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  const r = await send('/login', { identifier: name + '@example.com', password: 'password-123' }, '');
  return { id: u.id, cookie: r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0] };
}
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString();
// the text of the member row that starts with this name
const memberRow = (html, name) => (html.split('<li class="pg-member">').find((part) => (part.includes(`<strong>${name}</strong>`) || part.includes(`>${name}</a></strong>`))) || '').split('</li>')[0];
let teamId, projectId, leader, busy, quiet, sup, outsider;

test('setup: a project with tasks in two phases', async () => {
  teamId = (await one("INSERT INTO teams(name) VALUES('Team P') RETURNING id")).id;
  projectId = (await one('INSERT INTO projects(team_id,name) VALUES($1,$2) RETURNING id', [teamId, 'Proj P'])).id;
  leader = await person('Rana', teamId, 'leader');
  busy = await person('Adam', teamId, 'member');
  quiet = await person('Zaid', teamId, 'member');
  sup = await person('DrSalim', teamId, 'supervisor');
  outsider = await person('Other', null);
  const sec = (unit, title, owner, status, extra = {}) => pool.query(`INSERT INTO sections(unit,pos,title,project_id,owner_id,status,due_date,review_state,updated_at,updated_by)
    VALUES($1,0,$2,$3,$4,$5,$6,$7,$8,$9)`, [unit, title, projectId, owner, status, extra.due || null, extra.review || null, extra.at || null, extra.by || null]);
  await sec(1, 'A1', busy.id, 'done', { review: 'approved', at: daysAgo(1), by: busy.id });
  await sec(1, 'A2', busy.id, 'doing', { at: daysAgo(0), by: busy.id });
  await sec(2, 'Z1', quiet.id, 'todo', { due: '2020-01-01', at: daysAgo(20), by: quiet.id });
  await sec(2, 'L1', leader.id, 'review');
  await sec(2, 'T1', null, 'done');
});

test('totals, per member and per phase', async () => {
  const html = await (await get('/progress', leader.cookie)).text();
  // 2 of 5 complete = 40%
  assert.match(html, /<progress class="pg-main" max="100" value="40"/);
  assert.match(html, /<div class="pg-tile late"><b>1<\/b>/);
  assert.match(html, /<div class="pg-tile ok"><b>1<\/b>/);
  const adam = memberRow(html, 'Adam');
  assert.match(adam, /value="50"/);
  assert.match(adam, /نشط اليوم/);
  const zaid = memberRow(html, 'Zaid');
  assert.match(zaid, /value="0"/);
  assert.match(zaid, /pg-act quiet/);
  assert.match(zaid, /pg-late/);
  assert.match(memberRow(html, 'Rana'), /لا نشاط بعد/);
  assert.match(html, /<strong>بدون مسؤول<\/strong>/);
  // phase 1: 1 of 2; phase 2: 1 of 3 (33%)
  assert.match(html, /<span class="mut">1\/2<\/span>/);
  assert.match(html, /value="33"/);
});

test('the supervisor sees the page but is never listed as a member', async () => {
  const html = await (await get('/progress', sup.cookie)).text();
  assert.match(html, /تقدّم المشروع/);
  assert.strictEqual(memberRow(html, 'DrSalim'), '');
});

test('a comment counts as activity', async () => {
  const z1 = (await one("SELECT id FROM sections WHERE title='Z1'")).id;
  await pool.query('INSERT INTO comments(section_id,user_id,body,created_at) VALUES($1,$2,$3,$4)', [z1, quiet.id, 'on it', new Date().toISOString()]);
  assert.match(memberRow(await (await get('/progress', leader.cookie)).text(), 'Zaid'), /نشط اليوم/);
});

test('nobody outside the team sees the project', async () => {
  const html = await (await get('/progress', outsider.cookie)).text();
  assert.doesNotMatch(html, /Proj P|Adam/);
  assert.strictEqual((await get('/progress', '')).headers.get('location'), '/login');
});

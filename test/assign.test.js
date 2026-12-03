// The leader assigns tasks; tasks planned for someone who has not joined move to them when invited.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tendro-assign-'));
const outbox = path.join(tmp, 'outbox');
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: outbox, APP_URL: 'https://example.test' });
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
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const csrf = (await (await get('/', cookie)).text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { id: u.id, cookie, csrf };
}
let teamId, projectId, leader, mate, other, s1, s2, s3;

test('setup: a team with tasks for a member who has not joined', async () => {
  teamId = (await one("INSERT INTO teams(name) VALUES('Team A') RETURNING id")).id;
  projectId = (await one('INSERT INTO projects(team_id,name) VALUES($1,$2) RETURNING id', [teamId, 'Proj A'])).id;
  const sec = async (title, extra = {}) => (await one(`INSERT INTO sections(unit,pos,title,project_id,edit_mode,planned_name,planned_specialty) VALUES(1,0,$1,$2,'team',$3,$4) RETURNING id`, [title, projectId, extra.name || null, extra.spec || null])).id;
  s1 = await sec('Build UI', { name: 'Omar', spec: 'frontend' });
  s2 = await sec('Style pages', { name: 'Omar', spec: 'frontend' });
  s3 = await sec('Write docs');
  leader = await person('lead', teamId, 'leader');
  mate = await person('mate', teamId, 'member');
  other = await person('stranger', null, null);
});

test('only the leader assigns, and only to members of the team', async () => {
  assert.strictEqual((await send(`/sections/${s3}/owner`, { _csrf: mate.csrf, owner: mate.id }, mate.cookie)).status, 403);
  await send(`/sections/${s3}/owner`, { _csrf: leader.csrf, owner: other.id }, leader.cookie);
  assert.strictEqual((await one('SELECT owner_id FROM sections WHERE id=$1', [s3])).owner_id, null, 'not to someone outside the team');
  const page = await (await get(`/sections/${s3}`, leader.cookie)).text();
  assert.match(page, /action="\/sections\/\d+\/owner"/);
  assert.ok(!(await (await get(`/sections/${s3}`, mate.cookie)).text()).includes('/owner"'));
  assert.match((await send(`/sections/${s3}/owner`, { _csrf: leader.csrf, owner: mate.id }, leader.cookie)).headers.get('location'), /assigned=1/);
  const row = await one('SELECT owner_id,edit_mode FROM sections WHERE id=$1', [s3]);
  assert.strictEqual(row.owner_id, mate.id); assert.strictEqual(row.edit_mode, 'owner');
  assert.strictEqual((await one("SELECT COUNT(*)::int n FROM notifications WHERE user_id=$1 AND type='assigned'", [mate.id])).n, 1);
  await send(`/sections/${s3}/owner`, { _csrf: leader.csrf, owner: '' }, leader.cookie);
  assert.strictEqual((await one('SELECT owner_id,edit_mode FROM sections WHERE id=$1', [s3])).edit_mode, 'team');
});

test('inviting a planned member hands over their tasks automatically', async () => {
  const team = await (await get('/team', leader.cookie)).text();
  assert.match(team, /Omar/); assert.match(team, /invite-planned/);
  assert.match(await (await get(`/sections/${s1}`, mate.cookie)).text(), /Omar/);
  assert.strictEqual((await send(`/team/${teamId}/invite-planned`, { _csrf: mate.csrf, name: 'Omar', email: 'omar@example.com' }, mate.cookie)).status, 403);
  await send(`/team/${teamId}/invite-planned`, { _csrf: leader.csrf, name: 'Omar', email: 'omar@example.com' }, leader.cookie);
  const omar = await one("SELECT id,name,specialty,must_change_password FROM users WHERE email='omar@example.com'");
  assert.ok(omar && omar.must_change_password);
  assert.strictEqual(omar.name, 'Omar'); assert.strictEqual(omar.specialty, 'frontend');
  for (const id of [s1, s2]) {
    const r = await one('SELECT owner_id,planned_name FROM sections WHERE id=$1', [id]);
    assert.strictEqual(r.owner_id, omar.id); assert.strictEqual(r.planned_name, null);
  }
  assert.ok(!(await (await get('/team', leader.cookie)).text()).includes('invite-planned'), 'nobody left to invite');
});

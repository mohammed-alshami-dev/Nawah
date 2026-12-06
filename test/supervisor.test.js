// The project supervisor: invited by the leader, reads everything, comments, approves or sends back sections,
// and can never edit, upload, assign or delete anything.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-supervisor-'));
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

const send = (url, body, cookie, headers = {}) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, ...headers }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: { cookie } });
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
const mails = () => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort() : []).map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8')));
async function signIn(identifier, password) {
  const r = await send('/login', { identifier, password }, '');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const csrf = (await (await get('/password', cookie)).text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { cookie, csrf };
}
async function person(name, role) {
  const bcrypt = require('bcryptjs');
  const u = await one('INSERT INTO users(username,name,pass_hash,email,specialty) VALUES($1,$1,$2,$3,$4) RETURNING id', [name, await bcrypt.hash('password-123', 4), name + '@example.com', role === 'supervisor' ? '' : 'backend']);
  await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  return { id: u.id, ...(await signIn(name + '@example.com', 'password-123')) };
}
const notes = async (userId) => (await pool.query('SELECT type,data FROM notifications WHERE user_id=$1 ORDER BY id', [userId])).rows;
let teamId, projectId, leader, member, sup, shared, owned;

test('setup: a team with a leader, a member, a supervisor and two sections', async () => {
  teamId = (await one("INSERT INTO teams(name) VALUES('Team S') RETURNING id")).id;
  projectId = (await one('INSERT INTO projects(team_id,name) VALUES($1,$2) RETURNING id', [teamId, 'Proj S'])).id;
  leader = await person('Lina', 'leader');
  member = await person('Sami', 'member');
  sup = await person('DrHadi', 'supervisor');
  shared = (await one("INSERT INTO sections(unit,pos,title,project_id,edit_mode) VALUES(1,0,'Shared part',$1,'team') RETURNING id", [projectId])).id;
  owned = (await one("INSERT INTO sections(unit,pos,title,project_id,owner_id,content) VALUES(1,1,'Sami part',$1,$2,'first draft') RETURNING id", [projectId, member.id])).id;
  await pool.query("INSERT INTO attachments(section_id,user_id,kind,name,url,created_at) VALUES($1,$2,'link','spec','https://example.com/spec',now()::text)", [shared, member.id]);
});

test('the supervisor reads every section but gets no editor, no upload form and no assign card', async () => {
  const html = await (await get(`/sections/${shared}`, sup.cookie)).text();
  assert.match(html, /id="review"/);
  assert.doesNotMatch(html, /name="content"/);
  assert.doesNotMatch(html, /action="\/sections\/\d+\/attachments"/);
  assert.doesNotMatch(html, /id="assign"/);
  assert.doesNotMatch(html, /action="\/attachments\/\d+\/delete"/);
  // students never see the review card
  assert.doesNotMatch(await (await get(`/sections/${shared}`, member.cookie)).text(), /id="review"/);
  // and the supervisor is not offered as an owner
  assert.doesNotMatch(await (await get(`/sections/${shared}`, leader.cookie)).text(), new RegExp(`<option value="${sup.id}"`));
});

test('the supervisor cannot change content, permissions, files or owners', async () => {
  let r = await send(`/sections/${shared}/save-all`, { _csrf: sup.csrf, content: 'hacked', status: 'done' }, sup.cookie, { 'X-Requested-With': 'fetch' });
  assert.strictEqual(r.status, 403);
  r = await send(`/sections/${shared}/save`, { _csrf: sup.csrf, content: 'hacked' }, sup.cookie);
  assert.strictEqual(r.status, 403);
  r = await send(`/sections/${shared}/links`, { _csrf: sup.csrf, url: 'https://example.com/x' }, sup.cookie);
  assert.match(r.headers.get('location'), /att=readonly/);
  const att = await one('SELECT id FROM attachments WHERE section_id=$1', [shared]);
  r = await send(`/attachments/${att.id}/delete`, { _csrf: sup.csrf }, sup.cookie);
  assert.match(r.headers.get('location'), /att=denied/);
  r = await send(`/sections/${shared}/owner`, { _csrf: sup.csrf, owner: String(sup.id) }, sup.cookie);
  assert.strictEqual(r.status, 403);
  const s = await one('SELECT content,status,owner_id FROM sections WHERE id=$1', [shared]);
  assert.deepStrictEqual([s.content, s.status, s.owner_id], ['', 'todo', null]);
  assert.strictEqual(Number((await one('SELECT COUNT(*) n FROM attachments WHERE section_id=$1', [shared])).n), 1);
});

test('the supervisor can comment', async () => {
  const r = await send(`/sections/${owned}/save-all`, { _csrf: sup.csrf, comment: 'Add references please' }, sup.cookie, { 'X-Requested-With': 'fetch' });
  assert.strictEqual(r.status, 200);
  assert.ok(await one("SELECT 1 FROM comments WHERE section_id=$1 AND user_id=$2 AND body='Add references please'", [owned, sup.id]));
});

test('the supervisor hears only about sections ready for review', async () => {
  await pool.query('DELETE FROM notifications');
  await send(`/sections/${owned}/save-all`, { _csrf: member.csrf, content: 'first draft', status: 'doing' }, member.cookie, { 'X-Requested-With': 'fetch' });
  assert.deepStrictEqual(await notes(sup.id), []);
  await send(`/sections/${owned}/save-all`, { _csrf: member.csrf, content: 'first draft', status: 'review' }, member.cookie, { 'X-Requested-With': 'fetch' });
  assert.deepStrictEqual((await notes(sup.id)).map((n) => n.type), ['status']);
  const list = await (await get('/?review=1', sup.cookie)).text();
  assert.match(list, /Sami part/);
  assert.doesNotMatch(list, /Shared part/);
});

test('asking for changes needs a note, sends the section back and tells the team', async () => {
  await pool.query('DELETE FROM notifications');
  let r = await send(`/sections/${owned}/review`, { _csrf: sup.csrf, decision: 'changes', note: '' }, sup.cookie);
  assert.match(r.headers.get('location'), /review=note/);
  assert.strictEqual((await one('SELECT status FROM sections WHERE id=$1', [owned])).status, 'review');
  r = await send(`/sections/${owned}/review`, { _csrf: sup.csrf, decision: 'changes', note: 'Chapter 2 needs sources' }, sup.cookie);
  assert.match(r.headers.get('location'), /review=changes/);
  const s = await one('SELECT status,review_state,reviewed_by FROM sections WHERE id=$1', [owned]);
  assert.deepStrictEqual([s.status, s.review_state, s.reviewed_by], ['doing', 'changes', sup.id]);
  assert.ok(await one("SELECT 1 FROM comments WHERE section_id=$1 AND body='Chapter 2 needs sources'", [owned]));
  assert.deepStrictEqual((await notes(member.id)).map((n) => [n.type, JSON.parse(n.data).decision]), [['review', 'changes']]);
  assert.match(await (await get(`/sections/${owned}`, member.cookie)).text(), /review-badge changes/);
});

test('sending it for review again clears the old decision; approval completes it', async () => {
  await send(`/sections/${owned}/save-all`, { _csrf: member.csrf, content: 'with sources', status: 'review' }, member.cookie, { 'X-Requested-With': 'fetch' });
  assert.strictEqual((await one('SELECT review_state FROM sections WHERE id=$1', [owned])).review_state, null);
  await send(`/sections/${owned}/review`, { _csrf: sup.csrf, decision: 'approved', note: '' }, sup.cookie);
  const s = await one('SELECT status,review_state FROM sections WHERE id=$1', [owned]);
  assert.deepStrictEqual([s.status, s.review_state], ['done', 'approved']);
  assert.match(await (await get('/', member.cookie)).text(), /review-badge ok/);
  // an edit after approval is flagged
  await send(`/sections/${owned}/save-all`, { _csrf: member.csrf, content: 'with sources, edited', status: 'done' }, member.cookie, { 'X-Requested-With': 'fetch' });
  assert.match(await (await get(`/sections/${owned}`, leader.cookie)).text(), /review-badge warn/);
});

test('only the supervisor can review', async () => {
  const r = await send(`/sections/${shared}/review`, { _csrf: leader.csrf, decision: 'approved' }, leader.cookie);
  assert.strictEqual(r.status, 403);
  assert.strictEqual((await one('SELECT review_state FROM sections WHERE id=$1', [shared])).review_state, null);
});

test('the leader invites a supervisor by email; they join without a speciality and do not count toward the team size', async () => {
  const before = mails().length;
  let r = await send(`/team/${teamId}/invite-supervisor`, { _csrf: leader.csrf, email: 'dr.rana@uni.example' }, leader.cookie);
  assert.strictEqual(r.headers.get('location'), '/team');
  const mail = mails()[before];
  assert.strictEqual(mail.to, 'dr.rana@uni.example');
  assert.match(mail.subject, /للإشراف/);
  const row = await one("SELECT tm.role FROM users u JOIN team_members tm ON tm.user_id=u.id WHERE u.email='dr.rana@uni.example'");
  assert.strictEqual(row.role, 'supervisor');
  // a third supervisor is refused
  r = await send(`/team/${teamId}/invite-supervisor`, { _csrf: leader.csrf, email: 'dr.third@uni.example' }, leader.cookie);
  assert.match(await (await get('/team', leader.cookie)).text(), /للمشروع مشرفان بالفعل/);
  assert.strictEqual(await one("SELECT 1 AS ok FROM users WHERE email='dr.third@uni.example'"), undefined);
  // first sign-in: name and password only
  const password = mail.text.match(/كلمة المرور المؤقتة: (\S+)/)[1];
  const dr = await signIn('dr.rana@uni.example', password);
  const page = await (await get('/first-login', dr.cookie)).text();
  assert.doesNotMatch(page, /name="specialty"/);
  r = await send('/first-login', { _csrf: page.match(/name="_csrf" value="([^"]+)"/)[1], name: 'Dr Rana', new: 'new-password-1', confirm: 'new-password-1' }, dr.cookie);
  assert.strictEqual(r.headers.get('location'), '/?welcome=1');
  // the team page counts students only (leader + member)
  assert.match(await (await get('/team', leader.cookie)).text(), /Proj S · 2 /);
  // a member cannot invite a supervisor
  r = await send(`/team/${teamId}/invite-supervisor`, { _csrf: member.csrf, email: 'x@uni.example' }, member.cookie);
  assert.strictEqual(r.status, 403);
});

test('the leader can remove a supervisor; their comments stay', async () => {
  await send(`/team/${teamId}/supervisors/${sup.id}/remove`, { _csrf: leader.csrf }, leader.cookie);
  assert.strictEqual(await one('SELECT 1 AS ok FROM team_members WHERE team_id=$1 AND user_id=$2', [teamId, sup.id]), undefined);
  assert.ok(await one('SELECT 1 FROM comments WHERE user_id=$1', [sup.id]));
  assert.strictEqual((await get(`/sections/${owned}`, sup.cookie)).status, 404);
});

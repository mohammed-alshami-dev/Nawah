// Nobody with an account is put in a team without accepting; leaving and removing; sign-up keeps what was typed;
// each team has its own file space; "saved" is never said about something that was not saved.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const bcrypt = require('bcryptjs');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-invites-'));
const outbox = path.join(tmp, 'outbox');
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: outbox, APP_URL: 'https://example.test', AI_DEV_FAKE: '1', COOKIE_SECURE: '0', MAX_TEAM_MB: '1' });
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
const html = async (url, cookie) => (await get(url, cookie)).text();
const where = (r) => r.headers.get('location') || '';
const one = async (sql, ...p) => (await pool.query(sql, p)).rows[0];
const person = async (name) => {
  const id = (await one("INSERT INTO users(username,name,pass_hash,email,email_verified_at) VALUES($1,$1,$2,$3,'2026-01-01') RETURNING id", name, await bcrypt.hash('pass-word-11', 4), name + '@example.com')).id;
  const r = await send('/login', { identifier: name + '@example.com', password: 'pass-word-11' });
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  return { id, name, cookie, csrf: (await one('SELECT csrf FROM sessions WHERE id=$1', cookie.slice(4))).csrf };
};
const role = async (team, p) => (await one('SELECT role FROM team_members WHERE team_id=$1 AND user_id=$2', team, p.id))?.role;
const post = (p, url, body = {}) => send(url, { _csrf: p.csrf, ...body }, p.cookie);
const inviteId = async (team, p) => (await one('SELECT id FROM team_invites WHERE team_id=$1 AND user_id=$2', team, p.id))?.id;

let lead, omar, team, project;
test('someone with an account joins only after accepting; their planned tasks wait for them', async () => {
  lead = await person('lead'); omar = await person('omar');
  team = (await one("INSERT INTO teams(name) VALUES('فريق أ') RETURNING id")).id;
  project = (await one("INSERT INTO projects(team_id,name) VALUES($1,'مشروع أ') RETURNING id", team)).id;
  await pool.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'leader')", [team, lead.id]);
  const task = (await one("INSERT INTO sections(unit,pos,title,project_id,status,edit_mode,planned_name,planned_specialty) VALUES(1,0,'مهمة عمر',$1,'todo','team','عمر','backend') RETURNING id", project)).id;

  await post(lead, `/team/${team}/invite-planned`, { name: 'عمر', email: 'omar@example.com' });
  assert.strictEqual(await role(team, omar), undefined, 'not a member yet');
  assert.strictEqual((await get('/sections/' + task, omar.cookie)).status, 404, 'and sees nothing of the project');
  assert.strictEqual((await one('SELECT owner_id FROM sections WHERE id=$1', task)).owner_id, null);
  assert.match(mails('omar@example.com').pop().text, /https:\/\/example\.test\/invitations/);
  const leadPage = await html('/team', lead.cookie);
  assert.match(leadPage, /بانتظار قبول الدعوة/);
  assert.doesNotMatch(leadPage, /invite-planned/, 'the planned name is not offered for a second invitation');

  // the invitation waits in the notifications, on its page, and right after signing in
  assert.match(await html('/notifications', omar.cookie), /دعوة للانضمام إلى فريق/);
  assert.strictEqual(where(await send('/login', { identifier: 'omar@example.com', password: 'pass-word-11' })), '/invitations');
  assert.match(await html('/invitations', omar.cookie), /فريق أ/);

  // only the invited person can answer, and only with the form token
  const id = await inviteId(team, omar), other = await person('other');
  assert.strictEqual(where(await post(other, `/invitations/${id}/accept`)), '/invitations?m=gone');
  assert.strictEqual((await send(`/invitations/${id}/accept`, {}, omar.cookie)).status, 403);
  assert.strictEqual(await role(team, omar), undefined);

  assert.strictEqual(where(await post(omar, `/invitations/${id}/accept`)), '/team?joined=1');
  assert.strictEqual(await role(team, omar), 'member');
  assert.strictEqual((await one('SELECT owner_id FROM sections WHERE id=$1', task)).owner_id, omar.id, 'the planned task is now theirs');
  assert.match(await html('/notifications', lead.cookie), /قبول الدعوة والانضمام/);
  assert.strictEqual(where(await post(omar, `/invitations/${id}/accept`)), '/invitations?m=gone', 'an answer counts once');
});

test('declining keeps you out, and the same team cannot keep asking', async () => {
  const sara = await person('sara');
  await post(lead, `/team/${team}/invite`, { emails: 'sara@example.com' });
  assert.strictEqual(where(await post(sara, `/invitations/${await inviteId(team, sara)}/decline`)), '/invitations?m=declined');
  assert.strictEqual(await role(team, sara), undefined);
  const before = mails('sara@example.com').length;
  await post(lead, `/team/${team}/invite`, { emails: 'sara@example.com' });
  assert.match(await html('/team', lead.cookie), /رفض هذه الدعوة مؤخرًا/);
  assert.strictEqual(mails('sara@example.com').length, before, 'no new email');
  await pool.query('UPDATE team_invites SET declined_at=1 WHERE user_id=$1', [sara.id]);
  await post(lead, `/team/${team}/invite`, { emails: 'sara@example.com' });
  assert.strictEqual(mails('sara@example.com').length, before + 1, 'after the rest period it is possible again');
  // the leader takes it back
  await post(lead, `/team/${team}/pending/${await inviteId(team, sara)}/cancel`);
  assert.match(await html('/invitations', sara.cookie), /لا توجد دعوات/);
  assert.doesNotMatch(await html('/notifications', sara.cookie), /دعوة للانضمام/);
});

test('waiting invitations hold a place in the team', async () => {
  const names = ['a1', 'a2', 'a3', 'a4', 'a5'];
  const people = []; for (const n of names) people.push(await person(n));
  await post(lead, `/team/${team}/invite`, { emails: names.map((n) => n + '@example.com').join('\n') });
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM team_invites WHERE team_id=$1 AND declined_at IS NULL', team)).n, 4, 'two members + four places = six');
  await pool.query('DELETE FROM team_invites');
});

test('removing a member and leaving: work stays, tasks go back to the team, leadership is passed on', async () => {
  const mona = await person('mona');
  await pool.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')", [team, mona.id]);
  const mk = async (title, owner, mode = 'owner', editor = null) => (await one("INSERT INTO sections(unit,pos,title,project_id,status,owner_id,edit_mode,editor_id) VALUES(1,1,$1,$2,'doing',$3,$4,$5) RETURNING id", title, project, owner, mode, editor)).id;
  const hers = await mk('قسم منى', mona.id), shared = await mk('قسم مشترك', omar.id, 'person', mona.id);
  await pool.query("INSERT INTO comments(section_id,user_id,body,created_at) VALUES($1,$2,'تعليق منى','2026-01-01')", [hers, mona.id]);

  // a member cannot remove anyone, and nobody removes the leader
  assert.strictEqual((await post(omar, `/team/${team}/members/${mona.id}/remove`)).status, 403);
  await post(lead, `/team/${team}/members/${lead.id}/remove`);
  assert.strictEqual(await role(team, lead), 'leader');

  await post(lead, `/team/${team}/members/${mona.id}/remove`);
  assert.strictEqual(await role(team, mona), undefined);
  assert.deepStrictEqual(await one('SELECT owner_id,edit_mode FROM sections WHERE id=$1', hers), { owner_id: null, edit_mode: 'team' });
  assert.deepStrictEqual(await one('SELECT owner_id,edit_mode,editor_id FROM sections WHERE id=$1', shared), { owner_id: omar.id, edit_mode: 'owner', editor_id: null });
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM comments WHERE section_id=$1', hers)).n, 1);
  assert.strictEqual((await get('/sections/' + hers, mona.cookie)).status, 404);
  assert.match(await html('/notifications', mona.cookie), /إزالتك من/);

  // the leader leaves: Omar leads; alone, he cannot leave
  assert.match(await html('/team', lead.cookie), /تنتقل القيادة إلى omar/);
  assert.strictEqual(where(await post(lead, `/team/${team}/leave`)), '/invitations?m=left');
  assert.strictEqual(await role(team, lead), undefined);
  assert.strictEqual(await role(team, omar), 'leader');
  await post(omar, `/team/${team}/leave`);
  assert.strictEqual(await role(team, omar), 'leader', 'a team is never left empty');
  assert.match(await html('/', lead.cookie), /href="\/invitations"/, 'without a team, the page says what to do');
});

test('a sign-up sent back with an error keeps what was typed, except the password', async () => {
  const idea = { title: 'منصة حجز مختبرات', description: 'منصة لحجز مختبرات الحاسوب في الجامعة ومتابعة الأجهزة المتاحة.', weeks: '12', size: '3', specialties: 'backend', consent: '1' };
  const lead1 = (await send('/api/assess', idea)).headers.getSetCookie().find((c) => c.startsWith('lead=')).split(';')[0];
  const r = await send('/register', { name: 'ليان "أ"', email: 'layan@example.com', specialty: 'backend', team: 'فريق النور', new: 'secret-pass-1', confirm: 'different-pass' }, lead1);
  assert.strictEqual(where(r), '/register?e=match', 'nothing personal in the address');
  const page = await html('/register?e=match', lead1);
  assert.match(page, /value="ليان &quot;أ&quot;"/); assert.match(page, /value="layan@example.com"/);
  assert.match(page, /value="backend" selected/); assert.match(page, /value="فريق النور"/);
  assert.doesNotMatch(page, /secret-pass-1|different-pass/);
  const lead2 = (await send('/api/assess', { ...idea, title: 'فكرة أخرى' })).headers.getSetCookie().find((c) => c.startsWith('lead=')).split(';')[0];
  assert.doesNotMatch(await html('/register', lead2), /layan@example.com/, 'another visitor sees an empty form');
});

test('files: zip and drawio are accepted, disguised files are not, and each team has its own space', async () => {
  const sec = (await one("INSERT INTO sections(unit,pos,title,project_id,status,edit_mode) VALUES(1,5,'ملفات',$1,'todo','team') RETURNING id", project)).id;
  const up = async (p, section, name, bytes) => {
    const f = new FormData(); f.set('_csrf', p.csrf); f.set('file', new Blob([bytes]), name);
    return where(await fetch(`${base}/sections/${section}/attachments`, { method: 'POST', redirect: 'manual', headers: { cookie: p.cookie }, body: f }));
  };
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(100)]);
  assert.match(await up(omar, sec, 'code.zip', zip), /att=ok/);
  assert.match(await up(omar, sec, 'erd.drawio', '<mxfile host="app.diagrams.net"><diagram/></mxfile>'), /att=ok/);
  assert.match(await up(omar, sec, 'page.drawio', '<html><script>alert(1)</script></html>'), /att=type/);
  assert.match(await up(omar, sec, 'app.zip', Buffer.from('MZ-not-a-zip')), /att=type/);
  const file = await one("SELECT id FROM attachments WHERE name='erd.drawio'");
  const got = await get('/attachments/' + file.id, omar.cookie);
  assert.match(got.headers.get('content-disposition'), /^attachment/, 'never opened inside the site');

  // this test allows 1 MB per team
  const big = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(700 * 1024)]);
  assert.match(await up(omar, sec, 'one.zip', big), /att=ok/);
  assert.match(await up(omar, sec, 'two.zip', big), /att=team/);
  assert.match(await html(`/sections/${sec}`, omar.cookie), /مساحة الفريق/);
  const t2 = (await one("INSERT INTO teams(name) VALUES('فريق ب') RETURNING id")).id, p2 = (await one("INSERT INTO projects(team_id,name) VALUES($1,'ب') RETURNING id", t2)).id;
  await pool.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'leader')", [t2, lead.id]);
  const sec2 = (await one("INSERT INTO sections(unit,pos,title,project_id,status,edit_mode) VALUES(1,0,'ب',$1,'todo','team') RETURNING id", p2)).id;
  assert.match(await up(lead, sec2, 'one.zip', big), /att=ok/, 'another team is not affected');
});

test('an ignored status change is refused, not reported as saved', async () => {
  const guest = await person('guest');
  await pool.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')", [team, guest.id]);
  const s = (await one("INSERT INTO sections(unit,pos,title,project_id,status,owner_id,edit_mode) VALUES(1,9,'محمي',$1,'doing',$2,'owner') RETURNING id", project, omar.id)).id;
  assert.strictEqual((await post(guest, `/sections/${s}/save-all`, { status: 'done' })).status, 403);
  assert.strictEqual((await post(omar, `/sections/${s}/save-all`, { status: 'nonsense' })).status, 400);
  assert.strictEqual((await one('SELECT status FROM sections WHERE id=$1', s)).status, 'doing');
  assert.ok([200, 302].includes((await post(guest, `/sections/${s}/save-all`, { comment: 'ملاحظة' })).status), 'commenting still works');
});

test('names cannot carry links; passwords are shown with an eye button', async () => {
  const A = require('../src/accounts');
  for (const bad of ['اربح من evil.com', 'www.x', 'https://x.y', 'bit.ly/abc']) assert.strictEqual(A.cleanLabel(bad), '', bad);
  for (const good of ['ASP.NET', 'Node.js', 'د. أحمد', 'فريق 2.0']) assert.strictEqual(A.cleanLabel(good), good);
  assert.match(where(await post(omar, '/profile', { name: 'زوروا evil.com', bio: '', link: '' })), /m=name/);
  const login = await html('/login');
  assert.match(login, /data-password-toggle="login-password"[^>]*aria-label="أظهر كلمة المرور"[^>]*><svg/);
  assert.doesNotMatch(login, />أظهر كلمة المرور</);
});

test('the same new email invited twice at once makes one account and no error', async () => {
  const boss = await person('boss');
  const t = (await one("INSERT INTO teams(name) VALUES('فريق الضغطتين') RETURNING id")).id;
  await pool.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'leader')", [t, boss.id]);
  const answers = await Promise.all([1, 2].map(() => post(boss, `/team/${t}/invite`, { emails: 'twice@example.com', email: 'twice@example.com' })));
  assert.deepStrictEqual(answers.map((r) => r.status), [302, 302]);
  const twice = await one("SELECT id FROM users WHERE email='twice@example.com'");
  assert.strictEqual(await role(t, twice), 'member');
  assert.strictEqual(mails('twice@example.com').length, 1);
});

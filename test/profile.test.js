// Profiles and the owner's admin email: you edit your own profile; teammates can see it; others cannot;
// the account with ADMIN_EMAIL becomes an administrator once its email is verified.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-profile-'));
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: path.join(tmp, 'outbox'), APP_URL: 'https://example.test', ADMIN_EMAIL: 'Owner@Example.com' });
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
async function person(username, teamId, role, { email = username + '@example.com', verified = true } = {}) {
  const bcrypt = require('bcryptjs');
  const u = await one('INSERT INTO users(username,name,pass_hash,email,specialty,email_verified_at) VALUES($1,$1,$2,$3,$4,$5) RETURNING id', [username, await bcrypt.hash('password-123', 4), email, 'backend', verified ? new Date().toISOString() : null]);
  if (teamId) await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  const r = await send('/login', { identifier: email, password: 'password-123' }, '');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const csrf = (await (await get('/password', cookie)).text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { id: u.id, cookie, csrf };
}
let leader, mate, outsider, projectId;

test('setup', async () => {
  const teamId = (await one("INSERT INTO teams(name) VALUES('فريق الملفات') RETURNING id")).id;
  projectId = (await one("INSERT INTO projects(team_id,name) VALUES($1,'مشروع الملفات') RETURNING id", [teamId])).id;
  leader = await person('Maha', teamId, 'leader');
  mate = await person('Tariq', teamId, 'member');
  outsider = await person('Basel', null);
  await pool.query("INSERT INTO sections(unit,pos,title,project_id,owner_id,status) VALUES(1,0,'التحليل',$1,$2,'done'),(1,1,'التصميم',$1,$2,'doing')", [projectId, mate.id]);
});

test('the account menu links to my profile; I can edit name, speciality, bio and link', async () => {
  assert.match(await (await get('/', mate.cookie)).text(), /href="\/profile"/);
  let r = await send('/profile', { _csrf: mate.csrf, name: '  طارق   محمود ', specialty: 'database', bio: 'أحب <b>قواعد</b> البيانات', link: 'https://github.com/tariq' }, mate.cookie);
  assert.strictEqual(r.headers.get('location'), '/profile?m=ok#edit');
  const u = await one('SELECT name,specialty,bio,link FROM users WHERE id=$1', [mate.id]);
  assert.deepStrictEqual(u, { name: 'طارق محمود', specialty: 'database', bio: 'أحب <b>قواعد</b> البيانات', link: 'https://github.com/tariq' });
  const html = await (await get('/profile', mate.cookie)).text();
  assert.match(html, /أحب &lt;b&gt;قواعد&lt;\/b&gt; البيانات/);
  assert.match(html, /مكتملة 1 من 2/);
  r = await send('/profile', { _csrf: mate.csrf, name: 'x', link: '' }, mate.cookie);
  assert.match(r.headers.get('location'), /m=name/);
  r = await send('/profile', { _csrf: mate.csrf, name: 'طارق', link: 'javascript:alert(1)' }, mate.cookie);
  assert.match(r.headers.get('location'), /m=link/);
  assert.strictEqual((await send('/profile', { name: 'hack' }, mate.cookie)).status, 403, 'needs the form token');
});

test('teammates see the profile (linked from the team page); outsiders do not', async () => {
  assert.match(await (await get('/team', leader.cookie)).text(), new RegExp(`href="/users/${mate.id}"`));
  const html = await (await get(`/users/${mate.id}`, leader.cookie)).text();
  assert.match(html, /طارق/);
  assert.match(html, /github\.com\/tariq/);
  assert.match(html, /عضو في الفريق · فريق الملفات/);
  assert.match(html, /href="\/sections\/\d+"/);
  assert.doesNotMatch(html, /profile-form/, 'no edit form on someone else\'s page');
  assert.strictEqual((await get(`/users/${mate.id}`, outsider.cookie)).status, 404);
  assert.strictEqual((await get(`/users/${mate.id}`, mate.cookie)).headers.get('location'), '/profile');
  assert.strictEqual((await get('/users/abc', leader.cookie)).status, 404);
});

test('ADMIN_EMAIL makes a verified account an administrator, even one made after startup', async () => {
  const owner = await person('owner', null, null, { email: 'owner@example.com' });
  assert.match(await (await get('/', owner.cookie)).text(), /href="\/admin"/);
  assert.strictEqual((await one('SELECT role FROM users WHERE id=$1', [owner.id])).role, 'admin');
  // an unverified account with that email (for example an invitation not accepted yet) gets nothing
  await pool.query("UPDATE users SET email='other@example.com' WHERE id=$1", [owner.id]);
  const fake = await person('fake', null, null, { email: 'OWNER@example.com', verified: false });
  assert.strictEqual((await one('SELECT role FROM users WHERE id=$1', [fake.id])).role, 'member');
  assert.strictEqual((await get('/admin', fake.cookie)).status, 403);
});

test('profile photo: upload, shown to teammates only, checked by content, removable; new account menu', async () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
  const up = (who, bytes, name = 'me.jpg', type = 'image/jpeg') => {
    const form = new FormData();
    form.append('_csrf', who.csrf);
    form.append('photo', new Blob([bytes], { type }), name);
    return fetch(base + '/profile/photo', { method: 'POST', redirect: 'manual', headers: { cookie: who.cookie }, body: form });
  };
  assert.strictEqual((await up(mate, Buffer.from('<svg onload=alert(1)>'), 'x.jpg')).headers.get('location'), '/profile?photo=bad#photo', 'not an image by its bytes');
  assert.strictEqual((await up(mate, jpeg)).headers.get('location'), '/profile?photo=ok#photo');
  const team = await (await get('/team', leader.cookie)).text();
  const src = team.match(new RegExp(`src="(/users/${mate.id}/photo\\?v=\\d+)"`))?.[1];
  assert.ok(src, 'the team page shows the photo');
  const img = await get(src, leader.cookie);
  assert.strictEqual(img.status, 200);
  assert.strictEqual(img.headers.get('content-type'), 'image/jpeg');
  assert.strictEqual(Buffer.from(await img.arrayBuffer()).length, jpeg.length);
  assert.strictEqual((await get(src, outsider.cookie)).status, 404);
  assert.strictEqual((await get(src, '')).headers.get('location'), '/login');
  const menu = await (await get('/', mate.cookie)).text();
  assert.match(menu, /class="menu-name" href="\/profile"/);
  assert.doesNotMatch(menu, /href="\/profile#photo"/, 'the photo is changed from the profile page, not the menu');
  assert.match(menu, /class="menu-out"/);
  assert.match(team, /data-zoom/, 'photos open large when clicked');
  const own = await (await get('/profile', mate.cookie)).text();
  assert.match(own, /<summary class="profile-av-btn"[^>]*>[\s\S]*class="profile-cam"/, 'tap your own photo (camera badge) for the photo menu');
  assert.match(own, /data-photo-view="\/users\/\d+\/photo/);
  assert.match(own, /form="photo-delete"/);
  await send('/profile/photo/delete', { _csrf: mate.csrf }, mate.cookie);
  assert.strictEqual((await get(src, leader.cookie)).status, 404);
  assert.doesNotMatch(await (await get('/team', leader.cookie)).text(), new RegExp(`/users/${mate.id}/photo`));
});

test('the password is changed from the profile page and comes back there', async () => {
  const html = await (await get('/profile', mate.cookie)).text();
  assert.match(html, /id="password"/);
  assert.match(html, /name="from" value="profile"/);
  let r = await send('/password', { _csrf: mate.csrf, from: 'profile', old: 'wrong-pass-1', new: 'new-password-9', confirm: 'new-password-9' }, mate.cookie);
  assert.strictEqual(r.headers.get('location'), '/profile?pw=old#password');
  r = await send('/password', { _csrf: mate.csrf, from: 'profile', old: 'password-123', new: 'new-password-9', confirm: 'other-pass-9' }, mate.cookie);
  assert.strictEqual(r.headers.get('location'), '/profile?pw=match#password');
  r = await send('/password', { _csrf: mate.csrf, from: 'profile', old: 'password-123', new: 'new-password-9', confirm: 'new-password-9' }, mate.cookie);
  assert.strictEqual(r.headers.get('location'), '/profile?pw=ok#password');
  assert.match(await (await get('/profile?pw=ok', mate.cookie)).text(), /form-success/);
});

test('names on a section (owner, comment authors) link to their profiles', async () => {
  const sid = (await one('SELECT id FROM sections WHERE project_id=$1 LIMIT 1', [projectId])).id;
  await pool.query('INSERT INTO comments(section_id,user_id,body,created_at) VALUES($1,$2,$3,$4)', [sid, leader.id, 'ملاحظة', new Date().toISOString()]);
  const html = await (await get(`/sections/${sid}`, mate.cookie)).text();
  assert.match(html, new RegExp(`class="who-link" href="/users/${leader.id}"`));
  assert.match(html, new RegExp(`class="who-link" href="/users/${mate.id}"`));
});

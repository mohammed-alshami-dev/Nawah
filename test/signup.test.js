// Sign-up with email verification, team invitations, and the forced first password change.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tendro-signup-'));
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

const mails = (to) => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort() : []).map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8'))).filter((m) => m.to === to);
const lastMail = (to) => mails(to).pop();
const send = (url, body, cookie, extra = {}) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}), ...extra }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const where = (r) => r.headers.get('location') || '';
const sid = (r) => (r.headers.getSetCookie().find((c) => c.startsWith('sid=')) || '').split(';')[0];
const csrfOf = async (cookie, url) => (await (await get(url, cookie)).text()).match(/name="_csrf" value="([^"]+)"/)[1];
const count = async (sql, params) => (await pool.query(sql, params)).rows[0].n;
const login = (identifier, password) => send('/login', { identifier, password });

// a sign-up pass, as the landing-page assessment hands out (an assessed idea with its plan)
const plan = { feasibility: 'feasible', summary: 's', weeks: 10, requirements: [], risks: [], phases: ['A', 'B'],
  tasks: [1, 2, 3, 4].map((n) => ({ title: 'Plan task ' + n, description: '', phase: 1, owner: -1, days: 3, deps: n > 1 ? [{ on: n - 2, type: 'mandatory' }] : [] })) };
async function pass() {
  const token = require('crypto').randomBytes(24).toString('hex');
  await pool.query("INSERT INTO leads(token_hash,ip_hash,input,plan,status,created_at) VALUES(encode(sha256($1::bytea),'hex'),'t',$2,$3,'assessed',$4)",
    [token, JSON.stringify({ title: 'منصة مواعيد', description: 'x'.repeat(40), weeks: 10, tech: '', size: 2, specialties: [], lang: 'ar' }), JSON.stringify(plan), Date.now()]);
  return 'lead=' + token;
}
const form = (o = {}) => ({ name: 'ريم', email: 'Reem@Example.com', specialty: 'backend', team: 'فريق النجوم', project: 'منصة مواعيد', new: 'sup3r-secret', confirm: 'sup3r-secret', ...o });
let leader, leaderCsrf, teamId, invitePassword;

test('the login page no longer lists members', async () => {
  const html = await (await get('/login')).text();
  assert.ok(!/<option/.test(html));
  assert.ok(!html.includes('إبراهيم'));
  assert.match(html, /href="\/register"/);
});

test('no idea, no account: sign-up needs an assessed idea', async () => {
  for (const cookie of ['', 'lead=' + 'a'.repeat(48), 'lead=../../etc']) {
    const page = await fetch(base + '/register', { headers: { cookie } });
    assert.strictEqual(page.status, 403);
    assert.match(await page.text(), /href="\/welcome#idea"/);
    assert.strictEqual((await send('/register', form(), cookie)).status, 403);
  }
  const old = await pass();
  await pool.query("UPDATE leads SET created_at=1 WHERE token_hash=encode(sha256($1::bytea),'hex')", [old.slice(5)]);
  assert.strictEqual((await fetch(base + '/register', { headers: { cookie: old } })).status, 403, 'an old assessment has expired');
  assert.strictEqual(mails('reem@example.com').length, 0);
});

test('sign-up form validation and cross-site posts', async () => {
  for (const [bad, code] of [[{ email: 'nope' }, 'email'], [{ new: 'short', confirm: 'short' }, 'short'], [{ confirm: 'different-one' }, 'match'],
    [{ specialty: 'hacker' }, 'invalid'], [{ team: 'visit http://evil.test' }, 'invalid'], [{ name: '' }, 'invalid']]) {
    assert.match(where(await send('/register', form(bad), await pass())), new RegExp('e=' + code), JSON.stringify(bad));
  }
  assert.strictEqual((await send('/register', form(), await pass(), { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.strictEqual(mails('reem@example.com').length, 0);
});

test('no account exists until the emailed code is entered; guesses are limited; the code is single-use', async () => {
  const before = await count('SELECT COUNT(*)::int n FROM users');
  const lead = await pass();
  const r = await send('/register', form(), lead);
  const token = where(r).match(/t=([a-f0-9]{48})/)[1];
  assert.strictEqual(await count('SELECT COUNT(*)::int n FROM users'), before);
  assert.notStrictEqual((await login('reem@example.com', 'sup3r-secret')).headers.get('location'), '/?welcome=1');
  const code = lastMail('reem@example.com').text.match(/\b\d{6}\b/)[0];
  const stored = (await pool.query('SELECT * FROM pending_signups')).rows[0];
  assert.ok(stored.code_hash !== code && !stored.pass_hash.includes('sup3r'), 'secrets are stored hashed');

  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.match(where(await send('/verify', { t: token, code: wrong })), /e=code/);
  // after five misses even the right code is refused
  assert.match(where(await send('/verify', { t: token, code })), /e=tries/);
  assert.match(where(await send('/verify/resend', { t: token })), /e=wait/);
  await pool.query('UPDATE pending_signups SET last_sent_at=0, expires_at=1');
  assert.match(where(await send('/verify', { t: token, code })), /e=expired/);
  assert.match(where(await send('/verify/resend', { t: token })), /sent=1/);
  const fresh = lastMail('reem@example.com').text.match(/\b\d{6}\b/)[0];

  const ok = await send('/verify', { t: token, code: fresh });
  assert.match(where(ok), /^\/plan\?created=1/);
  // the assessment is used up: the same browser cannot open a second account with it
  assert.strictEqual((await fetch(base + '/register', { headers: { cookie: lead } })).status, 403);
  // the idea's full plan is waiting for review
  assert.match(await (await get('/plan', sid(ok))).text(), /name="spec_1"/, 'the team step comes first');
  leader = sid(ok);
  assert.ok(leader);
  assert.strictEqual(where(await send('/verify', { t: token, code: fresh })), '/register');
  assert.strictEqual(await count('SELECT COUNT(*)::int n FROM users'), before + 1);
  const u = (await pool.query("SELECT * FROM users WHERE email='reem@example.com'")).rows[0];
  assert.ok(u.email_verified_at && u.role === 'member' && u.username !== 'reem');
  teamId = (await pool.query("SELECT team_id FROM team_members WHERE user_id=$1 AND role='leader'", [u.id])).rows[0].team_id;
});

test('a new team sees nothing that belongs to other teams', async () => {
  for (const url of ['/', '/flow', '/team']) {
    const html = await (await get(url, leader)).text();
    for (const secret of ['TENDRO · TENDRO', 'مقدمة عن الموضوع', 'إبراهيم', 'هدى']) assert.ok(!html.includes(secret), `${url} leaks ${secret}`);
  }
  assert.strictEqual((await get('/sections/1', leader)).status, 404);
  assert.strictEqual((await get('/admin', leader)).status, 403);
  const forced = await get('/', leader + '; project=1');
  assert.ok(!(await forced.text()).includes('مقدمة عن الموضوع'));
  leaderCsrf = await csrfOf(leader, '/team');
  // not the leader of team 1
  assert.strictEqual((await send('/team/1/invite', { _csrf: leaderCsrf, emails: 'x@example.com' }, leader)).status, 403);
  assert.strictEqual((await send(`/team/${teamId}/invite`, { _csrf: 'bad', emails: 'x@example.com' }, leader)).status, 403);
});

test('signing up with a registered address looks identical and creates nothing', async () => {
  const before = await count('SELECT COUNT(*)::int n FROM users');
  const r = await send('/register', form({ name: 'منتحل' }), await pass());
  const token = where(r).match(/t=([a-f0-9]{48})/)[1];
  assert.ok(!/\b\d{6}\b/.test(lastMail('reem@example.com').text));
  assert.match(where(await send('/verify', { t: token, code: '123456' })), /e=code/);
  assert.strictEqual(await count('SELECT COUNT(*)::int n FROM users'), before);
});

test('invited teammate gets a temporary password and must replace it before doing anything', async () => {
  await send(`/team/${teamId}/invite`, { _csrf: leaderCsrf, emails: 'sami@example.com\nnot-an-email, noor@example.com' }, leader);
  const mail = lastMail('sami@example.com');
  assert.match(mail.text, /https:\/\/example\.test\/login/);
  invitePassword = mail.text.match(/كلمة المرور المؤقتة: (\S+)/)[1];
  assert.strictEqual(invitePassword.length, 12);
  const page = await (await get('/team', leader)).text();
  assert.match(page, /بانتظار الانضمام/); assert.match(page, /بريد غير صالح/);
  assert.ok(!page.includes(invitePassword), 'the temporary password is never shown to the leader');

  const r = await login('sami@example.com', invitePassword);
  assert.strictEqual(where(r), '/first-login');
  const sami = sid(r);
  for (const url of ['/', '/flow', '/team', '/password', '/notifications', '/notifications/count', '/sections/1']) {
    const res = await get(url, sami);
    assert.strictEqual(res.status, 302, url); assert.strictEqual(where(res), '/first-login', url);
  }
  const csrf = await csrfOf(sami, '/first-login');
  assert.strictEqual((await send('/password', { _csrf: csrf, old: invitePassword, new: 'another-pass1', confirm: 'another-pass1' }, sami)).status, 403);
  const finish = (pw) => send('/first-login', { _csrf: csrf, name: 'سامي', specialty: 'design', new: pw, confirm: pw }, sami);
  assert.match(where(await finish(invitePassword)), /e=same/);
  assert.match(where(await finish('short')), /e=short/);
  assert.strictEqual(where(await finish('my-own-password')), '/?welcome=1');
  assert.strictEqual((await get('/', sami)).status, 200);
  assert.strictEqual(where(await login('sami@example.com', invitePassword)), '/login?e=invalid');
  assert.strictEqual(where(await login('SAMI@example.com', 'my-own-password')), '/?welcome=1');
  // a regular member cannot invite
  const samiCsrf = await csrfOf(sami, '/team');
  assert.strictEqual((await send(`/team/${teamId}/invite`, { _csrf: samiCsrf, emails: 'z@example.com' }, sami)).status, 403);
  assert.ok(!(await (await get('/team', sami)).text()).includes('noor@example.com'));
});

test('expired temporary password, resend and cancel', async () => {
  const first = lastMail('noor@example.com').text.match(/كلمة المرور المؤقتة: (\S+)/)[1];
  const noor = (await pool.query("SELECT id FROM users WHERE email='noor@example.com'")).rows[0].id;
  await pool.query('UPDATE users SET temp_expires_at=1 WHERE id=$1', [noor]);
  assert.strictEqual(where(await login('noor@example.com', first)), '/login?e=expired');
  await send(`/team/${teamId}/invites/${noor}/resend`, { _csrf: leaderCsrf }, leader);
  const second = lastMail('noor@example.com').text.match(/كلمة المرور المؤقتة: (\S+)/)[1];
  assert.notStrictEqual(second, first);
  assert.strictEqual(where(await login('noor@example.com', first)), '/login?e=invalid');
  assert.strictEqual(where(await login('noor@example.com', second)), '/first-login');
  // a member who already joined cannot be reset or removed through the invitation actions
  const sami = (await pool.query("SELECT id,pass_hash FROM users WHERE email='sami@example.com'")).rows[0];
  await send(`/team/${teamId}/invites/${sami.id}/resend`, { _csrf: leaderCsrf }, leader);
  await send(`/team/${teamId}/invites/${sami.id}/cancel`, { _csrf: leaderCsrf }, leader);
  assert.strictEqual((await pool.query('SELECT pass_hash FROM users WHERE id=$1', [sami.id])).rows[0].pass_hash, sami.pass_hash);
  await send(`/team/${teamId}/invites/${noor}/cancel`, { _csrf: leaderCsrf }, leader);
  assert.strictEqual(await count('SELECT COUNT(*)::int n FROM users WHERE id=$1', [noor]), 0);
  assert.strictEqual(where(await login('noor@example.com', second)), '/login?e=invalid');
});

test('inviting someone who never joined sends a fresh password, from the same team or another one', async () => {
  const pwOf = (mail) => mail.text.match(/كلمة المرور المؤقتة: (\S+)/)[1];
  await send(`/team/${teamId}/invite`, { _csrf: leaderCsrf, emails: 'lina@example.com' }, leader);
  const first = pwOf(lastMail('lina@example.com'));
  // the leader invites again (the first email was missed): not "already on the team", a new password instead
  await send(`/team/${teamId}/invite`, { _csrf: leaderCsrf, emails: 'lina@example.com' }, leader);
  assert.match(await (await get('/team', leader)).text(), /أُرسلت الدعوة/);
  const second = pwOf(lastMail('lina@example.com'));
  assert.notStrictEqual(second, first);
  assert.strictEqual(where(await login('lina@example.com', first)), '/login?e=invalid');

  // another team invites her too: she gets a usable password, and that team can resend or cancel its invitation
  const sami = sid(await login('sami@example.com', 'my-own-password'));
  const other = (await pool.query("INSERT INTO teams(name) VALUES('فريق آخر') RETURNING id")).rows[0].id;
  await pool.query("INSERT INTO team_members(team_id,user_id,role) SELECT $1,id,'leader' FROM users WHERE email='sami@example.com'", [other]);
  await pool.query("INSERT INTO projects(team_id,name) VALUES($1,'مشروع آخر')", [other]);
  const samiCsrf = await csrfOf(sami, '/team');
  await send(`/team/${other}/invite`, { _csrf: samiCsrf, emails: 'lina@example.com' }, sami);
  const mail = lastMail('lina@example.com');
  assert.match(mail.text, /فريق آخر/);
  const third = pwOf(mail);
  const lina = (await pool.query("SELECT id FROM users WHERE email='lina@example.com'")).rows[0].id;
  assert.strictEqual(await count('SELECT COUNT(*)::int n FROM team_members WHERE user_id=$1', [lina]), 2);
  await send(`/team/${other}/invites/${lina}/cancel`, { _csrf: samiCsrf }, sami);
  assert.strictEqual(await count('SELECT COUNT(*)::int n FROM team_members WHERE user_id=$1', [lina]), 1, 'the first team keeps her');

  // she tries to sign up herself: same screen as always, but the email is her invitation with a new password
  const r = await send('/register', form({ name: 'لينا', email: 'lina@example.com' }), await pass());
  assert.match(where(r), /^\/verify\?t=/);
  const again = lastMail('lina@example.com');
  assert.match(again.text, /كلمة المرور المؤقتة/);
  assert.notStrictEqual(pwOf(again), third);
  assert.strictEqual(where(await login('lina@example.com', pwOf(again))), '/first-login');
  // a joined member who signs up again still only gets "you already have an account"
  await send('/register', form({ email: 'sami@example.com' }), await pass());
  assert.doesNotMatch(lastMail('sami@example.com').text, /كلمة المرور المؤقتة/);
});

test('team size is capped, and saving members from the admin panel keeps the leader', async () => {
  const many = Array.from({ length: 6 }, (_, i) => `m${i}@example.com`).join('\n');
  await send(`/team/${teamId}/invite`, { _csrf: leaderCsrf, emails: many }, leader);
  assert.strictEqual(await count('SELECT COUNT(*)::int n FROM team_members WHERE team_id=$1', [teamId]), 6);
  const pw = Object.fromEntries(fs.readFileSync(path.join(tmp, 'initial-passwords.txt'), 'utf8').trim().split('\n').map((l) => l.split('\t')));
  const admin = sid(await login('mohammed', pw['محمد']));
  const csrf = await csrfOf(admin, '/admin');
  const ids = (await pool.query('SELECT user_id FROM team_members WHERE team_id=$1', [teamId])).rows.map((x) => String(x.user_id));
  await send(`/admin/teams/${teamId}/members`, [['_csrf', csrf], ...ids.map((i) => ['member_ids', i])], admin);
  assert.strictEqual(await count("SELECT COUNT(*)::int n FROM team_members WHERE team_id=$1 AND role='leader'", [teamId]), 1);
});

test('existing accounts without an email still sign in by display name or username', async () => {
  const pw = Object.fromEntries(fs.readFileSync(path.join(tmp, 'initial-passwords.txt'), 'utf8').trim().split('\n').map((l) => l.split('\t')));
  assert.strictEqual(where(await login('هدى', pw['هدى'])), '/?welcome=1');
  assert.strictEqual(where(await login('huda', pw['هدى'])), '/?welcome=1');
  // a newcomer who picks the same display name cannot be reached by name
  assert.strictEqual(where(await login('ريم', 'sup3r-secret')), '/login?e=invalid');
});

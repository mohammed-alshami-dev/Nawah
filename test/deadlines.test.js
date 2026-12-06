// Due dates: only the leader sets them; each person gets one reminder email a day, once per task and kind;
// the supervisor and complete tasks are never reminded; the daily run happens once, from 07:00 local time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-deadlines-'));
const outbox = path.join(tmp, 'outbox');
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: outbox, APP_URL: 'https://example.test' });
let pgs, app, ready, pool, server, base, D;
test.before(async () => {
  pgs = await start();
  process.env.DATABASE_URL = pgs.url;
  ({ app, ready, pool } = require('../server.js'));
  D = require('../src/deadlines');
  await ready;
  server = app.listen(0);
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => { server.close(); await pool.end(); await pgs.stop(); });

const send = (url, body, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: { cookie } });
const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
const clearOutbox = () => { if (fs.existsSync(outbox)) for (const f of fs.readdirSync(outbox)) fs.unlinkSync(path.join(outbox, f)); };
const mails = () => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort() : []).map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8')));
async function person(name, role) {
  const bcrypt = require('bcryptjs');
  const u = await one('INSERT INTO users(username,name,pass_hash,email,specialty) VALUES($1,$1,$2,$3,$4) RETURNING id', [name, await bcrypt.hash('password-123', 4), name + '@example.com', 'backend']);
  await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  const r = await send('/login', { identifier: name + '@example.com', password: 'password-123' }, '');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const csrf = (await (await get('/password', cookie)).text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { id: u.id, cookie, csrf };
}
const section = async (title, owner, extra = {}) => (await one(`INSERT INTO sections(unit,pos,title,project_id,owner_id,status,due_date,edit_mode)
  VALUES(1,0,$1,$2,$3,$4,$5,$6) RETURNING id`, [title, projectId, owner || null, extra.status || 'todo', extra.due || null, owner ? 'owner' : 'team'])).id;
let teamId, projectId, leader, member, sup;

test('setup', async () => {
  teamId = (await one("INSERT INTO teams(name) VALUES('Team D') RETURNING id")).id;
  projectId = (await one('INSERT INTO projects(team_id,name) VALUES($1,$2) RETURNING id', [teamId, 'Proj D'])).id;
  leader = await person('Leila', 'leader');
  member = await person('Omar', 'member');
  sup = await person('DrNour', 'supervisor');
});

test('the leader sets due dates from the deadlines page; others cannot; bad dates are refused', async () => {
  const today = D.localDay();
  const a = await section('Write intro', member.id);
  let r = await send('/deadlines', { _csrf: member.csrf, ['due_' + a]: today }, member.cookie);
  assert.strictEqual(r.status, 403);
  r = await send('/deadlines', { _csrf: sup.csrf, ['due_' + a]: today }, sup.cookie);
  assert.strictEqual(r.status, 403);
  r = await send('/deadlines', { _csrf: leader.csrf, ['due_' + a]: '2026-02-30' }, leader.cookie);
  assert.match(r.headers.get('location'), /bad=1/);
  assert.strictEqual((await one('SELECT due_date FROM sections WHERE id=$1', [a])).due_date, null);
  const due = D.addDays(today, 10);
  r = await send('/deadlines', { _csrf: leader.csrf, ['due_' + a]: due }, leader.cookie);
  assert.match(r.headers.get('location'), /saved=1/);
  assert.strictEqual((await one('SELECT due_date FROM sections WHERE id=$1', [a])).due_date, due);
  assert.ok(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='due_set' AND section_id=$2", [member.id, a]));
  // everyone sees the list; only the leader gets the form
  const page = await (await get('/deadlines', member.cookie)).text();
  assert.match(page, /Write intro/);
  assert.match(page, /due-chip/);
  assert.doesNotMatch(page, /name="due_/);
  assert.match(await (await get('/deadlines', leader.cookie)).text(), new RegExp(`name="due_${a}" value="${due}"`));
  // clearing the date
  await send('/deadlines', { _csrf: leader.csrf, ['due_' + a]: '' }, leader.cookie);
  assert.strictEqual((await one('SELECT due_date FROM sections WHERE id=$1', [a])).due_date, null);
  await pool.query('DELETE FROM sections WHERE id=$1', [a]);
});

test('one email per person listing what is due soon, today or late; never the supervisor or complete tasks', async () => {
  const today = '2030-01-15';
  clearOutbox();
  const soon = await section('Soon task', member.id, { due: '2030-01-17' });
  await section('Today task', member.id, { due: today });
  await section('Late shared task', null, { due: '2030-01-14' });
  await section('Done task', member.id, { due: today, status: 'done' });
  await section('Far task', member.id, { due: '2030-01-25' });
  assert.strictEqual(await D.runReminders(today), 2);
  const byTo = Object.fromEntries(mails().map((m) => [m.to, m]));
  assert.deepStrictEqual(Object.keys(byTo).sort(), ['Leila@example.com', 'Omar@example.com']);
  const omar = byTo['Omar@example.com'].text;
  for (const title of ['Soon task', 'Today task', 'Late shared task']) assert.match(omar, new RegExp(title));
  assert.doesNotMatch(omar, /Done task|Far task/);
  assert.match(byTo['Omar@example.com'].subject, /متأخرة/);
  assert.match(byTo['Leila@example.com'].text, /Late shared task/);
  assert.doesNotMatch(byTo['Leila@example.com'].text, /Soon task/);
  assert.strictEqual(Number((await one("SELECT COUNT(*) n FROM notifications WHERE user_id=$1 AND type='due'", [sup.id])).n), 0);
  assert.strictEqual(Number((await one("SELECT COUNT(*) n FROM notifications WHERE user_id=$1 AND type='due'", [member.id])).n), 3);
  // running again the same day (or a restart) sends nothing new
  clearOutbox();
  assert.strictEqual(await D.runReminders(today), 0);
  // the next day: only yesterday's task is new (now late); "soon" and the old late task are not repeated
  assert.strictEqual(await D.runReminders('2030-01-16'), 1);
  assert.match(mails()[0].text, /Today task/);
  assert.doesNotMatch(mails()[0].text, /Soon task|Late shared task/);
  clearOutbox();
  // on its due day the soon task gets its "today" reminder
  assert.strictEqual(await D.runReminders('2030-01-17'), 1);
  assert.match(mails()[0].text, /Soon task/);
  // moving the date starts over
  clearOutbox();
  await pool.query("UPDATE sections SET due_date='2030-01-19' WHERE id=$1", [soon]);
  assert.strictEqual(await D.runReminders('2030-01-17'), 1);
});

test('the daily run happens once a day, not before 07:00 local time', async () => {
  await pool.query("DELETE FROM settings WHERE key='reminders_day'");
  assert.strictEqual(await D.maybeRunReminders(new Date('2031-03-10T03:00:00Z')), false); // 05:00 in Gaza
  assert.strictEqual(await D.maybeRunReminders(new Date('2031-03-10T06:00:00Z')), true);  // 08:00
  assert.strictEqual(await D.maybeRunReminders(new Date('2031-03-10T12:00:00Z')), false); // already ran today
  assert.strictEqual(await D.maybeRunReminders(new Date('2031-03-11T06:00:00Z')), true);  // next day
});

test('the due date shows on the dashboard and the section page', async () => {
  const id = await section('Dated task', member.id, { due: D.addDays(D.localDay(), -1) });
  assert.match(await (await get('/', member.cookie)).text(), /due-chip overdue/);
  assert.match(await (await get(`/sections/${id}`, leader.cookie)).text(), /due-chip overdue/);
  assert.match(await (await get(`/sections/${id}`, leader.cookie)).text(), /href="\/deadlines#edit"/);
});

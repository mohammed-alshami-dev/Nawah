// @mentions: the longest team name wins, the text is escaped, mentioned people (the supervisor too) get a 'mention'
// notification and an email instead of the plain 'comment added' one, and outsiders' names are never matched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-mentions-'));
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
const all = async (sql, p) => (await pool.query(sql, p)).rows;
async function person(username, name, teamId, role) {
  const bcrypt = require('bcryptjs');
  const u = await one('INSERT INTO users(username,name,pass_hash,email,specialty) VALUES($1,$2,$3,$4,$5) RETURNING id', [username, name, await bcrypt.hash('password-123', 4), username + '@example.com', 'backend']);
  if (teamId) await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  const r = await send('/login', { identifier: username + '@example.com', password: 'password-123' }, '');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const csrf = (await (await get('/password', cookie)).text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { id: u.id, cookie, csrf };
}
const comment = (who, id, text) => send(`/sections/${id}/save-all`, { _csrf: who.csrf, comment: text }, who.cookie, { 'x-requested-with': 'fetch' });
const notes = (userId) => all('SELECT type FROM notifications WHERE user_id=$1 ORDER BY id', [userId]);
const waitForMail = async (count) => { for (let i = 0; i < 40; i++) { if (fs.existsSync(outbox) && fs.readdirSync(outbox).length >= count) return; await new Promise((r) => setTimeout(r, 50)); } };
let sara, saraAhmad, owner, sup, outsider, sectionId;

test('setup', async () => {
  const teamId = (await one("INSERT INTO teams(name) VALUES('فريق الإشارات') RETURNING id")).id;
  const projectId = (await one("INSERT INTO projects(team_id,name) VALUES($1,'مشروع الإشارات') RETURNING id", [teamId])).id;
  owner = await person('owner1', 'Omar', teamId, 'leader');
  sara = await person('sara1', 'سارة', teamId, 'member');
  saraAhmad = await person('sara2', 'سارة أحمد', teamId, 'member');
  sup = await person('sup1', 'د. خالد', teamId, 'supervisor');
  outsider = await person('out1', 'Zaid', null);
  sectionId = (await one("INSERT INTO sections(unit,pos,title,project_id,owner_id,content) VALUES(1,0,'المقدمة',$1,$2,'') RETURNING id", [projectId, owner.id])).id;
  if (fs.existsSync(outbox)) fs.rmSync(outbox, { recursive: true });
});

test('the section page offers the team for @ (not yourself) and a reply button', async () => {
  await comment(owner, sectionId, 'أول تعليق');
  const html = await (await get(`/sections/${sectionId}`, sara.cookie)).text();
  const names = JSON.parse(html.match(/data-people="([^"]*)"/)[1].replace(/&quot;/g, '"'));
  assert.deepStrictEqual(names.sort(), ['Omar', 'سارة أحمد', 'د. خالد'].sort());
  assert.match(html, /data-reply="Omar"/);
  assert.match(html, /mentions\.js/);
});

test('mentions notify and email the right people; the longest name wins', async () => {
  const r = await comment(owner, sectionId, 'شكرًا @سارة أحمد، ويا @د. خالد راجع القسم. @Zaid ليس من الفريق <b>x</b>');
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).commented, true);
  assert.deepStrictEqual((await notes(saraAhmad.id)).map((n) => n.type), ['mention']);
  assert.deepStrictEqual((await notes(sup.id)).map((n) => n.type), ['mention'], 'the supervisor can be mentioned');
  assert.deepStrictEqual(await notes(sara.id), [], '"@سارة أحمد" is not a mention of "سارة"');
  assert.deepStrictEqual(await notes(outsider.id), []);
  await waitForMail(2);
  const mails = fs.readdirSync(outbox).map((f) => fs.readFileSync(path.join(outbox, f), 'utf8')).join('\n');
  assert.match(mails, /sara2@example\.com/);
  assert.match(mails, /sup1@example\.com/);
  assert.match(mails, /أشار إليك/);
  assert.doesNotMatch(mails, /sara1@example\.com|out1@example\.com/);
});

test('mentions are highlighted and escaped; the reader sees their own mention stand out', async () => {
  const html = await (await get(`/sections/${sectionId}`, saraAhmad.cookie)).text();
  assert.match(html, /<span class="mention me">@سارة أحمد<\/span>/);
  assert.match(html, /<span class="mention">@د\. خالد<\/span>/);
  assert.match(html, /@Zaid ليس من الفريق &lt;b&gt;x&lt;\/b&gt;/);
});

test('a mention replaces the plain comment notice; mentioning yourself does nothing', async () => {
  await comment(sara, sectionId, '@Omar تم التعديل');
  const ownerNotes = (await notes(owner.id)).map((n) => n.type);
  assert.deepStrictEqual(ownerNotes, ['mention'], 'the owner gets one notice, the mention');
  await comment(sara, sectionId, 'تذكير لنفسي @سارة');
  assert.ok(!(await notes(sara.id)).some((n) => n.type === 'mention'));
  const n = await one("SELECT id FROM notifications WHERE user_id=$1 AND type='mention'", [owner.id]);
  assert.strictEqual((await get(`/notifications/${n.id}/open`, owner.cookie)).headers.get('location'), `/sections/${sectionId}#comments-card`);
});

test('the supervisor review note can mention someone', async () => {
  await send(`/sections/${sectionId}/review`, { _csrf: sup.csrf, decision: 'changes', note: '@سارة أحمد أضيفي المراجع' }, sup.cookie);
  assert.deepStrictEqual((await notes(saraAhmad.id)).map((n) => n.type).filter((t) => t === 'mention').length, 2);
});

// Export: the Word file and the print page hold the cover, the phases and the written sections in order,
// respect the options, escape what people wrote, and only the team (supervisor included) can export.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { unzipSync, strFromU8 } = require('fflate');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-export-'));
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
const documentXml = async (res) => strFromU8(unzipSync(new Uint8Array(await res.arrayBuffer()))['word/document.xml']);
let leader, member, sup, outsider;

test('setup', async () => {
  const teamId = (await one("INSERT INTO teams(name) VALUES('فريق التصدير') RETURNING id")).id;
  const projectId = (await one("INSERT INTO projects(team_id,name,unit_names) VALUES($1,'منصة: العيادة/الجامعية',$2) RETURNING id", [teamId, JSON.stringify(['التحليل', 'التصميم'])])).id;
  leader = await person('Huda', teamId, 'leader');
  member = await person('Karim', teamId, 'member');
  sup = await person('DrAmal', teamId, 'supervisor');
  outsider = await person('Stranger', null);
  const sec = (unit, pos, title, owner, content) => pool.query('INSERT INTO sections(unit,pos,title,project_id,owner_id,content) VALUES($1,$2,$3,$4,$5,$6)', [unit, pos, title, projectId, owner, content]);
  await sec(2, 0, 'Design part', member.id, 'Second phase text');
  await sec(1, 1, 'Analysis two', leader.id, 'Line one\nLine <b>two</b>');
  await sec(1, 0, 'Analysis one', member.id, 'First section body');
  await sec(1, 2, 'Blank section', member.id, '');
});

test('the Word file has the cover, the phases in order and only written sections by default', async () => {
  const res = await get('/export/docx', member.cookie);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /wordprocessingml/);
  assert.match(res.headers.get('content-disposition'), /filename\*=UTF-8''/);
  assert.doesNotMatch(decodeURIComponent(res.headers.get('content-disposition').split("''")[1]), /[/:]/);
  const xml = await documentXml(res);
  for (const t of ['منصة: العيادة/الجامعية', 'فريق التصدير', 'Huda', 'Karim', 'DrAmal', 'التحليل', 'التصميم', 'First section body', 'Second phase text', 'كتبه']) assert.ok(xml.includes(t), t);
  assert.ok(xml.indexOf('Analysis one') < xml.indexOf('Analysis two'));
  assert.ok(xml.indexOf('Analysis two') < xml.indexOf('Design part'));
  assert.ok(!xml.includes('Blank section'));
  assert.ok(xml.includes('w:bidi'), 'right-to-left paragraphs');
  assert.ok(xml.includes('Line &lt;b&gt;two&lt;/b&gt;'), 'text is escaped, not markup');
});

test('options: hide authors, include empty sections', async () => {
  const xml = await documentXml(await get('/export/docx?owners=0&empty=1', member.cookie));
  assert.ok(!xml.includes('كتبه'));
  assert.ok(xml.includes('Blank section'));
  assert.ok(xml.includes('(لم يُكتب بعد)'));
});

test('the print page: cover, contents, escaped text, no inline script', async () => {
  const html = await (await get('/export/print', sup.cookie)).text();
  assert.match(html, /class="cover"/);
  assert.match(html, /المحتويات/);
  assert.match(html, /Line &lt;b&gt;two&lt;\/b&gt;/);
  assert.match(html, /<script src="\/static\/print.js/);
  assert.doesNotMatch(html, /<script>/);
  assert.ok(html.indexOf('Analysis one') < html.indexOf('Design part'));
});

test('the export page links both formats; outsiders and visitors get nothing', async () => {
  const page = await (await get('/export', leader.cookie)).text();
  assert.match(page, /action="\/export\/docx"/);
  assert.match(page, /formaction="\/export\/print"/);
  assert.match(await (await get('/', member.cookie)).text(), /href="\/export"/);
  assert.strictEqual((await get('/export/docx', outsider.cookie)).headers.get('location'), '/');
  assert.strictEqual((await get('/export/print', outsider.cookie)).headers.get('location'), '/');
  assert.strictEqual((await get('/export/docx', '')).headers.get('location'), '/login');
});

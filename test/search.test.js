// Search: finds sections, comments and files of the current project only, ignores hamza forms and diacritics,
// needs every word, highlights matches safely, and is only for signed-in team members.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-search-'));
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
const results = async (q, who) => (await (await get('/search?q=' + encodeURIComponent(q), who.cookie)).text());
let member, sup, other, s1, s2;

test('setup', async () => {
  const teamId = (await one("INSERT INTO teams(name) VALUES('فريق البحث') RETURNING id")).id;
  const projectId = (await one("INSERT INTO projects(team_id,name) VALUES($1,'مشروع البحث') RETURNING id", [teamId])).id;
  const otherTeam = (await one("INSERT INTO teams(name) VALUES('فريق آخر') RETURNING id")).id;
  const otherProject = (await one("INSERT INTO projects(team_id,name) VALUES($1,'مشروع آخر') RETURNING id", [otherTeam])).id;
  member = await person('Hala', teamId, 'member');
  sup = await person('DrRami', teamId, 'supervisor');
  other = await person('Fadi', otherTeam, 'leader');
  const sec = async (pid, title, content, hint = '') => (await one('INSERT INTO sections(unit,pos,title,project_id,owner_id,content,hint) VALUES(1,0,$1,$2,$3,$4,$5) RETURNING id', [title, pid, member.id, content, hint])).id;
  s1 = await sec(projectId, 'أهداف المشروع ونطاقه', 'يسعى المشروعُ إلى تَحقيقِ الأهدافِ التالية في إدارة المستشفى.\nيشمل <script>x</script> الحجز الإلكتروني.');
  s2 = await sec(projectId, 'تصميم قاعدة البيانات', 'جداول المرضى والمواعيد', 'ارسم مخطط ERD');
  await sec(otherProject, 'أهداف سرية', 'لا يجب أن تظهر');
  await pool.query("INSERT INTO comments(section_id,user_id,body,created_at) VALUES($1,$2,'يرجى مراجعة جدول المواعيد قبل الخميس',now()::text)", [s2, sup.id]);
  await pool.query("INSERT INTO attachments(section_id,user_id,kind,name,url,created_at) VALUES($1,$2,'link','مخطط قاعدة البيانات','https://example.com/erd',now()::text)", [s2, member.id]);
});

test('Arabic matching ignores hamza, ta marbuta and diacritics; only this project', async () => {
  const html = await results('اهداف', member);
  assert.match(html, new RegExp(`href="/sections/${s1}"`));
  assert.match(html, /<mark>أهداف<\/mark> المشروع/);
  assert.doesNotMatch(html, /أهداف سرية/);
  assert.match(await results('المستشفي', member), /<mark>المستشفى<\/mark>/, 'ى and ي are the same');
  assert.match(await results('ادارة', member), /<mark>إدارة<\/mark>/);
  assert.match(await results('تحقيق الاهداف', member), /<mark>تَحقيقِ<\/mark> <mark>الأهدافِ<\/mark>/, 'diacritics stay in the shown text');
});

test('every word must match; comments, files and guidance are searched too', async () => {
  assert.match(await results('اهداف ERD', member), /لا توجد نتائج/);
  const html = await results('المواعيد', member);
  assert.match(html, /التعليقات <span class="mut">\(1\)<\/span>/);
  assert.match(html, new RegExp(`href="/sections/${s2}#c\\d+"`));
  assert.match(html, /يرجى مراجعة جدول <mark>المواعيد<\/mark>/);
  const files = await results('مخطط', sup);
  assert.match(files, /الملفات والروابط <span class="mut">\(1\)<\/span>/);
  assert.match(files, /<mark>مخطط<\/mark> قاعدة البيانات/);
  assert.match(files, /<mark>مخطط<\/mark> ERD/, 'the guidance of a section counts');
});

test('text is escaped; short queries and wildcards are safe', async () => {
  const html = await results('الحجز', member);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>x<\/script>/);
  assert.match(await results('ا', member), /اكتب حرفين على الأقل/);
  assert.match(await results('%%', member), /لا توجد نتائج/, '% is a normal character, not a wildcard');
  assert.match(await results('<b>', member), /value="&lt;b&gt;"/);
});

test('search is linked from the header; others see only their project; visitors must sign in', async () => {
  assert.match(await (await get('/', member.cookie)).text(), /class="tool search-tool[^"]*" href="\/search"/);
  const html = await results('اهداف', other);
  assert.match(html, /أهداف سرية|<mark>أهداف<\/mark> سرية/);
  assert.doesNotMatch(html, /ونطاقه/);
  assert.strictEqual((await get('/search?q=x', '')).headers.get('location'), '/login');
});

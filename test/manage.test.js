// The leader manages sections after the plan; the supervisor follows all their teams and grades each phase.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const bcrypt = require('bcryptjs');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-manage-'));
Object.assign(process.env, { PASSWORDS_DIR: tmp, PG_POOL_MAX: '1', MAIL_DEV_OUTBOX: path.join(tmp, 'outbox'), APP_URL: 'https://example.test', AI_DEV_FAKE: '1', COOKIE_SECURE: '0' });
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

const send = (url, body, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body).toString() });
const get = (url, cookie) => fetch(base + url, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const html = async (url, who) => (await get(url, who.cookie)).text();
const where = (r) => r.headers.get('location') || '';
const one = async (sql, ...p) => (await pool.query(sql, p)).rows[0];
const post = (who, url, body = {}) => send(url, { _csrf: who.csrf, ...body }, who.cookie);
const signIn = (name) => send('/login', { identifier: name + '@example.com', password: 'pass-word-11' });
async function person(name) {
  const id = (await one("INSERT INTO users(username,name,pass_hash,email,email_verified_at) VALUES($1,$1,$2,$3,'2026-01-01') RETURNING id", name, await bcrypt.hash('pass-word-11', 4), name + '@example.com')).id;
  const cookie = (await signIn(name)).headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  return { id, cookie, csrf: (await one('SELECT csrf FROM sessions WHERE id=$1', cookie.slice(4))).csrf };
}
async function team(name, members) {
  const t = (await one('INSERT INTO teams(name) VALUES($1) RETURNING id', name)).id;
  for (const [who, role] of members) await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [t, who.id, role]);
  return { id: t, project: (await one('INSERT INTO projects(team_id,name) VALUES($1,$2) RETURNING id', t, 'مشروع ' + name)).id };
}
const section = async (project, title, { unit = 1, pos = 0, owner = null, status = 'todo', due = null } = {}) =>
  (await one("INSERT INTO sections(unit,pos,title,project_id,owner_id,status,edit_mode,due_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", unit, pos, title, project, owner, status, owner ? 'owner' : 'team', due)).id;
const order = async (project, unit) => (await pool.query('SELECT title FROM sections WHERE project_id=$1 AND unit=$2 AND archived=0 ORDER BY pos,id', [project, unit])).rows.map((r) => r.title);
const notes = async (who, type) => (await pool.query('SELECT * FROM notifications WHERE user_id=$1 AND type=$2 ORDER BY id', [who.id, type])).rows;

let lead, mate, doc, A, B, outsider;
test('the leader adds, renames, moves and orders sections; nobody else can', async () => {
  lead = await person('lead'); mate = await person('mate'); doc = await person('doc'); outsider = await person('outsider');
  A = await team('ألف', [[lead, 'leader'], [mate, 'member'], [doc, 'supervisor']]);
  B = await team('باء', [[outsider, 'leader'], [doc, 'supervisor']]);

  // an empty project can be filled by hand, without the assistant
  assert.match(await html('/', lead), /href="\/manage#add"/);
  for (const title of ['أول', 'ثانٍ', 'ثالث']) assert.match(where(await post(lead, `/manage/${A.project}/sections`, { title, unit: '1', owner: title === 'ثانٍ' ? mate.id : '' })), /m=added/);
  assert.deepStrictEqual(await order(A.project, 1), ['أول', 'ثانٍ', 'ثالث']);
  assert.strictEqual((await notes(mate, 'assigned')).length, 1);
  const id = async (title) => (await one('SELECT id FROM sections WHERE title=$1', title)).id;
  const second = await id('ثانٍ'), third = await id('ثالث');

  await post(lead, `/manage/sections/${third}/up`);
  assert.deepStrictEqual(await order(A.project, 1), ['أول', 'ثالث', 'ثانٍ']);
  await post(lead, `/manage/sections/${second}/down`); // already last
  assert.deepStrictEqual(await order(A.project, 1), ['أول', 'ثالث', 'ثانٍ']);
  await post(lead, `/manage/sections/${third}/update`, { title: 'ثالث معدّل', unit: '2', hint: 'وصف' });
  assert.deepStrictEqual([await order(A.project, 1), await order(A.project, 2)], [['أول', 'ثانٍ'], ['ثالث معدّل']]);
  assert.match(where(await post(lead, `/manage/sections/${third}/update`, { title: '  ', unit: '2' })), /m=title/);
  assert.match(where(await post(lead, `/manage/${A.project}/sections`, { title: 'س', unit: '9' })), /m=title/);
  // an owner from another team is not accepted
  await post(lead, `/manage/${A.project}/sections`, { title: 'غريب', unit: '3', owner: outsider.id });
  assert.strictEqual((await one("SELECT owner_id FROM sections WHERE title='غريب'")).owner_id, null);

  await post(lead, `/manage/${A.project}/phases`, { phase_1: 'البداية <b>', phase_2: '', phase_3: 'الأخيرة', phase_4: '' });
  const home = await html('/', lead);
  assert.match(home, /البداية &lt;b&gt;/); assert.match(home, /تحليل المتطلبات/, 'an empty name falls back to the usual one');

  for (const who of [mate, doc, outsider]) {
    assert.strictEqual((await post(who, `/manage/sections/${second}/delete`)).status, 403);
    assert.strictEqual((await post(who, `/manage/sections/${second}/update`, { title: 'x', unit: '1' })).status, 403);
    assert.strictEqual((await post(who, `/manage/${A.project}/sections`, { title: 'x', unit: '1' })).status, 403);
    assert.strictEqual((await post(who, `/manage/${A.project}/phases`, {})).status, 403);
  }
  assert.strictEqual((await get('/manage', mate.cookie)).status, 403);
  assert.doesNotMatch(await html('/', mate), /href="\/manage"/);
  assert.strictEqual((await send(`/manage/sections/${second}/delete`, {}, lead.cookie)).status, 403, 'needs the form token');
});

test('deleting hides a section and can be undone; a deleted prerequisite holds nobody up; "for good" removes everything', async () => {
  const first = (await one("SELECT id FROM sections WHERE title='أول'")).id, second = (await one("SELECT id FROM sections WHERE title='ثانٍ'")).id;
  await pool.query("INSERT INTO section_deps(section_id,depends_on_section_id,dependency_type) VALUES($1,$2,'mandatory')", [first, second]);
  await pool.query("INSERT INTO comments(section_id,user_id,body,created_at) VALUES($1,$2,'ملاحظة','2026-01-01')", [second, mate.id]);
  assert.match(await html('/', lead), /بعد: ثانٍ/);

  await post(lead, `/manage/sections/${second}/destroy`);
  assert.ok(await one('SELECT 1 ok FROM sections WHERE id=$1', second), 'must be deleted first before it can be deleted for good');
  assert.match(where(await post(lead, `/manage/sections/${second}/delete`)), /m=deleted/);
  assert.strictEqual((await get('/sections/' + second, mate.cookie)).status, 404);
  assert.doesNotMatch(await html('/', lead), /بعد: ثانٍ/);
  assert.match(await html('/notifications', mate), /حذف قسم «ثانٍ»/);
  assert.match(await html('/manage', lead), /الأقسام المحذوفة/);
  await post(lead, `/manage/sections/${second}/restore`);
  assert.strictEqual((await get('/sections/' + second, mate.cookie)).status, 200);
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM comments WHERE section_id=$1', second)).n, 1, 'the content came back');

  await post(lead, `/manage/sections/${second}/delete`);
  await post(lead, `/manage/sections/${second}/destroy`);
  assert.strictEqual(await one('SELECT 1 ok FROM sections WHERE id=$1', second), undefined);
  assert.strictEqual((await one('SELECT COUNT(*)::int n FROM comments WHERE section_id=$1', second)).n, 0);
});

test('the supervisor sees all their teams on one page, those needing attention first', async () => {
  await section(B.project, 'قسم للمراجعة', { status: 'review' });
  await section(B.project, 'قسم متأخر', { pos: 1, due: '2026-01-01' });
  assert.strictEqual(where(await signIn('doc')), '/supervise', 'someone who only supervises starts there');
  assert.strictEqual(where(await signIn('mate')), '/?welcome=1');
  const board = await html('/supervise', doc);
  const teams = board.slice(board.indexOf('sv-teams'));
  assert.ok(teams.indexOf('>باء<') < teams.indexOf('>ألف<'), 'the team with a waiting section comes first');
  assert.match(board, /id="waiting"[^]*قسم للمراجعة/);
  assert.match(await html('/', doc), /href="\/supervise"/);
  // students have no board and no menu entry, and cannot open a team's grading page
  assert.doesNotMatch(await html('/', lead), /href="\/supervise"/);
  assert.match(await html('/supervise', lead), /لا تشرف على أي فريق/);
  for (const who of [lead, mate, outsider]) assert.strictEqual((await get('/supervise/' + A.project, who.cookie)).status, 404);
  assert.strictEqual((await get('/supervise/abc', doc.cookie)).status, 404);
});

test('a phase grade stays private until the supervisor shows it to the team', async () => {
  const grade = (who, body, unit = 1) => post(who, `/supervise/${A.project}/phases/${unit}`, body);
  assert.match(where(await grade(doc, { score: '70', note: 'ملاحظة سرية', do: 'private' })), /m=private/);
  assert.doesNotMatch(await html('/progress', lead), /ملاحظة سرية|تقييم المشرف/);
  assert.strictEqual((await notes(lead, 'phase_review')).length, 0, 'and nobody is told');
  assert.match(await html('/supervise', doc), /70\/100/);

  assert.match(where(await grade(doc, { score: '85', note: 'عمل <b>جيد</b>', do: 'share' })), /m=shared/);
  const seen = await html('/progress', mate);
  assert.match(seen, /85\/100/); assert.match(seen, /عمل &lt;b&gt;جيد/);
  await grade(doc, { score: '85', note: 'عمل <b>جيد</b>', do: 'share' });
  const told = await notes(mate, 'phase_review');
  assert.strictEqual(told.length, 1, 'saving the same again does not notify twice');
  assert.strictEqual(where(await get(`/notifications/${told[0].id}/open`, mate.cookie)), `/project/${A.project}?to=progress`);

  for (const score of ['101', '-1', '5.5', 'abc']) assert.match(where(await grade(doc, { score, note: '', do: 'share' })), /m=score/);
  assert.match(where(await grade(doc, { score: '', note: ' ', do: 'share' })), /m=empty/);
  assert.strictEqual((await one('SELECT score FROM phase_reviews WHERE project_id=$1', A.project)).score, 85);
  for (const who of [lead, outsider]) assert.strictEqual((await grade(who, { score: '100', do: 'share' })).status, 404);

  // leaving the team: what was shown stays, what was private goes
  await grade(doc, { score: '40', note: 'خاص', do: 'private' }, 2);
  await post(lead, `/team/${A.id}/supervisors/${doc.id}/remove`);
  assert.deepStrictEqual((await pool.query('SELECT unit FROM phase_reviews WHERE project_id=$1', [A.project])).rows, [{ unit: 1 }]);
  assert.strictEqual((await get('/supervise/' + A.project, doc.cookie)).status, 404);
  assert.match(await html('/progress', mate), /85\/100/);
});

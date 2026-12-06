// Version history: saves keep versions (the old text too), quick saves by one person merge, the history page shows
// the changes, and restoring brings back old text without losing the current one. Supervisors read but cannot restore.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { start } = require('./pg-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-versions-'));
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
const all = async (sql, p) => (await pool.query(sql, p)).rows;
async function person(name, teamId, role) {
  const bcrypt = require('bcryptjs');
  const u = await one('INSERT INTO users(username,name,pass_hash,email,specialty) VALUES($1,$1,$2,$3,$4) RETURNING id', [name, await bcrypt.hash('password-123', 4), name + '@example.com', 'backend']);
  if (teamId) await pool.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)', [teamId, u.id, role]);
  const r = await send('/login', { identifier: name + '@example.com', password: 'password-123' }, '');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('sid=')).split(';')[0];
  const csrf = (await (await get('/password', cookie)).text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { id: u.id, cookie, csrf };
}
const save = (who, id, content) => send(`/sections/${id}/save-all`, { _csrf: who.csrf, content, status: 'doing' }, who.cookie);
const versions = (id) => all('SELECT id,user_id,content,kind,restored_from FROM section_versions WHERE section_id=$1 ORDER BY id', [id]);
let owner, mate, sup, outsider, sectionId;

test('setup', async () => {
  const teamId = (await one("INSERT INTO teams(name) VALUES('فريق النسخ') RETURNING id")).id;
  const projectId = (await one("INSERT INTO projects(team_id,name) VALUES($1,'مشروع النسخ') RETURNING id", [teamId])).id;
  owner = await person('Rana', teamId, 'leader');
  mate = await person('Sami', teamId, 'member');
  sup = await person('DrNoor', teamId, 'supervisor');
  outsider = await person('Other', null);
  sectionId = (await one("INSERT INTO sections(unit,pos,title,project_id,owner_id,edit_mode,content,status,updated_by,updated_at) VALUES(1,0,'المقدمة',$1,$2,'team','النص القديم',  'doing',$2,'2026-01-01T10:00:00.000Z') RETURNING id", [projectId, owner.id])).id;
});

test('the first save keeps the old text as version 1; quick saves by the same person merge', async () => {
  assert.strictEqual((await save(mate, sectionId, 'سطر أول\nسطر ثاني')).status, 302);
  let v = await versions(sectionId);
  assert.deepStrictEqual(v.map((x) => x.content), ['النص القديم', 'سطر أول\nسطر ثاني']);
  assert.strictEqual(v[0].user_id, owner.id, 'the old text is credited to whoever wrote it');
  await save(mate, sectionId, 'سطر أول\nسطر ثاني معدّل');
  v = await versions(sectionId);
  assert.strictEqual(v.length, 2, 'merged into the same version');
  assert.strictEqual(v[1].content, 'سطر أول\nسطر ثاني معدّل');
  await save(owner, sectionId, 'سطر أول\nسطر ثاني معدّل\nسطر ثالث');
  assert.strictEqual((await versions(sectionId)).length, 3, 'another person makes a new version');
  await save(owner, sectionId, 'سطر أول\nسطر ثاني معدّل\nسطر ثالث');
  assert.strictEqual((await versions(sectionId)).length, 3, 'saving the same text adds nothing');
});

test('a merge only happens within a few minutes', async () => {
  await pool.query("UPDATE section_versions SET created_at='2026-01-01T00:00:00.000Z' WHERE section_id=$1", [sectionId]);
  await save(owner, sectionId, 'سطر أول\nسطر ثاني معدّل\nسطر ثالث\nسطر رابع');
  assert.strictEqual((await versions(sectionId)).length, 4);
});

test('the history page lists versions and shows what changed; the section page links to it', async () => {
  const sec = await (await get(`/sections/${sectionId}`, mate.cookie)).text();
  assert.match(sec, new RegExp(`class="btn ghost vh-btn" href="/sections/${sectionId}/history">.*سجل النسخ <b>4</b>`));
  const list = await (await get('/', mate.cookie)).text();
  assert.match(list, new RegExp(`data-href="/sections/${sectionId}/history"[^>]*>🕘 4 نسخ</span>`));
  const v = await versions(sectionId);
  const html = await (await get(`/sections/${sectionId}/history?v=${v[3].id}`, sup.cookie)).text();
  assert.match(html, /النسخة<\/b>|النسخة 4/);
  assert.match(html, /vh-l vh-a"><span class="vh-op">\+<\/span><span>سطر رابع/);
  assert.doesNotMatch(html, /vh-restore/, 'the latest version has nothing to restore, and the supervisor cannot anyway');
  const older = await (await get(`/sections/${sectionId}/history?v=${v[1].id}`, mate.cookie)).text();
  assert.match(older, /vh-l vh-d"><span class="vh-op">−<\/span><span>النص القديم/);
  assert.match(older, /action="\/sections\/\d+\/restore"/);
  const full = await (await get(`/sections/${sectionId}/history?v=${v[0].id}&view=text`, mate.cookie)).text();
  assert.match(full, /<div class="content">النص القديم<\/div>/);
  assert.strictEqual((await get(`/sections/${sectionId}/history`, outsider.cookie)).status, 404);
});

test('restoring brings the old text back, keeps the current one, and tells the owner', async () => {
  const v = await versions(sectionId);
  assert.strictEqual((await send(`/sections/${sectionId}/restore`, { _csrf: sup.csrf, version: v[0].id }, sup.cookie)).status, 403);
  const r = await send(`/sections/${sectionId}/restore`, { _csrf: mate.csrf, version: v[0].id }, mate.cookie);
  assert.strictEqual(r.headers.get('location'), `/sections/${sectionId}?restored=1`);
  assert.strictEqual((await one('SELECT content FROM sections WHERE id=$1', [sectionId])).content, 'النص القديم');
  const after = await versions(sectionId);
  assert.strictEqual(after.length, 5);
  assert.deepStrictEqual([after[4].kind, after[4].restored_from, after[4].content], ['restore', v[0].id, 'النص القديم']);
  assert.ok(after.some((x) => x.content.includes('سطر رابع')), 'the text before the restore is still in the history');
  assert.ok(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='restored'", [owner.id]));
  const html = await (await get(`/sections/${sectionId}/history`, mate.cookie)).text();
  assert.match(html, /استرجاع النسخة 1/);
  // a version id from another section is ignored
  assert.strictEqual((await send(`/sections/${sectionId}/restore`, { _csrf: mate.csrf, version: 999999 }, mate.cookie)).headers.get('location'), `/sections/${sectionId}/history`);
});

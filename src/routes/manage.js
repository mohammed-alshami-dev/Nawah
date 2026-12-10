// "Manage sections": after the plan is approved the team leader can still add, rename, move, reorder and delete
// sections, and rename the phases. Deleting only hides a section: it can be restored, or deleted for good from the
// same page. (Who owns a section and its due date are set on the section itself and on /deadlines.)
const express = require('express');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { text, userName } = require('../i18n');
const { users } = require('../repo');
const { currentProject, projectMembers } = require('../projects');
const { canPlan } = require('../planning');
const { notifyUser } = require('../notifications');
const { line } = require('../planner');
const { esc, chip, pill, page, csrfField, projectTabs, noProjectPage, unitLabel } = require('../views');

const router = express.Router();
const PHASES = [1, 2, 3, 4];
const MAX_SECTIONS = 100;
const MESSAGES = {
  added: ['form-success', 'تمت إضافة القسم.'], saved: ['form-success', 'تم حفظ القسم.'],
  deleted: ['form-success', 'حُذف القسم. يمكنك استرجاعه من «الأقسام المحذوفة».'],
  restored: ['form-success', 'تم استرجاع القسم.'], gone: ['form-success', 'تم حذف القسم نهائيًا.'], phases: ['form-success', 'تم حفظ أسماء المراحل.'],
  title: ['form-alert', 'اكتب عنوانًا للقسم واختر مرحلته.'], limit: ['form-alert', 'وصل المشروع إلى أقصى عدد من الأقسام.'],
};
const denied = (req, res) => { res.status(403).send(page(req, 'غير مسموح', `<p class="card">${text(req, 'إدارة الأقسام لقائد الفريق فقط.')}</p>`)); return null; };
const phaseOf = (raw) => (PHASES.includes(Number(raw)) ? Number(raw) : null);
const back = (res, code, hash = '') => res.redirect(`/manage?m=${code}${hash}`);

router.get('/manage', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.send(noProjectPage(req));
  if (!(await canPlan(req.user, project.team_id))) return denied(req, res);
  const all = await db.prepare('SELECT id,title,hint,unit,pos,status,owner_id,archived FROM sections WHERE project_id=? ORDER BY unit,pos,id').all(project.id);
  const active = all.filter((s) => !s.archived), removed = all.filter((s) => s.archived);
  const U = Object.fromEntries((await users()).map((u) => [u.id, u]));
  const team = (await projectMembers(project.id)).filter((u) => u.active);
  const label = (n) => `${text(req, 'الوحدة')} ${n}: ${unitLabel(req, n, project.unit_names)}`;
  const phaseSelect = (value) => `<label>${text(req, 'المرحلة')}<select name="unit" required>${PHASES.map((n) => `<option value="${n}"${n === value ? ' selected' : ''}>${label(n)}</option>`).join('')}</select></label>`;
  const arrow = (s, action, words, icon, off) => `<form method="post" action="/manage/sections/${s.id}/${action}">${csrfField(req)}<button class="mg-arrow" type="submit" aria-label="${text(req, words)}: ${esc(s.title)}" title="${text(req, words)}"${off ? ' disabled' : ''}>${icon}</button></form>`;
  const lists = PHASES.map((n) => {
    const list = active.filter((s) => s.unit === n);
    if (!list.length) return '';
    return `<h3>${label(n)}</h3><ul class="mg-list">${list.map((s, i) => `<li class="mg-row" id="s${s.id}">
      <div class="mg-move">${arrow(s, 'up', 'نقل لأعلى', '↑', i === 0)}${arrow(s, 'down', 'نقل لأسفل', '↓', i === list.length - 1)}</div>
      <details class="mg-edit"><summary><strong>${esc(text(req, s.title))}</strong><span class="mg-meta">${chip(U[s.owner_id], req.lang)}${pill(s.status, req)}<span class="link">${text(req, 'تعديل')}</span></span></summary>
        <form method="post" action="/manage/sections/${s.id}/update">${csrfField(req)}
          <label>${text(req, 'عنوان القسم')}<input name="title" value="${esc(s.title)}" maxlength="180" required></label>${phaseSelect(s.unit)}
          <label>${text(req, 'وصف مختصر (اختياري)')}<textarea name="hint" rows="2" maxlength="500">${esc(s.hint || '')}</textarea></label>
          <button class="btn" type="submit">${text(req, 'حفظ القسم')}</button> <a class="link" href="/sections/${s.id}">${text(req, 'فتح القسم')}</a></form>
        <form method="post" action="/manage/sections/${s.id}/delete" data-confirm="${text(req, 'حذف هذا القسم؟ يختفي مع محتواه عن الفريق، ويمكنك استرجاعه لاحقًا.')}">${csrfField(req)}<button class="link danger-link" type="submit">${text(req, 'حذف القسم')}</button></form>
      </details></li>`).join('')}</ul>`;
  }).join('');
  const msg = MESSAGES[req.query.m];
  const trash = !removed.length ? '' : `<section class="card" id="deleted"><h2>${text(req, 'الأقسام المحذوفة')} (${removed.length})</h2><p class="mut">${text(req, 'لا يراها الفريق. استرجع ما تحتاجه، أو احذفه نهائيًا مع ملفاته وتعليقاته.')}</p>
    <ul class="mg-list">${removed.map((s) => `<li class="mg-row"><strong class="mg-grow">${esc(text(req, s.title))}</strong>
      <form method="post" action="/manage/sections/${s.id}/restore">${csrfField(req)}<button class="btn ghost" type="submit">${text(req, 'استرجاع')}</button></form>
      <form method="post" action="/manage/sections/${s.id}/destroy" data-confirm="${text(req, 'حذف القسم نهائيًا مع نصه وملفاته وتعليقاته؟ لا يمكن التراجع.')}">${csrfField(req)}<button class="link danger-link" type="submit">${text(req, 'حذف نهائي')}</button></form></li>`).join('')}</ul></section>`;
  const byHand = all.length ? '' : `<p class="hint">${text(req, 'إضافة الأقسام يدويًا تعني أنك لن تستخدم مساعد التخطيط لهذا المشروع، لأنه يعمل على مشروع فارغ فقط.')} <a href="/plan">${text(req, 'ابدأ مع المساعد')}</a></p>`;
  res.send(page(req, 'إدارة الأقسام', `<h1>${text(req, 'إدارة الأقسام')}</h1>${projectTabs(req, project, 'manage')}<p class="mut">${esc(project.team_name)} · ${esc(project.name)}</p>
    ${msg ? `<p class="${msg[0]}" role="status">${text(req, msg[1])}</p>` : ''}
    <div class="split"><div><section class="card"><h2>${text(req, 'أقسام المشروع')} (${active.length})</h2>${lists || `<p class="mut">${text(req, 'لا توجد أقسام بعد')}</p>`}</section>${trash}</div>
    <div><section class="card" id="add"><h2>${text(req, 'إضافة قسم')}</h2>${byHand}
      <form method="post" action="/manage/${project.id}/sections">${csrfField(req)}
        <label>${text(req, 'عنوان القسم')}<input name="title" maxlength="180" required></label>${phaseSelect(phaseOf(req.query.unit) || 1)}
        <label>${text(req, 'المسؤول:')}<select name="owner"><option value="">${text(req, 'الفريق كله (بدون مسؤول)')}</option>${team.map((u) => `<option value="${u.id}">${esc(userName(req, u))}</option>`).join('')}</select></label>
        <label>${text(req, 'وصف مختصر (اختياري)')}<textarea name="hint" rows="2" maxlength="500"></textarea></label>
        <button class="btn" type="submit">${text(req, 'إضافة القسم')}</button></form></section>
      <section class="card" id="phases"><h2>${text(req, 'أسماء المراحل')}</h2><form method="post" action="/manage/${project.id}/phases">${csrfField(req)}
        ${PHASES.map((n) => `<label>${text(req, 'الوحدة')} ${n}<input name="phase_${n}" maxlength="60" value="${unitLabel(req, n, project.unit_names)}"></label>`).join('')}
        <button class="btn ghost" type="submit">${text(req, 'حفظ الأسماء')}</button></form></section></div></div>`));
});

// ---------- changes ----------
// the project comes from the address or from the section, never from the project chosen in another tab
async function ownProject(req, res) {
  const id = Number(req.params.projectId);
  const p = Number.isInteger(id) ? await db.prepare('SELECT id,team_id,unit_names FROM projects WHERE id=? AND archived=0').get(id) : null;
  return p && (await canPlan(req.user, p.team_id)) ? p : denied(req, res);
}
async function ownSection(req, res, archived) {
  const id = Number(req.params.id);
  const s = Number.isInteger(id) ? await db.prepare('SELECT s.*,p.team_id FROM sections s JOIN projects p ON p.id=s.project_id WHERE s.id=?').get(id) : null;
  if (!s || !(await canPlan(req.user, s.team_id))) return denied(req, res);
  if (Boolean(s.archived) !== archived) { res.redirect('/manage'); return null; } // changed meanwhile in another tab
  return s;
}
// one change of order at a time per project
const inOrder = (projectId, work) => db.tx(async (tx) => { await tx.prepare('SELECT id FROM projects WHERE id=? FOR UPDATE').get(projectId); return work(tx); });
const endOf = async (tx, projectId, unit) => Number((await tx.prepare('SELECT COALESCE(MAX(pos),-1)+1 p FROM sections WHERE project_id=? AND unit=?').get(projectId, unit)).p);

router.post('/manage/:projectId/sections', needLogin, needCsrf, async (req, res) => {
  const project = await ownProject(req, res); if (!project) return;
  const title = line(req.body.title, 180), unit = phaseOf(req.body.unit), hint = line(req.body.hint, 500), wanted = Number(req.body.owner) || null;
  if (!title || !unit) return back(res, 'title', '#add');
  const owner = wanted ? (await projectMembers(project.id)).find((u) => u.id === wanted && u.active)?.id ?? null : null;
  const id = await inOrder(project.id, async (tx) => {
    if (Number((await tx.prepare('SELECT COUNT(*) n FROM sections WHERE project_id=?').get(project.id)).n) >= MAX_SECTIONS) return null;
    const row = await tx.prepare("INSERT INTO sections(unit,pos,title,hint,owner_id,status,content,edit_mode,project_id) VALUES(?,?,?,?,?,'todo','',?,?) RETURNING id")
      .get(unit, await endOf(tx, project.id, unit), title, hint, owner, owner ? 'owner' : 'team', project.id);
    await notifyUser(tx, { userId: owner, actorId: req.user.id, type: 'assigned', sectionId: row.id });
    return row.id;
  });
  if (!id) return back(res, 'limit', '#add');
  res.redirect(`/manage?m=added&unit=${unit}#s${id}`);
});

router.post('/manage/:projectId/phases', needLogin, needCsrf, async (req, res) => {
  const project = await ownProject(req, res); if (!project) return;
  await db.prepare('UPDATE projects SET unit_names=? WHERE id=?').run(JSON.stringify(PHASES.map((n) => line(req.body['phase_' + n], 60))), project.id);
  back(res, 'phases', '#phases');
});

router.post('/manage/sections/:id/update', needLogin, needCsrf, async (req, res) => {
  const s = await ownSection(req, res, false); if (!s) return;
  const title = line(req.body.title, 180), unit = phaseOf(req.body.unit), hint = line(req.body.hint, 500);
  if (!title || !unit) return back(res, 'title', '#s' + s.id);
  await inOrder(s.project_id, async (tx) => {
    const pos = unit === s.unit ? s.pos : await endOf(tx, s.project_id, unit); // another phase: at its end
    await tx.prepare('UPDATE sections SET title=?,hint=?,unit=?,pos=? WHERE id=?').run(title, hint, unit, pos, s.id);
  });
  back(res, 'saved', '#s' + s.id);
});

for (const [action, step] of [['up', -1], ['down', 1]]) {
  router.post(`/manage/sections/:id/${action}`, needLogin, needCsrf, async (req, res) => {
    const s = await ownSection(req, res, false); if (!s) return;
    await inOrder(s.project_id, async (tx) => {
      const ids = (await tx.prepare('SELECT id FROM sections WHERE project_id=? AND unit=(SELECT unit FROM sections WHERE id=?) AND archived=0 ORDER BY pos,id').all(s.project_id, s.id)).map((r) => r.id);
      const from = ids.indexOf(s.id), to = from + step;
      if (from < 0 || to < 0 || to >= ids.length) return;
      [ids[from], ids[to]] = [ids[to], ids[from]];
      for (const [pos, id] of ids.entries()) await tx.prepare('UPDATE sections SET pos=? WHERE id=?').run(pos, id);
    });
    res.redirect('/manage#s' + s.id);
  });
}

router.post('/manage/sections/:id/delete', needLogin, needCsrf, async (req, res) => {
  const s = await ownSection(req, res, false); if (!s) return;
  await db.tx(async (tx) => {
    await tx.prepare('UPDATE sections SET archived=1 WHERE id=?').run(s.id);
    await tx.prepare('DELETE FROM notifications WHERE section_id=?').run(s.id); // they would open a page that is not there
    await notifyUser(tx, { userId: s.owner_id, actorId: req.user.id, type: 'section_deleted', sectionId: null, data: { title: s.title } });
  });
  back(res, 'deleted');
});
router.post('/manage/sections/:id/restore', needLogin, needCsrf, async (req, res) => {
  const s = await ownSection(req, res, true); if (!s) return;
  await inOrder(s.project_id, async (tx) => tx.prepare('UPDATE sections SET archived=0,pos=? WHERE id=?').run(await endOf(tx, s.project_id, s.unit), s.id));
  back(res, 'restored', '#s' + s.id);
});
router.post('/manage/sections/:id/destroy', needLogin, needCsrf, async (req, res) => {
  const s = await ownSection(req, res, true); if (!s) return;
  await db.tx(async (tx) => {
    await tx.prepare('DELETE FROM comments WHERE section_id=?').run(s.id); // not tied by a foreign key; files and versions go with the section
    await tx.prepare('DELETE FROM sections WHERE id=? AND archived=1').run(s.id);
  });
  back(res, 'gone');
});

module.exports = router;

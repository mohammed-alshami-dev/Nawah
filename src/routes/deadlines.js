// "Deadlines": every task of the project grouped by due date. The team leader sets all dates from one form.
const express = require('express');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { text } = require('../i18n');
const { users } = require('../repo');
const { currentProject } = require('../projects');
const { canPlan } = require('../planning');
const { notifyUser } = require('../notifications');
const D = require('../deadlines');
const { esc, chip, pill, page, csrfField, projectTabs, noProjectPage, dueChip, unitLabel } = require('../views');

const router = express.Router();
const RANGE_DAYS = 3 * 365; // dates further than this from today are typing mistakes

router.get('/deadlines', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.send(noProjectPage(req));
  const today = D.localDay();
  const all = await db.prepare('SELECT id,title,unit,pos,status,owner_id,due_date FROM sections WHERE archived=0 AND project_id=? ORDER BY unit,pos').all(project.id);
  const U = Object.fromEntries((await users()).map((u) => [u.id, u]));
  const leader = await canPlan(req.user, project.team_id);
  const week = D.addDays(today, 7);
  const byDate = (a, b) => (a.due_date || '').localeCompare(b.due_date || '') || a.unit - b.unit || a.pos - b.pos;
  const open = all.filter((s) => s.status !== 'done');
  const groups = [
    ['overdue', 'متأخرة', open.filter((s) => s.due_date && s.due_date < today)],
    ['week', 'خلال الأسبوع القادم', open.filter((s) => s.due_date && s.due_date >= today && s.due_date <= week)],
    ['later', 'لاحقًا', open.filter((s) => s.due_date && s.due_date > week)],
    ['none', 'بدون موعد', open.filter((s) => !s.due_date)],
    ['done', 'مكتملة', all.filter((s) => s.status === 'done')],
  ];
  const row = (s) => `<a class="row" href="/sections/${s.id}"><div class="t"><span class="section-title">${esc(text(req, s.title))}</span></div><span class="meta">${chip(U[s.owner_id], req.lang)}${dueChip(req, s, today)}${pill(s.status, req)}</span></a>`;
  const lists = groups.filter(([, , list]) => list.length).map(([key, label, list]) => `<section class="card due-group ${key}"><h2>${text(req, label)} <small>(${list.length})</small></h2><div class="list">${list.sort(byDate).map(row).join('')}</div></section>`).join('');
  const editor = !leader || !all.length ? '' : `<section class="card" id="edit"><h2>${text(req, 'تحديد المواعيد')}</h2><p class="mut">${text(req, 'حدّد موعد تسليم لكل مهمة. يصل صاحب المهمة تذكير بالبريد قبل الموعد بيومين، ويوم الموعد، وإذا تأخر.')}</p>
    ${req.query.saved ? `<p class="form-success" role="status">${text(req, 'تم حفظ المواعيد')}</p>` : ''}${req.query.bad ? `<p class="form-alert" role="alert">${text(req, 'بعض التواريخ غير صحيحة ولم تُحفظ.')}</p>` : ''}
    <form method="post" action="/deadlines" class="due-form">${csrfField(req)}<div class="due-table">${all.map((s) => `<label class="due-line"><span><b>${esc(text(req, s.title))}</b><small class="mut">${text(req, 'الوحدة')} ${s.unit}: ${unitLabel(req, s.unit, project.unit_names)}</small></span>
      <input type="date" name="due_${s.id}" value="${esc(s.due_date || '')}" aria-label="${text(req, 'موعد التسليم')}: ${esc(text(req, s.title))}"></label>`).join('')}</div>
    <button class="btn" type="submit">${text(req, 'حفظ المواعيد')}</button></form></section>`;
  const empty = all.length ? '' : `<section class="card"><p class="mut">${text(req, 'لا توجد أقسام بعد')}</p></section>`;
  res.send(page(req, 'المواعيد', `<h1>${text(req, 'المواعيد')}</h1>${projectTabs(req, project, 'deadlines')}<p class="mut">${esc(project.team_name)} · ${esc(project.name)} · ${text(req, 'اليوم')}: ${esc(D.fmtDay(today, req.lang))}</p>${empty}${lists}${editor}`));
});

router.post('/deadlines', needLogin, needCsrf, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id || !(await canPlan(req.user, project.team_id))) return res.status(403).send(page(req, 'غير مسموح', `<p class="card">${text(req, 'تحديد المواعيد لقائد الفريق فقط.')}</p>`));
  const today = D.localDay(), min = D.addDays(today, -RANGE_DAYS), max = D.addDays(today, RANGE_DAYS);
  const sections = await db.prepare('SELECT id,owner_id,due_date FROM sections WHERE archived=0 AND project_id=?').all(project.id);
  let bad = false;
  await db.tx(async (tx) => {
    for (const s of sections) {
      const key = 'due_' + s.id;
      if (!Object.prototype.hasOwnProperty.call(req.body, key)) continue;
      const raw = String(req.body[key] || '').trim();
      const value = raw === '' ? null : D.validDay(raw) && raw >= min && raw <= max ? raw : undefined;
      if (value === undefined) { bad = true; continue; }
      if (value === (s.due_date || null)) continue;
      await tx.prepare('UPDATE sections SET due_date=? WHERE id=?').run(value, s.id);
      if (value) await notifyUser(tx, { userId: s.owner_id, actorId: req.user.id, type: 'due_set', sectionId: s.id, data: { due: value } });
    }
  });
  res.redirect(bad ? '/deadlines?bad=1#edit' : '/deadlines?saved=1#edit');
});

module.exports = router;

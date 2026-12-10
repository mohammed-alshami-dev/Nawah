const express = require('express');
const { needLogin } = require('../auth');
const { db } = require('../db');
const { STATUS, text, statusName, userName } = require('../i18n');
const { dependencyRowsFor, users } = require('../repo');
const { currentProject } = require('../projects');
const { canPlan, isEmptyProject } = require('../planning');
const { esc, unitLabel, chip, pill, page, projectTabs, noProjectPage, dependencyPresentation, dependencyNoteMarkup, reviewBadge, dueChip } = require('../views');

const router = express.Router();

// ---------- dashboard ----------
router.get('/', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.send(noProjectPage(req));
  const supervisor = project.team_role === 'supervisor';
  const mine = !supervisor && req.query.mine === '1';
  const toReview = supervisor && req.query.review === '1';
  const memberId = /^\d+$/.test(String(req.query.member || '')) ? Number(req.query.member) : null;
  const memberView = !toReview && memberId && memberId !== req.user.id ? memberId : null;
  const all = await db.prepare('SELECT s.*, (SELECT COUNT(*) FROM comments c WHERE c.section_id=s.id) cc, (SELECT COUNT(*) FROM section_versions v WHERE v.section_id=s.id) vc FROM sections s WHERE s.archived=0 AND s.project_id=? ORDER BY unit,pos').all(project.id);
  const U = Object.fromEntries((await users()).map((u) => [u.id, u]));
  const dependenciesBySection = await dependencyRowsFor(all.map((section) => section.id));
  const members = await db.prepare(`SELECT u.id,u.name,COUNT(s.id) AS section_count
    FROM users u JOIN sections s ON s.owner_id=u.id AND s.archived=0 AND s.project_id=?
    WHERE u.id<>? GROUP BY u.id,u.name ORDER BY u.id`).all(project.id, req.user.id);
  const cnt = { todo: 0, doing: 0, review: 0, done: 0 };
  all.forEach((s) => cnt[s.status]++);
  const pct = all.length ? Math.round((cnt.done / all.length) * 100) : 0;
  const savedSectionId = /^\d+$/.test(String(req.query.saved || '')) ? Number(req.query.saved) : 0;
  const savedSection = savedSectionId ? all.find((section) => section.id === savedSectionId) : null;
  const deletedSectionId = /^\d+$/.test(String(req.query.deleted || '')) ? Number(req.query.deleted) : 0;
  const deletedSection = deletedSectionId ? all.find((section) => section.id === deletedSectionId) : null;
  const dashboardToast = savedSection ? `<div class="save-toast dashboard-toast" role="status">${req.lang === 'en' ? `Task “${esc(text(req,savedSection.title))}” saved (Unit ${savedSection.unit}).` : `تم حفظ تغييرات المهمة «${esc(text(req,savedSection.title))}» في الوحدة ${savedSection.unit}`}</div>` : deletedSection ? `<div class="save-toast dashboard-toast" role="status">${req.lang === 'en' ? `Comment deleted from “${esc(text(req,deletedSection.title))}”.` : `تم حذف التعليق من مهمة «${esc(text(req,deletedSection.title))}»`}</div>` : '';
  const leads = await canPlan(req.user, project.team_id);
  let html = `${dashboardToast}${req.query.welcome ? `<p class="form-success" role="status">${text(req, 'تم تسجيل الدخول بنجاح')}</p>` : ''}<section class="hero card"><div><h1>${text(req, 'أهلًا')} ${esc(userName(req, req.user))}</h1><p class="mut">${text(req, supervisor ? 'أنت مشرف هذا المشروع: تطّلع على كل الأقسام، وتعلّق عليها، وتعتمد الأقسام الجاهزة أو تطلب تعديلات.' : 'يمكن للجميع الاطلاع على كل الأقسام، ويقتصر تعديلك على الأقسام الخاصة بك، ويمكنك التعليق على أي قسم.')}</p></div>
  <div class="prog"><progress max="100" value="${pct}"></progress><b>${pct}%</b></div>
  <div class="counts">${Object.keys(STATUS).map((k) => `<span class="pill ${k}">${statusName(req, k)} · ${cnt[k]}</span>`).join('')}</div></section>
  ${projectTabs(req, project)}<p class="mut project-name">${esc(project.team_name)} · ${esc(project.name)}${all.length ? ` · <a class="link" href="/export">${text(req, 'تصدير المشروع')}</a>` : ''}${leads ? ` · <a class="link" href="/manage">${text(req, 'إدارة الأقسام')}</a>` : ''}</p>
  <div class="tabs"><a class="${!mine && !memberView && !toReview ? 'on' : ''}" href="/">${text(req, 'كل الأقسام')}</a>${supervisor ? `<a class="${toReview ? 'on' : ''}" href="/?review=1">${text(req, 'بانتظار مراجعتك')} <small>(${cnt.review})</small></a>` : `<a class="${mine ? 'on' : ''}" href="/?mine=1">${text(req, 'أقسامي')}</a>`}${members.map((u) => `<a class="${memberView === u.id ? 'on' : ''}" href="/?member=${u.id}">${esc(userName(req, u))} <small>(${u.section_count})</small></a>`).join('')}</div>`;
  if (!all.length) {
    const leader = leads && (await isEmptyProject(project.id));
    html += leader
      ? `<section class="card"><h2>${text(req, 'ابنوا خطة المشروع')}</h2><p class="mut">${text(req, 'يسألك المساعد عن الفكرة، ثم يقترح المراحل والمهام والاعتماديات لتراجعها.')}</p><p><a class="btn" href="/plan">${text(req, 'ابدأ مع المساعد')}</a> <a class="link" href="/manage#add">${text(req, 'إضافة الأقسام يدويًا')}</a> <a class="link" href="/team">${text(req, 'فريقي')}</a></p></section>`
      : `<section class="card"><h2>${text(req, 'لا توجد أقسام بعد')}</h2><p class="mut">${text(req, 'ستظهر المهام هنا بعد أن يعتمد قائد الفريق خطة المشروع.')}</p><p><a class="btn" href="/team">${text(req, 'فريقي')}</a></p></section>`;
  }
  for (const n of [1, 2, 3, 4]) {
    const list = all.filter((s) => s.unit === n
      && (mine ? (s.owner_id === req.user.id || s.owner_id == null)
        : memberView ? s.owner_id === memberView : toReview ? s.status === 'review' : true));
    if (!list.length) continue;
    html += `<h2>${text(req, 'الوحدة')} ${n} · ${unitLabel(req, n, project.unit_names)}</h2><div class="list">` + list.map((s) => {
      const presentation = dependencyPresentation(req, s, dependenciesBySection.get(s.id) || []);
      const editLabel = s.edit_mode === 'team' ? text(req, 'مفتوح التعديل للجميع') : s.edit_mode === 'person' && s.editor_id ? `${text(req, 'مفتوح التعديل لـ')} ${userName(req, U[s.editor_id])}` : '';
      return `<a class="row" id="section-${s.id}" href="/sections/${s.id}">
      <div class="t"><span class="section-title">${esc(text(req, s.title))}</span>${dependencyNoteMarkup(req, presentation)}</div><span class="meta">${chip(U[s.owner_id], req.lang)}${editLabel ? `<span class="open">${esc(editLabel)}</span>` : ''}${!s.owner_id && s.planned_name ? `<span class="open planned">${text(req, 'مخصصة لـ')} ${esc(s.planned_name)}</span>` : ''}${s.cc ? `<span class="cc">💬 ${s.cc}</span>` : ''}${Number(s.vc) ? `<span class="cc vc" role="link" tabindex="0" data-href="/sections/${s.id}/history" title="${text(req, 'سجل النسخ')}">🕘 ${Number(s.vc)} ${req.lang === 'en' ? (Number(s.vc) === 1 ? 'version' : 'versions') : Number(s.vc) === 2 ? 'نسختان' : Number(s.vc) >= 3 && Number(s.vc) <= 10 ? 'نسخ' : 'نسخة'}</span>` : ''}${dueChip(req, s)}${reviewBadge(req, s)}${pill(s.status, req)}</span></a>`;
    }).join('') + '</div>';
  }
  res.send(page(req, 'الأقسام', html));
});

module.exports = router;

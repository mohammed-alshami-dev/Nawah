// "Progress": how far the project is, per member and per phase, and who has been active lately.
// Everyone on the team sees it, the supervisor included. Bars are <progress> elements (the CSP allows no inline styles).
const express = require('express');
const { needLogin } = require('../auth');
const { db } = require('../db');
const { STATUS, text, statusName, userName } = require('../i18n');
const { currentProject } = require('../projects');
const D = require('../deadlines');
const { esc, fmt, page, projectTabs, noProjectPage, avatar, unitLabel, dueChip } = require('../views');

const router = express.Router();
const QUIET_DAYS = 7; // no activity for this long is flagged

const pct = (done, total) => (total ? Math.round((done / total) * 100) : 0);
const daysSince = (iso) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / 864e5) : null);
const bar = (req, done, total, label) => `<div class="pg-bar"><progress max="100" value="${pct(done, total)}" aria-label="${esc(label)}"></progress><b>${pct(done, total)}%</b><span class="mut">${done}/${total}</span></div>`;
const counts = (list) => Object.fromEntries(Object.keys(STATUS).map((k) => [k, list.filter((s) => s.status === k).length]));

router.get('/progress', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.send(noProjectPage(req));
  const today = D.localDay();
  const all = await db.prepare('SELECT id,title,unit,status,owner_id,due_date,review_state FROM sections WHERE archived=0 AND project_id=? ORDER BY unit,pos').all(project.id);
  // the students of the team (never the supervisor) and the last time each one did something in this project
  const people = await db.prepare(`SELECT u.id,u.name,tm.role,
      GREATEST(
        (SELECT MAX(s.updated_at) FROM sections s WHERE s.project_id=? AND s.updated_by=u.id),
        (SELECT MAX(c.created_at) FROM comments c JOIN sections s ON s.id=c.section_id WHERE s.project_id=? AND c.user_id=u.id),
        (SELECT MAX(a.created_at) FROM attachments a JOIN sections s ON s.id=a.section_id WHERE s.project_id=? AND a.user_id=u.id)
      ) AS last_active
    FROM users u JOIN team_members tm ON tm.user_id=u.id JOIN projects p ON p.team_id=tm.team_id
    WHERE p.id=? AND u.active=1 AND tm.role<>'supervisor' ORDER BY CASE tm.role WHEN 'leader' THEN 0 ELSE 1 END, u.id`).all(project.id, project.id, project.id, project.id);

  const c = counts(all);
  const overdue = all.filter((s) => D.dueState(s, today) === 'overdue');
  const approved = all.filter((s) => s.review_state === 'approved').length;
  const tile = (value, label, cls = '') => `<div class="pg-tile ${cls}"><b>${value}</b><span>${text(req, label)}</span></div>`;
  const summary = `<section class="card pg-summary"><div class="pg-head"><div><h1>${text(req, 'تقدّم المشروع')}</h1><p class="mut">${esc(project.team_name)} · ${esc(project.name)}</p></div>
    <a class="btn ghost pg-export" href="/export">${text(req, 'تصدير المشروع')}</a><div class="pg-total"><b>${pct(c.done, all.length)}%</b><span class="mut">${text(req, 'مكتمل')}</span></div></div>
    <progress class="pg-main" max="100" value="${pct(c.done, all.length)}" aria-label="${text(req, 'نسبة الإنجاز')}"></progress>
    <div class="pg-tiles">${tile(all.length, 'كل المهام')}${tile(c.done, 'مكتملة', 'done')}${tile(c.doing, 'قيد العمل', 'doing')}${tile(c.review, 'جاهز للمراجعة', 'review')}${tile(c.todo, 'لم يبدأ', 'todo')}${tile(overdue.length, 'متأخرة', overdue.length ? 'late' : '')}${tile(approved, 'اعتمدها المشرف', 'ok')}</div></section>`;

  // per member: the tasks they own; tasks without an owner are shown as "the whole team"
  const memberRow = (who, list, lastActive, isPerson) => {
    const mc = counts(list), late = list.filter((s) => D.dueState(s, today) === 'overdue').length;
    const quiet = isPerson ? daysSince(lastActive) : null;
    const activity = !isPerson ? '' : lastActive === null
      ? `<span class="pg-act quiet">${text(req, 'لا نشاط بعد')}</span>`
      : quiet >= QUIET_DAYS ? `<span class="pg-act quiet">${text(req, 'آخر نشاط قبل')} ${quiet} ${text(req, 'يومًا')}</span>`
      : `<span class="pg-act">${quiet === 0 ? text(req, 'نشط اليوم') : `${text(req, 'آخر نشاط قبل')} ${quiet} ${text(req, quiet === 1 ? 'يوم' : 'أيام')}`}</span>`;
    return `<li class="pg-member">${who}<div class="pg-member-main">${bar(req, mc.done, list.length, '')}
      <p class="mut pg-member-meta">${Object.keys(STATUS).filter((k) => mc[k]).map((k) => `${statusName(req, k)} ${mc[k]}`).join(' · ') || text(req, 'لا مهام')}${late ? ` · <span class="pg-late">${text(req, 'متأخرة')} ${late}</span>` : ''}</p></div>${activity}</li>`;
  };
  const rows = people.map((u) => memberRow(`<div class="pg-who">${avatar(u.id, userName(req, u))}<strong><a class="profile-link" href="/users/${u.id}">${esc(userName(req, u))}</a></strong>${u.role === 'leader' ? `<small class="mut">${text(req, 'قائد الفريق')}</small>` : ''}</div>`, all.filter((s) => s.owner_id === u.id), u.last_active, true));
  const unowned = all.filter((s) => !s.owner_id || !people.some((u) => u.id === s.owner_id));
  if (unowned.length) rows.push(memberRow(`<div class="pg-who">${avatar(0, text(req, 'الفريق'))}<strong>${text(req, 'بدون مسؤول')}</strong></div>`, unowned, null, false));
  const members = `<section class="card"><h2>${text(req, 'حسب العضو')}</h2><p class="mut">${text(req, 'نسبة المهام المكتملة لكل عضو، وآخر مرة عدّل أو علّق أو رفع ملفًا في المشروع.')}</p><ul class="pg-members">${rows.join('')}</ul></section>`;

  const units = [...new Set(all.map((s) => s.unit))].sort((a, b) => a - b);
  const phases = !units.length ? '' : `<section class="card"><h2>${text(req, 'حسب المرحلة')}</h2><ul class="pg-phases">${units.map((n) => {
    const list = all.filter((s) => s.unit === n);
    return `<li><span>${text(req, 'المرحلة')} ${n}: ${unitLabel(req, n, project.unit_names)}</span>${bar(req, counts(list).done, list.length, '')}</li>`;
  }).join('')}</ul></section>`;

  // grades the supervisor chose to show the team
  const shared = await db.prepare(`SELECT r.unit,r.score,r.note,r.updated_at,u.name FROM phase_reviews r JOIN users u ON u.id=r.supervisor_id
    WHERE r.project_id=? AND r.shared=1 ORDER BY r.unit,r.updated_at`).all(project.id);
  const toGrade = project.team_role !== 'supervisor' ? '' : `<section class="card"><h2>${text(req, 'تقييمك للمراحل')}</h2><p class="mut">${text(req, 'ضع درجة وملاحظة لكل مرحلة، واختر إن كان الفريق يراها.')}</p><p><a class="btn" href="/supervise/${project.id}">${text(req, 'متابعة وتقييم')}</a></p></section>`;
  const grades = !shared.length ? '' : `<section class="card" id="grades"><h2>${text(req, 'تقييم المشرف')}</h2><ul class="pg-phases">${shared.map((r) => `<li class="sv-grade"><div class="sv-head"><strong>${text(req, 'المرحلة')} ${r.unit}: ${unitLabel(req, r.unit, project.unit_names)}</strong>${r.score === null ? '' : `<b class="sv-mark"><bdi dir="ltr">${r.score}/100</bdi></b>`}</div>${r.note ? `<p class="sv-note">${esc(r.note)}</p>` : ''}<small class="mut">${esc(userName(req, r))} · ${esc(fmt(r.updated_at, req.lang))}</small></li>`).join('')}</ul></section>`;
  const upcoming = all.filter((s) => s.due_date && s.status !== 'done').sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 6);
  const next = !upcoming.length ? '' : `<section class="card"><h2>${text(req, 'أقرب المواعيد')}</h2><div class="list">${upcoming.map((s) => `<a class="row" href="/sections/${s.id}"><div class="t"><span class="section-title">${esc(text(req, s.title))}</span></div><span class="meta">${dueChip(req, s, today)}</span></a>`).join('')}</div><p><a class="link" href="/deadlines">${text(req, 'كل المواعيد')}</a></p></section>`;

  const empty = all.length ? '' : `<section class="card"><p class="mut">${text(req, 'ستظهر المهام هنا بعد أن يعتمد قائد الفريق خطة المشروع.')}</p></section>`;
  res.send(page(req, 'التقدّم', `${projectTabs(req, project, 'progress')}${summary}${empty}${all.length ? `<div class="split"><div>${members}</div><div>${toGrade}${grades}${phases}${next}</div></div>` : ''}`));
});

module.exports = router;

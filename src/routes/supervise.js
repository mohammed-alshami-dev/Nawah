// The supervisor's board: every team they supervise on one page, the sections waiting for their review, and for each
// team a grade and a note per phase. A grade is the supervisor's own until they choose to show it to the team.
const express = require('express');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { text, userName } = require('../i18n');
const { isSupervisor } = require('../projects');
const { notifyProject } = require('../notifications');
const { phaseName } = require('../export');
const D = require('../deadlines');
const { esc, fmt, page, csrfField, pill, dueChip, reviewBadge, emptyState, unitLabel } = require('../views');

const router = express.Router();
const QUIET_DAYS = 7;
const doneIn = (list) => list.filter((s) => s.status === 'done').length;
const pct = (list) => (list.length ? Math.round((doneIn(list) / list.length) * 100) : 0);
const bar = (list, label) => `<div class="pg-bar"><progress max="100" value="${pct(list)}" aria-label="${esc(label)}"></progress><b>${pct(list)}%</b><span class="mut">${doneIn(list)}/${list.length}</span></div>`;
const marks = (list) => list.map(() => '?').join(',');
const average = (reviews) => { const g = reviews.filter((r) => r.score !== null); return g.length ? Math.round(g.reduce((n, r) => n + r.score, 0) / g.length) : null; };

const supervised = (userId) => db.prepare(`SELECT p.id,p.name,p.unit_names,t.name AS team_name,
    (SELECT COUNT(*) FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=t.id AND m.role<>'supervisor' AND u.active=1) AS students
  FROM team_members tm JOIN teams t ON t.id=tm.team_id JOIN projects p ON p.team_id=t.id AND p.archived=0
  WHERE tm.user_id=? AND tm.role='supervisor' ORDER BY p.id`).all(userId);
// the last time a student did something in each project (what supervisors write does not count)
async function activity(ids) {
  const rows = await db.prepare(`SELECT pid, MAX(at) AS at FROM (
      SELECT project_id pid, updated_at at FROM sections WHERE project_id IN (${marks(ids)})
      UNION ALL SELECT s.project_id, a.created_at FROM attachments a JOIN sections s ON s.id=a.section_id WHERE s.project_id IN (${marks(ids)})
      UNION ALL SELECT s.project_id, c.created_at FROM comments c JOIN sections s ON s.id=c.section_id JOIN projects p ON p.id=s.project_id
        WHERE s.project_id IN (${marks(ids)}) AND NOT EXISTS(SELECT 1 FROM team_members m WHERE m.team_id=p.team_id AND m.user_id=c.user_id AND m.role='supervisor')
    ) x GROUP BY pid`).all(...ids, ...ids, ...ids);
  return new Map(rows.map((r) => [r.pid, r.at]));
}

router.get('/supervise', needLogin, async (req, res) => {
  const projects = await supervised(req.user.id);
  if (!projects.length) return res.send(page(req, 'لوحة الإشراف', emptyState('folder', text(req, 'لا تشرف على أي فريق بعد'), text(req, 'يدعوك قائد الفريق ببريدك من صفحة «فريقي»، وتصلك الدعوة هنا.'), `<p><a class="btn" href="/invitations">${text(req, 'الدعوات')}</a></p>`)));
  const ids = projects.map((p) => p.id), today = D.localDay();
  const sections = await db.prepare(`SELECT id,title,unit,status,due_date,project_id FROM sections WHERE archived=0 AND project_id IN (${marks(ids)}) ORDER BY unit,pos`).all(...ids);
  const reviews = await db.prepare(`SELECT project_id,score FROM phase_reviews WHERE supervisor_id=? AND project_id IN (${marks(ids)})`).all(req.user.id, ...ids);
  const last = await activity(ids);
  const teams = projects.map((p) => {
    const list = sections.filter((s) => s.project_id === p.id), at = last.get(p.id);
    const days = at ? Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 864e5)) : null;
    return { ...p, list, days, quiet: days === null || days >= QUIET_DAYS, waiting: list.filter((s) => s.status === 'review'),
      late: list.filter((s) => D.dueState(s, today) === 'overdue').length, grade: average(reviews.filter((r) => r.project_id === p.id)) };
  }).sort((a, b) => b.waiting.length - a.waiting.length || b.late - a.late || a.id - b.id); // what needs attention comes first
  const waiting = teams.flatMap((p) => p.waiting.map((s) => ({ ...s, team: p.team_name })));
  const late = teams.reduce((n, p) => n + p.late, 0);
  const tile = (value, label, cls = '') => `<div class="pg-tile ${cls}"><b>${value}</b><span>${text(req, label)}</span></div>`;
  const seen = (p) => `<span class="pg-act${p.quiet ? ' quiet' : ''}">${p.days === null ? text(req, 'لا نشاط بعد') : p.days === 0 ? text(req, 'نشط اليوم') : `${text(req, 'آخر نشاط قبل')} ${p.days} ${text(req, p.days === 1 ? 'يوم' : p.days <= 10 ? 'أيام' : 'يومًا')}`}</span>`;
  const reviewList = !waiting.length ? '' : `<section class="card" id="waiting"><h2>${text(req, 'بانتظار مراجعتك')} (${waiting.length})</h2><div class="list">${waiting.map((s) => `<a class="row" href="/sections/${s.id}#review"><div class="t"><span class="section-title">${esc(text(req, s.title))}</span><small class="mut">${esc(s.team)}</small></div><span class="meta">${dueChip(req, s, today)}${pill(s.status, req)}</span></a>`).join('')}</div></section>`;
  res.send(page(req, 'لوحة الإشراف', `<section class="card pg-summary"><h1>${text(req, 'لوحة الإشراف')}</h1><p class="mut">${text(req, 'كل الفرق التي تشرف عليها. الفرق التي تحتاج انتباهك تظهر أولًا.')}</p>
    <div class="pg-tiles">${tile(teams.length, 'الفرق')}${tile(waiting.length, 'بانتظار مراجعتك', waiting.length ? 'review' : '')}${tile(late, 'مهام متأخرة', late ? 'late' : '')}${tile(teams.filter((p) => p.quiet).length, 'فرق بلا نشاط منذ أسبوع')}</div></section>
    ${reviewList}<h2>${text(req, 'الفرق')}</h2><ul class="sv-teams">${teams.map((p) => `<li class="card sv-team"><div class="sv-head"><div><h3><a href="/supervise/${p.id}">${esc(p.team_name)}</a></h3><p class="mut">${esc(p.name)}</p></div>${seen(p)}</div>
      ${bar(p.list, text(req, 'نسبة الإنجاز'))}
      <p class="sv-facts"><span>${text(req, 'الطلاب')}: <b>${p.students}</b></span><span>${text(req, 'بانتظار مراجعتك')}: <b>${p.waiting.length}</b></span><span class="${p.late ? 'pg-late' : ''}">${text(req, 'متأخرة')}: <b>${p.late}</b></span><span>${text(req, 'متوسط تقييمك')}: <b>${p.grade === null ? '—' : `<bdi dir="ltr">${p.grade}/100</bdi>`}</b></span></p>
      <p class="sv-links"><a class="btn" href="/supervise/${p.id}">${text(req, 'متابعة وتقييم')}</a><a class="btn ghost" href="/project/${p.id}">${text(req, 'أقسام المشروع')}</a></p></li>`).join('')}</ul>`));
});

// one supervised project, or a 404 (the same answer for projects that do not exist and for other people's)
async function ownTeam(req, res) {
  const id = Number(req.params.projectId);
  const project = Number.isInteger(id) && (await isSupervisor(req.user, id))
    ? await db.prepare('SELECT p.id,p.name,p.unit_names,t.name AS team_name FROM projects p JOIN teams t ON t.id=p.team_id WHERE p.id=? AND p.archived=0').get(id) : null;
  if (!project) res.status(404).send(page(req, 'غير موجود', `<p class="card">${text(req, 'لا تشرف على هذا المشروع.')}</p>`));
  return project;
}
const MESSAGES = {
  private: ['form-success', 'حُفظ تقييمك، ولا يراه أحد غيرك.'], shared: ['form-success', 'حُفظ تقييمك وأصبح ظاهرًا للفريق.'], removed: ['form-success', 'حُذف تقييم المرحلة.'],
  score: ['form-alert', 'الدرجة رقم من 0 إلى 100.'], empty: ['form-alert', 'اكتب درجة أو ملاحظة قبل الحفظ.'],
};

router.get('/supervise/:projectId', needLogin, async (req, res) => {
  const project = await ownTeam(req, res); if (!project) return;
  const today = D.localDay();
  const list = await db.prepare(`SELECT s.id,s.title,s.unit,s.status,s.due_date,s.review_state,s.reviewed_at,s.updated_at,u.name AS owner_name
    FROM sections s LEFT JOIN users u ON u.id=s.owner_id WHERE s.archived=0 AND s.project_id=? ORDER BY s.unit,s.pos`).all(project.id);
  const reviews = await db.prepare('SELECT * FROM phase_reviews WHERE project_id=? AND supervisor_id=?').all(project.id, req.user.id);
  const msg = MESSAGES[req.query.m], at = Number(req.query.unit);
  const row = (s) => `<a class="row" href="/sections/${s.id}"><div class="t"><span class="section-title">${esc(text(req, s.title))}</span><small class="mut">${s.owner_name ? esc(userName(req, { name: s.owner_name })) : text(req, 'بدون مسؤول')}</small></div><span class="meta">${dueChip(req, s, today)}${reviewBadge(req, s)}${pill(s.status, req)}</span></a>`;
  const cards = [...new Set(list.map((s) => s.unit))].map((n) => {
    const mine = list.filter((s) => s.unit === n), r = reviews.find((x) => x.unit === n);
    return `<section class="card sv-phase" id="u${n}"><div class="sv-head"><h2>${text(req, 'المرحلة')} ${n}: ${unitLabel(req, n, project.unit_names)}</h2>${r ? `<span class="pill ${r.shared ? 'done' : 'todo'}">${text(req, r.shared ? 'يراه الفريق' : 'خاص بك')}</span>` : ''}</div>
      ${bar(mine, text(req, 'نسبة الإنجاز'))}<div class="list">${mine.map(row).join('')}</div>
      ${msg && at === n ? `<p class="${msg[0]}" role="status">${text(req, msg[1])}</p>` : ''}
      <form method="post" action="/supervise/${project.id}/phases/${n}" class="sv-form">${csrfField(req)}
        <label class="sv-score">${text(req, 'الدرجة من 100 (اختيارية)')}<input type="number" name="score" min="0" max="100" step="1" inputmode="numeric" dir="ltr" value="${r && r.score !== null ? r.score : ''}"></label>
        <label>${text(req, 'ملاحظاتك على المرحلة')}<textarea name="note" rows="3" maxlength="2000">${esc(r?.note || '')}</textarea></label>
        <div class="review-actions"><button class="btn" type="submit" name="do" value="share">${text(req, 'حفظ وإظهار للفريق')}</button><button class="btn ghost" type="submit" name="do" value="private">${text(req, 'حفظ لي فقط')}</button>${r ? `<button class="link danger-link" type="submit" name="do" value="delete" formnovalidate>${text(req, 'حذف التقييم')}</button>` : ''}</div>
        ${r ? `<p class="mut">${text(req, 'آخر حفظ')}: ${esc(fmt(r.updated_at, req.lang))}</p>` : ''}</form></section>`;
  }).join('');
  const grade = average(reviews);
  res.send(page(req, 'لوحة الإشراف', `<p class="crumb"><a href="/supervise">${text(req, '← كل الفرق')}</a></p><section class="card pg-summary"><div class="pg-head"><div><h1>${esc(project.team_name)}</h1><p class="mut">${esc(project.name)}</p></div>
      <a class="btn ghost pg-export" href="/project/${project.id}?to=progress">${text(req, 'تقدّم كل عضو')}</a><div class="pg-total"><b>${grade === null ? '—' : grade}</b><span class="mut">${text(req, 'متوسط تقييمك من 100')}</span></div></div>${bar(list, text(req, 'نسبة الإنجاز'))}</section>
    ${cards || `<section class="card"><p class="mut">${text(req, 'لم يعتمد الفريق خطته بعد. تظهر المراحل هنا لتقييمها عند اعتمادها.')}</p></section>`}`));
});

router.post('/supervise/:projectId/phases/:unit', needLogin, needCsrf, async (req, res) => {
  const project = await ownTeam(req, res); if (!project) return;
  const unit = Number(req.params.unit);
  const back = (code) => res.redirect(`/supervise/${project.id}?m=${code}&unit=${unit}#u${unit}`);
  if (!Number.isInteger(unit) || !(await db.prepare('SELECT 1 AS ok FROM sections WHERE project_id=? AND unit=? AND archived=0 LIMIT 1').get(project.id, unit))) return res.redirect('/supervise/' + project.id);
  if (req.body.do === 'delete') {
    await db.prepare('DELETE FROM phase_reviews WHERE project_id=? AND unit=? AND supervisor_id=?').run(project.id, unit, req.user.id);
    return back('removed');
  }
  const raw = String(req.body.score ?? '').trim(), note = String(req.body.note || '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
  if (raw && (!/^\d{1,3}$/.test(raw) || Number(raw) > 100)) return back('score');
  if (!raw && !note) return back('empty');
  const score = raw ? Number(raw) : null, shared = req.body.do === 'share' ? 1 : 0; // anything unclear stays private
  await db.tx(async (tx) => {
    const before = await tx.prepare('SELECT score,note,shared FROM phase_reviews WHERE project_id=? AND unit=? AND supervisor_id=? FOR UPDATE').get(project.id, unit, req.user.id);
    await tx.prepare(`INSERT INTO phase_reviews(project_id,unit,supervisor_id,score,note,shared,updated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(project_id,unit,supervisor_id) DO UPDATE SET score=EXCLUDED.score,note=EXCLUDED.note,shared=EXCLUDED.shared,updated_at=EXCLUDED.updated_at`)
      .run(project.id, unit, req.user.id, score, note, shared, new Date().toISOString());
    // the team hears about each change once, and never about a private grade
    if (shared && !(before?.shared && before.score === score && before.note === note)) {
      await notifyProject(tx, { projectId: project.id, actorId: req.user.id, type: 'phase_review', sectionId: null, data: { project: project.id, phase: phaseName({ lang: 'ar' }, unit, project.unit_names) } });
    }
  });
  back(shared ? 'shared' : 'private');
});

module.exports = router;

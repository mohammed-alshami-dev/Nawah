// The project assistant: short interview -> proposed plan -> the leader reviews it -> sections and dependencies.
// Nothing reaches the project until the leader approves.
const express = require('express');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { text, userName } = require('../i18n');
const { users } = require('../repo');
const { currentProject } = require('../projects');
const { canPlan, isEmptyProject } = require('../planning');
const { aiReady, isFake } = require('../ai');
const P = require('../planner');
const { SPECIALTIES, alertBox } = require('../accounts');
const { esc, page, csrfField, noProjectPage } = require('../views');

const router = express.Router();
const limit = (name, fallback) => Number(process.env[name]) || fallback;
const ERRORS = {
  input: 'اكتب وصفًا لا يقل عن 30 حرفًا، وحدّد عدد الأسابيع، ووافق على التنبيه.',
  quota: 'بلغتم حد استخدام المساعد لهذا اليوم. حاولوا غدًا.',
  busy: 'المساعد مشغول الآن أو لم يُرجع ردًا صالحًا. بياناتك محفوظة، حاول بعد قليل.',
  running: 'يوجد طلب قيد المعالجة. انتظر قليلًا ثم حدّث الصفحة.',
  empty: 'اختر 4 مهام على الأقل قبل الاعتماد.',
  filled: 'المشروع يحتوي أقسامًا بالفعل.',
};
const running = new Set(); // one generation per project at a time

// every call to a provider is counted first, so the shared free quota cannot be drained by one team
async function takeQuota(projectId, userId) {
  const since = Date.now() - 864e5;
  const n = async (where, ...params) => Number((await db.prepare(`SELECT COUNT(*) n FROM ai_usage WHERE created_at>? ${where}`).get(since, ...params)).n);
  if (await n('AND project_id=?', projectId) >= limit('AI_DAILY_PER_PROJECT', 8)) return false;
  if (await n('AND user_id=?', userId) >= limit('AI_DAILY_PER_USER', 12)) return false;
  if (await n('') >= limit('AI_DAILY_TOTAL', 300)) return false;
  await db.prepare('INSERT INTO ai_usage(project_id,user_id,created_at) VALUES(?,?,?)').run(projectId, userId, Date.now());
  return true;
}
// people are sent to the model only as M1, M2... with their speciality
async function teamLabels(teamId) {
  const rows = await db.prepare(`SELECT u.id,u.specialty FROM users u JOIN team_members tm ON tm.user_id=u.id
    WHERE tm.team_id=? AND u.active=1 ORDER BY u.id`).all(teamId);
  return rows.map((r, i) => ({ id: r.id, label: 'M' + (i + 1), specialty: Object.hasOwn(SPECIALTIES, r.specialty) ? r.specialty : '' }));
}
const loadDraft = async (projectId) => {
  const row = await db.prepare('SELECT input,questions,plan FROM plan_drafts WHERE project_id=?').get(projectId);
  return row ? { input: JSON.parse(row.input), questions: JSON.parse(row.questions || 'null'), plan: JSON.parse(row.plan || 'null') } : null;
};
const saveDraft = (projectId, draft) => db.prepare(`INSERT INTO plan_drafts(project_id,input,questions,plan,updated_at) VALUES(?,?,?,?,?)
  ON CONFLICT(project_id) DO UPDATE SET input=excluded.input, questions=excluded.questions, plan=excluded.plan, updated_at=excluded.updated_at`)
  .run(projectId, JSON.stringify(draft.input), JSON.stringify(draft.questions ?? null), JSON.stringify(draft.plan ?? null), Date.now());

// the current project, only for its leader, only while it has no sections
async function planningProject(req, res) {
  const project = await currentProject(req);
  if (!project.id) { res.send(noProjectPage(req)); return null; }
  if (!(await canPlan(req.user, project.team_id))) { res.status(403).send(page(req, 'غير مسموح', `<p class="form-alert">${text(req, 'مساعد التخطيط متاح لقائد الفريق فقط.')}</p>`)); return null; }
  if (!(await isEmptyProject(project.id))) { res.redirect('/flow'); return null; }
  return project;
}
// a form filled for one project must not act on another one chosen meanwhile in a second tab
const sameProject = (req, project) => Number(req.body.project_id) === project.id;
const hidden = (req, project) => `${csrfField(req)}<input type="hidden" name="project_id" value="${project.id}">`;
const busyAttr = (req) => `class="auth-form" data-loading-label="${text(req, 'المساعد يفكّر...')}"`;
const discardForm = (req, project) => `<form method="post" action="/plan/discard" class="plan-discard">${hidden(req, project)}<button class="link" type="submit">${text(req, 'البدء من جديد')}</button></form>`;

// ---------- screens ----------
function interviewForm(req, project, input = {}) {
  return `<form method="post" action="/plan/start" ${busyAttr(req)}>${hidden(req, project)}
  <label>${text(req, 'صف فكرة مشروعكم: ما المشكلة، ومن المستخدمون، وما أهم الوظائف؟')}<textarea name="description" rows="7" minlength="30" maxlength="2000" required>${esc(input.description || '')}</textarea><span class="field-error" role="alert"></span></label>
  <label>${text(req, 'كم أسبوعًا لديكم حتى التسليم؟')}<input type="number" name="weeks" min="2" max="60" required value="${esc(input.weeks || '')}"><span class="field-error" role="alert"></span></label>
  <label>${text(req, 'تقنيات تعرفونها أو ترغبون بها (اختياري)')}<input name="tech" maxlength="300" value="${esc(input.tech || '')}"></label>
  <p class="hint">${text(req, 'يُرسل ما تكتبه وتخصصات الأعضاء (دون أسمائهم أو بريدهم) إلى خدمة ذكاء اصطناعي خارجية. في الخطط المجانية قد يراجع موظفو المزوّد النصوص، فلا تكتب أسماء أو بيانات شخصية أو أسرارًا.')}</p>
  <label class="r"><input type="checkbox" name="consent" value="1" required> ${text(req, 'فهمت وأوافق')}</label>
  <button class="btn auth-submit" type="submit">${text(req, 'متابعة')}</button></form>`;
}
function questionsForm(req, project, draft) {
  return `<form method="post" action="/plan/generate" ${busyAttr(req)}>${hidden(req, project)}
  <p class="mut">${text(req, draft.questions.length ? 'أجب عمّا تستطيع، فالإجابات تحسّن الخطة.' : 'المعلومات كافية. أنشئ الخطة المقترحة.')}</p>
  ${draft.questions.map((q, i) => `<label>${esc(q)}<textarea name="answer_${i}" rows="2" maxlength="500">${esc(draft.input.answers?.[i]?.answer || '')}</textarea></label>`).join('')}
  <button class="btn auth-submit" type="submit">${text(req, 'أنشئ الخطة')}</button></form>${discardForm(req, project)}`;
}
const FEASIBILITY_TEXT = { feasible: 'قابلة للتنفيذ', needs_scope: 'تحتاج إلى تضييق النطاق', hard: 'صعبة بالمدة والفريق الحاليين' };
async function reviewForm(req, project, draft) {
  const plan = draft.plan;
  const team = await teamLabels(project.team_id);
  const U = Object.fromEntries((await users()).map((u) => [u.id, u]));
  const list = (title, items) => items.length ? `<div class="plan-box"><b>${text(req, title)}</b><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
  return `<div class="plan-summary"><span class="pill ${plan.feasibility === 'feasible' ? 'done' : 'review'}">${text(req, FEASIBILITY_TEXT[plan.feasibility])}</span>
    <span class="pill todo">${text(req, 'المدة التقديرية بالأسابيع')}: ${plan.weeks}</span><p>${esc(plan.summary)}</p>
    <div class="plan-boxes">${list('ما تحتاجون إليه', plan.requirements)}${list('المخاطر', plan.risks)}</div></div>
  <p class="hint">${text(req, 'هذا اقتراح من الذكاء الاصطناعي وقد يخطئ. راجع المهام وعدّلها قبل الاعتماد، ولن يُضاف شيء إلى المشروع قبل ذلك.')}</p>
  <form method="post" action="/plan/approve">${hidden(req, project)}
  <ol class="plan-tasks">${plan.tasks.map((t, i) => `<li class="plan-task">
    <label class="r"><input type="checkbox" name="keep_${i}" value="1" checked> ${text(req, 'تضمين المهمة')}</label>
    <label>${text(req, 'المهمة')}<input name="title_${i}" value="${esc(t.title)}" maxlength="120" required></label>
    ${t.description ? `<p class="mut">${esc(t.description)}</p>` : ''}
    <div class="plan-fields"><label>${text(req, 'المرحلة')}<select name="phase_${i}">${plan.phases.map((name, p) => `<option value="${p + 1}"${t.phase === p + 1 ? ' selected' : ''}>${p + 1}. ${esc(name)}</option>`).join('')}</select></label>
    <label>${text(req, 'المسؤول:')}<select name="owner_${i}"><option value="">${text(req, 'بدون مسؤول')}</option>${team.map((m) => `<option value="${m.id}"${t.owner === m.id ? ' selected' : ''}>${esc(userName(req, U[m.id]))}</option>`).join('')}</select></label></div>
    <p class="mut plan-meta">${text(req, 'المدة التقديرية بالأيام')}: ${t.days}${t.deps.length ? ` · ${text(req, 'يعتمد على:')} ${t.deps.map((d) => `${esc(plan.tasks[d.on].title)} (${text(req, d.type === 'mandatory' ? 'إلزامي' : 'مفيد')})`).join('، ')}` : ''}</p></li>`).join('')}</ol>
  <button class="btn" type="submit">${text(req, 'اعتماد الخطة')}</button></form>${discardForm(req, project)}`;
}

router.get('/plan', needLogin, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  const draft = await loadDraft(project.id);
  let inner;
  if (!aiReady()) inner = `<p class="form-alert">${text(req, 'المساعد الذكي غير مُعدّ بعد.')}</p>`;
  else if (draft?.plan) inner = await reviewForm(req, project, draft);
  else if (draft?.questions) inner = questionsForm(req, project, draft);
  else inner = interviewForm(req, project, draft?.input);
  res.set('Cache-Control', 'no-store').send(page(req, 'مساعد التخطيط', `<section class="card plan-page"><h1>${text(req, 'مساعد التخطيط')}</h1><p class="mut">${esc(project.name)}</p>
    ${isFake() ? `<p class="form-alert">${text(req, 'وضع المعاينة: الردود تجريبية ثابتة وليست من ذكاء اصطناعي.')}</p>` : ''}${req.query.created ? `<p class="form-success" role="status">${text(req, 'تم إنشاء حسابك وفريقك. هذه خطة فكرتك كاملة: راجعها ثم اعتمدها، وبعدها ادعُ زملاءك من «فريقي».')}</p>` : ''}${alertBox(req, ERRORS[req.query.e])}${inner}</section>`));
});

// runs one provider call under the lock and the daily quota; returns an error code or null
async function guarded(req, project, work) {
  if (running.has(project.id)) return 'running';
  running.add(project.id);
  try {
    if (!(await takeQuota(project.id, req.user.id))) return 'quota';
    return (await work()) ? null : 'busy';
  } finally { running.delete(project.id); }
}
const done = (res, code) => res.redirect(code ? '/plan?e=' + code : '/plan');

router.post('/plan/start', needLogin, needCsrf, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  if (!aiReady() || !sameProject(req, project)) return done(res);
  const description = String(req.body.description || '').trim().slice(0, 2000);
  const weeks = P.whole(req.body.weeks, 2, 60, 0);
  if (description.length < 30 || !Number(req.body.weeks) || req.body.consent !== '1') return done(res, 'input');
  const draft = { input: { title: project.name, description, weeks, tech: P.line(req.body.tech, 300) }, questions: null, plan: null };
  await saveDraft(project.id, draft);
  done(res, await guarded(req, project, async () => {
    const reply = await P.askQuestions(draft.input, await teamLabels(project.team_id), req.lang);
    if (reply) await saveDraft(project.id, { ...draft, questions: reply.questions });
    return reply;
  }));
});

router.post('/plan/generate', needLogin, needCsrf, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  const draft = await loadDraft(project.id);
  if (!aiReady() || !sameProject(req, project) || !draft?.questions) return done(res);
  draft.input.answers = draft.questions.map((question, i) => ({ question, answer: String(req.body['answer_' + i] || '').trim().slice(0, 500) }));
  await saveDraft(project.id, draft);
  done(res, await guarded(req, project, async () => {
    const plan = await P.makePlan(draft.input, await teamLabels(project.team_id), req.lang);
    if (plan) await saveDraft(project.id, { ...draft, plan });
    return plan;
  }));
});

router.post('/plan/discard', needLogin, needCsrf, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  if (sameProject(req, project)) await db.prepare('DELETE FROM plan_drafts WHERE project_id=?').run(project.id);
  done(res);
});

router.post('/plan/approve', needLogin, needCsrf, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  const draft = await loadDraft(project.id);
  if (!sameProject(req, project) || !draft?.plan) return done(res);
  const plan = draft.plan;
  const memberIds = new Set((await teamLabels(project.team_id)).map((m) => m.id));
  const chosen = plan.tasks.map((task, index) => {
    if (req.body['keep_' + index] !== '1') return null;
    const owner = Number(req.body['owner_' + index]);
    return { index, task, title: P.line(req.body['title_' + index], 120) || task.title, phase: P.whole(req.body['phase_' + index], 1, plan.phases.length, task.phase), owner: memberIds.has(owner) ? owner : null };
  }).filter(Boolean);
  if (chosen.length < 4) return done(res, 'empty');

  const created = await db.tx(async (tx) => {
    // lock the project row, so two approvals at once cannot both insert the plan
    await tx.prepare('SELECT id FROM projects WHERE id=? FOR UPDATE').get(project.id);
    if (Number((await tx.prepare('SELECT COUNT(*) n FROM sections WHERE project_id=?').get(project.id)).n)) return false;
    const sectionIds = new Map();
    for (const [pos, c] of chosen.entries()) {
      const estimate = `${text(req, 'المدة التقديرية بالأيام')}: ${c.task.days}`;
      const row = await tx.prepare(`INSERT INTO sections(unit,pos,title,hint,owner_id,status,content,edit_mode,project_id)
        VALUES(?,?,?,?,?,'todo','',?,?) RETURNING id`).get(c.phase, pos, c.title, [c.task.description, estimate].filter(Boolean).join(' — '), c.owner, c.owner ? 'owner' : 'team', project.id);
      sectionIds.set(c.index, row.id);
    }
    for (const c of chosen) {
      for (const d of c.task.deps) {
        if (sectionIds.has(d.on)) await tx.prepare('INSERT INTO section_deps(section_id,depends_on_section_id,dependency_type) VALUES(?,?,?)').run(sectionIds.get(c.index), sectionIds.get(d.on), d.type);
      }
    }
    await tx.prepare('UPDATE projects SET unit_names=? WHERE id=?').run(JSON.stringify(plan.phases), project.id);
    await tx.prepare('DELETE FROM plan_drafts WHERE project_id=?').run(project.id);
    return true;
  });
  res.redirect(created ? '/flow' : '/plan?e=filled');
});

module.exports = router;

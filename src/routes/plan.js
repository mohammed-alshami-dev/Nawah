// The project assistant: idea -> questions -> the team (names and specialities) -> a plan built for that team
// -> the leader reviews it -> sections and dependencies. Nothing reaches the project until the leader approves,
// and there is no plan to approve until the team is described.
const express = require('express');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { text } = require('../i18n');
const { invalidateUsers } = require('../repo');
const { currentProject } = require('../projects');
const { canPlan, isEmptyProject } = require('../planning');
const { aiReady, isFake } = require('../ai');
const P = require('../planner');
const A = require('../accounts');
const M = require('../mail');
const { inviteOne } = require('./team');
const { esc, page, csrfField, noProjectPage } = require('../views');

const router = express.Router();
const limit = (name, fallback) => Number(process.env[name]) || fallback;
const MAX_ROWS = 6;
const ERRORS = {
  input: 'اكتب وصفًا لا يقل عن 30 حرفًا، وحدّد عدد الأسابيع، ووافق على التنبيه.',
  quota: 'بلغتم حد استخدام المساعد لهذا اليوم. حاولوا غدًا.',
  busy: 'المساعد مشغول الآن أو لم يُرجع ردًا صالحًا. بياناتك محفوظة، حاول بعد قليل.',
  running: 'يوجد طلب قيد المعالجة. انتظر قليلًا ثم حدّث الصفحة.',
  empty: 'اختر 4 مهام على الأقل قبل الاعتماد.',
  filled: 'المشروع يحتوي أقسامًا بالفعل.',
  roster: 'اختر تخصصك، واكتب لكل عضو تضيفه اسمه وتخصصه.',
  'roster-email': 'تحقق من البريد الإلكتروني، ولا تكرر البريد نفسه لعضوين.',
  team: 'أضف أعضاء الفريق وتخصصاتهم أولًا، فالخطة تُبنى عليها.',
};
const running = new Set(); // one generation per project at a time
const approving = new Map(); // project -> the approval in progress

// every call to a provider is counted first, so the shared free quota cannot be drained by one team
async function takeQuota(projectId, userId) {
  const since = Date.now() - 864e5;
  const n = async (where, ...params) => Number((await db.prepare(`SELECT COUNT(*) n FROM ai_usage WHERE created_at>? ${where}`).get(since, ...params)).n);
  if (await n("AND kind='plan' AND project_id=?", projectId) >= limit('AI_DAILY_PER_PROJECT', 8)) return false;
  if (await n("AND kind='plan' AND user_id=?", userId) >= limit('AI_DAILY_PER_USER', 12)) return false;
  if (await n('') >= limit('AI_DAILY_TOTAL', 300)) return false;
  await db.prepare('INSERT INTO ai_usage(project_id,user_id,created_at) VALUES(?,?,?)').run(projectId, userId, Date.now());
  return true;
}
// people are sent to the model only as M1, M2... with their speciality, never by name or email
const asMembers = (roster) => roster.map((r, i) => ({ id: i, label: 'M' + (i + 1), specialty: r.specialty }));
const activeMembers = (teamId) => db.prepare(`SELECT u.id,u.name,u.specialty FROM users u JOIN team_members tm ON tm.user_id=u.id
  WHERE tm.team_id=? AND u.active=1 AND tm.role<>'supervisor' ORDER BY CASE tm.role WHEN 'leader' THEN 0 ELSE 1 END, u.id`).all(teamId);
const loadDraft = async (projectId) => {
  const row = await db.prepare('SELECT input,questions,plan,roster FROM plan_drafts WHERE project_id=?').get(projectId);
  return row ? { input: JSON.parse(row.input), questions: JSON.parse(row.questions || 'null'), plan: JSON.parse(row.plan || 'null'), roster: JSON.parse(row.roster || 'null') } : null;
};
const saveDraft = (projectId, draft) => db.prepare(`INSERT INTO plan_drafts(project_id,input,questions,plan,roster,updated_at) VALUES(?,?,?,?,?,?)
  ON CONFLICT(project_id) DO UPDATE SET input=excluded.input, questions=excluded.questions, plan=excluded.plan, roster=excluded.roster, updated_at=excluded.updated_at`)
  .run(projectId, JSON.stringify(draft.input), JSON.stringify(draft.questions ?? null), JSON.stringify(draft.plan ?? null), JSON.stringify(draft.roster ?? null), Date.now());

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
const specialtyName = (req, key) => text(req, A.SPECIALTIES[key] || '');
const steps = (req, current) => `<ol class="plan-steps">${['الفكرة', 'أعضاء الفريق', 'مراجعة الخطة'].map((s, i) => `<li class="${i < current ? 'done' : i === current ? 'on' : ''}">${text(req, s)}</li>`).join('')}</ol>`;

// ---------- screens ----------
function interviewForm(req, project, input = {}) {
  return `${steps(req, 0)}<form method="post" action="/plan/start" ${busyAttr(req)}>${hidden(req, project)}
  <label>${text(req, 'صف فكرة مشروعكم: ما المشكلة، ومن المستخدمون، وما أهم الوظائف؟')}<textarea name="description" rows="7" minlength="30" maxlength="2000" required>${esc(input.description || '')}</textarea><span class="field-error" role="alert"></span></label>
  <label>${text(req, 'كم أسبوعًا لديكم حتى التسليم؟')}<input type="number" name="weeks" min="2" max="60" required value="${esc(input.weeks || '')}"><span class="field-error" role="alert"></span></label>
  <label>${text(req, 'تقنيات تعرفونها أو ترغبون بها (اختياري)')}<input name="tech" maxlength="300" value="${esc(input.tech || '')}"></label>
  <p class="hint">${text(req, 'يُرسل ما تكتبه وتخصصات الأعضاء (دون أسمائهم أو بريدهم) إلى خدمة ذكاء اصطناعي خارجية. في الخطط المجانية قد يراجع موظفو المزوّد النصوص، فلا تكتب أسماء أو بيانات شخصية أو أسرارًا.')}</p>
  <label class="r"><input type="checkbox" name="consent" value="1" required> ${text(req, 'فهمت وأوافق')}</label>
  <button class="btn auth-submit" type="submit">${text(req, 'متابعة')}</button></form>`;
}
function questionsForm(req, project, draft) {
  return `${steps(req, 0)}<form method="post" action="/plan/generate" class="auth-form">${hidden(req, project)}
  <p class="mut">${text(req, draft.questions.length ? 'أجب عمّا تستطيع، فالإجابات تحسّن الخطة.' : 'المعلومات كافية. انتقل إلى أعضاء الفريق.')}</p>
  ${draft.questions.map((q, i) => `<label>${esc(q)}<textarea name="answer_${i}" rows="2" maxlength="500">${esc(draft.input.answers?.[i]?.answer || '')}</textarea></label>`).join('')}
  <button class="btn auth-submit" type="submit">${text(req, 'التالي: أعضاء الفريق')}</button></form>${discardForm(req, project)}`;
}
// the leader first, then people already on the team, then free rows for those who have not joined yet
async function rosterRows(req, project, draft) {
  if (draft.roster) return draft.roster;
  return (await activeMembers(project.team_id)).map((u) => ({ userId: u.id, name: u.name, specialty: Object.hasOwn(A.SPECIALTIES, u.specialty) ? u.specialty : '', email: '' }));
}
function rosterForm(req, project, rows) {
  const all = [...rows];
  while (all.length < MAX_ROWS) all.push({ userId: null, name: '', specialty: '', email: '' });
  const select = (i, value) => `<select name="spec_${i}"><option value="">${text(req, 'اختر التخصص')}</option>${Object.keys(A.SPECIALTIES).map((k) => `<option value="${k}"${k === value ? ' selected' : ''}>${esc(specialtyName(req, k))}</option>`).join('')}</select>`;
  return `${steps(req, 1)}<form method="post" action="/plan/team" ${busyAttr(req)}>${hidden(req, project)}
  <p class="mut">${text(req, 'الخطة تُبنى على تخصصات الفريق وتوزَّع المهام عليها، فأضف كل الأعضاء الآن حتى من لم يسجّل بعد. البريد اختياري: من تكتب بريده نرسل له دعوة عند اعتماد الخطة، وتُسند إليه مهامه مباشرة.')}</p>
  <div class="roster">${all.map((r, i) => `<div class="roster-row${r.userId ? ' joined' : ''}">
    ${r.userId ? `<input type="hidden" name="uid_${i}" value="${r.userId}">` : ''}
    <label>${text(req, i === 0 ? 'أنت (قائد الفريق)' : 'اسم العضو')}<input name="name_${i}" maxlength="80" value="${esc(r.name)}"${r.userId ? ' readonly' : ''}></label>
    <label>${text(req, 'التخصص')}${select(i, r.specialty)}</label>
    ${r.userId ? `<p class="mut roster-note">${text(req, i === 0 ? 'قائد الفريق' : 'منضم إلى الفريق')}</p>` : `<label>${text(req, 'البريد (اختياري)')}<input type="email" name="email_${i}" maxlength="254" dir="ltr" value="${esc(r.email || '')}"></label>`}
  </div>`).join('')}</div>
  <p class="hint">${text(req, 'تعمل وحدك؟ اختر تخصصك واترك بقية الصفوف فارغة.')} ${text(req, 'أسماء الأعضاء وبريدهم لا تُرسل إلى الذكاء الاصطناعي، بل التخصصات فقط.')}</p>
  <button class="btn auth-submit" type="submit">${text(req, 'أنشئ الخطة لهذا الفريق')}</button></form>${discardForm(req, project)}`;
}
// the leader added nobody: ask once, in case teammates were forgotten. Nothing is checked; "alone" is a normal answer
const aloneForm = (req, project, specialty) => `${steps(req, 1)}<form method="post" action="/plan/team" ${busyAttr(req)}>${hidden(req, project)}
  <input type="hidden" name="spec_0" value="${specialty}"><input type="hidden" name="solo" value="1">
  <h2>${text(req, 'هل تعمل على المشروع وحدك؟')}</h2>
  <p class="mut">${text(req, 'لم تضف أحدًا غيرك. إن تابعت وحدك فستكون كل المهام باسمك، وتُبنى الخطة على ما يستطيع شخص واحد إنجازه. ويمكنك دعوة زملاء لاحقًا من صفحة «فريقي».')}</p>
  <button class="btn auth-submit" type="submit">${text(req, 'نعم، أعمل وحدي')}</button>
  <p><a class="btn ghost" href="/plan?team=edit&amp;spec=${specialty}">${text(req, 'سأضيف زملائي')}</a></p></form>`;
const FEASIBILITY_TEXT = { feasible: 'قابلة للتنفيذ', needs_scope: 'تحتاج إلى تضييق النطاق', hard: 'صعبة بالمدة والفريق الحاليين' };
function reviewForm(req, project, draft) {
  const { plan, roster } = draft;
  const list = (title, items) => items.length ? `<div class="plan-box"><b>${text(req, title)}</b><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
  const who = (r) => `${esc(r.name)} — ${esc(specialtyName(req, r.specialty))}`;
  return `${steps(req, 2)}<div class="plan-team"><b>${text(req, 'الفريق')}:</b> ${roster.map(who).join('، ')} <a class="link" href="/plan?team=edit">${text(req, 'تعديل الفريق')}</a></div>
  <div class="plan-summary"><span class="pill ${plan.feasibility === 'feasible' ? 'done' : 'review'}">${text(req, FEASIBILITY_TEXT[plan.feasibility])}</span>
    <span class="pill todo">${text(req, 'المدة التقديرية بالأسابيع')}: ${plan.weeks}</span><p>${esc(plan.summary)}</p>
    <div class="plan-boxes">${list('ما تحتاجون إليه', plan.requirements)}${list('المخاطر', plan.risks)}</div></div>
  <p class="hint">${text(req, 'هذا اقتراح من الذكاء الاصطناعي وقد يخطئ. راجع المهام وعدّلها قبل الاعتماد، ولن يُضاف شيء إلى المشروع قبل ذلك.')}</p>
  <form method="post" action="/plan/approve">${hidden(req, project)}
  <ol class="plan-tasks">${plan.tasks.map((t, i) => `<li class="plan-task">
    <label class="r"><input type="checkbox" name="keep_${i}" value="1" checked> ${text(req, 'تضمين المهمة')}</label>
    <label>${text(req, 'المهمة')}<input name="title_${i}" value="${esc(t.title)}" maxlength="120" required></label>
    ${t.description ? `<p class="mut">${esc(t.description)}</p>` : ''}
    <div class="plan-fields"><label>${text(req, 'المرحلة')}<select name="phase_${i}">${plan.phases.map((name, p) => `<option value="${p + 1}"${t.phase === p + 1 ? ' selected' : ''}>${p + 1}. ${esc(name)}</option>`).join('')}</select></label>
    <label>${text(req, 'المسؤول:')}<select name="owner_${i}"><option value="">${text(req, 'بدون مسؤول')}</option>${roster.map((r, m) => `<option value="${m}"${t.owner === m ? ' selected' : ''}>${who(r)}</option>`).join('')}</select></label></div>
    <p class="mut plan-meta">${text(req, 'المدة التقديرية بالأيام')}: ${t.days}${t.deps.length ? ` · ${text(req, 'يعتمد على:')} ${t.deps.map((d) => `${esc(plan.tasks[d.on].title)} (${text(req, d.type === 'mandatory' ? 'إلزامي' : 'مفيد')})`).join('، ')}` : ''}</p></li>`).join('')}</ol>
  <button class="btn" type="submit">${text(req, 'اعتماد الخطة')}</button></form>${discardForm(req, project)}`;
}

router.get('/plan', needLogin, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  const draft = await loadDraft(project.id);
  const spec = Object.hasOwn(A.SPECIALTIES, req.query.spec) ? req.query.spec : ''; // chosen just before the "alone?" question
  let inner;
  if (!aiReady()) inner = `<p class="form-alert">${text(req, 'المساعد الذكي غير مُعدّ بعد.')}</p>`;
  else if (draft && (draft.plan || draft.questions) && req.query.team === 'alone' && spec) inner = aloneForm(req, project, spec);
  else if (draft && (draft.plan || draft.questions) && (!draft.roster || !draft.plan || req.query.team === 'edit')) { // also when the AI failed after the team was saved
    const rows = await rosterRows(req, project, draft);
    if (spec && rows.length) rows[0] = { ...rows[0], specialty: spec };
    inner = rosterForm(req, project, rows);
  }
  else if (draft?.plan) inner = reviewForm(req, project, draft);
  else if (draft?.questions) inner = questionsForm(req, project, draft);
  else inner = interviewForm(req, project, draft?.input);
  // reaching the questions screen without answering it would skip them: show it until answers are sent
  if (aiReady() && draft?.questions && !draft.plan && !draft.input.answers) inner = questionsForm(req, project, draft);
  res.set('Cache-Control', 'no-store').send(page(req, 'مساعد التخطيط', `<section class="card plan-page"><h1>${text(req, 'مساعد التخطيط')}</h1><p class="mut">${esc(project.name)}</p>
    ${isFake() ? `<p class="form-alert">${text(req, 'وضع المعاينة: الردود تجريبية ثابتة وليست من ذكاء اصطناعي.')}</p>` : ''}${req.query.created ? `<p class="form-success" role="status">${text(req, 'تم إنشاء حسابك وفريقك. أضف أعضاء فريقك وتخصصاتهم، فتُبنى خطة فكرتك عليها لتراجعها وتعتمدها.')}</p>` : ''}${A.alertBox(req, ERRORS[req.query.e])}${inner}</section>`));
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
  const draft = { input: { title: project.name, description, weeks, tech: P.line(req.body.tech, 300) }, questions: null, plan: null, roster: null };
  await saveDraft(project.id, draft);
  done(res, await guarded(req, project, async () => {
    const reply = await P.askQuestions(draft.input, asMembers(await rosterRows(req, project, draft)), req.lang);
    if (reply) await saveDraft(project.id, { ...draft, questions: reply.questions });
    return reply;
  }));
});

// answers are saved, then the team is described: the plan is only generated for a known team
router.post('/plan/generate', needLogin, needCsrf, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  const draft = await loadDraft(project.id);
  if (!aiReady() || !sameProject(req, project) || !draft?.questions) return done(res);
  draft.input.answers = draft.questions.map((question, i) => ({ question, answer: String(req.body['answer_' + i] || '').trim().slice(0, 500) }));
  draft.roster = null;
  await saveDraft(project.id, draft);
  done(res);
});

router.post('/plan/team', needLogin, needCsrf, async (req, res) => {
  const project = await planningProject(req, res); if (!project) return;
  const draft = await loadDraft(project.id);
  if (!aiReady() || !sameProject(req, project) || !draft || !(draft.plan || draft.questions)) return done(res);
  const joined = new Map((await activeMembers(project.team_id)).map((u) => [u.id, u]));
  const roster = [], emails = new Set();
  for (let i = 0; i < MAX_ROWS; i++) {
    const uid = i === 0 ? req.user.id : Number(req.body['uid_' + i]) || null;
    const member = uid ? joined.get(uid) : null;
    const name = member ? member.name : A.cleanLabel(req.body['name_' + i]);
    const specialty = Object.hasOwn(A.SPECIALTIES, req.body['spec_' + i]) ? req.body['spec_' + i] : '';
    const rawEmail = String(req.body['email_' + i] || '').trim();
    if (!member && !name && !specialty && !rawEmail) continue; // an empty row
    if (uid && !member) continue; // someone who left the team meanwhile
    if (!name || !specialty) return done(res, 'roster');
    let email = '';
    if (!member && rawEmail) {
      email = A.normalizeEmail(rawEmail);
      if (!email || emails.has(email)) return done(res, 'roster-email');
      emails.add(email);
    }
    roster.push({ userId: member ? member.id : null, name, specialty, email });
  }
  if (roster[0]?.userId !== req.user.id) return done(res, 'roster');
  const solo = roster.length === 1;
  if (solo && joined.size > 1) return done(res, 'roster'); // someone joined meanwhile: the form now shows them
  if (solo && req.body.solo !== '1') return res.redirect('/plan?team=alone&spec=' + roster[0].specialty);
  draft.roster = roster;
  await saveDraft(project.id, draft);
  // the assessment plan (if any) was made for guessed specialities: build it again for the real team
  done(res, await guarded(req, project, async () => {
    const plan = await P.makePlan(draft.input, asMembers(roster), req.lang, { solo });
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
  if (!draft.roster) return done(res, 'team');
  const { plan, roster } = draft;
  const chosen = plan.tasks.map((task, index) => {
    if (req.body['keep_' + index] !== '1') return null;
    const raw = String(req.body['owner_' + index] ?? '');
    const slot = /^\d+$/.test(raw) && Number(raw) < roster.length ? Number(raw) : null;
    return { index, task, title: P.line(req.body['title_' + index], 120) || task.title, phase: P.whole(req.body['phase_' + index], 1, plan.phases.length, task.phase), slot };
  }).filter(Boolean);
  if (chosen.length < 4) return done(res, 'empty');

  // a double click sends the form twice: the second request waits for the first, so nobody is invited twice
  if (approving.has(project.id)) { await approving.get(project.id).catch(() => {}); return done(res); } // /plan leads to the approved plan
  const work = approvePlan(req, project, draft, chosen);
  approving.set(project.id, work);
  try { res.redirect((await work) ? '/flow' : '/plan?e=filled'); } finally { approving.delete(project.id); }
});

async function approvePlan(req, project, { input, plan, roster }, chosen) {
  if (!(await isEmptyProject(project.id))) return false;

  // members who have not joined: an email turns into an invitation (and a real account to own the tasks)
  const owners = [];
  const team = { id: project.team_id, name: project.team_name };
  for (const r of roster) {
    if (r.userId) { owners.push(r.userId); continue; }
    let id = null;
    if (r.email && M.mailReady()) {
      const result = await inviteOne(req, team, r.email, r.name);
      // someone with an account joins when they accept: until then the task only carries their name
      if (result === 'invited' || result === 'member') id = (await db.prepare('SELECT u.id FROM users u JOIN team_members tm ON tm.user_id=u.id AND tm.team_id=? WHERE lower(u.email)=?').get(team.id, r.email))?.id ?? null;
    }
    owners.push(id);
  }
  invalidateUsers();

  return db.tx(async (tx) => {
    // lock the project row, so two approvals at once cannot both insert the plan
    await tx.prepare('SELECT id FROM projects WHERE id=? FOR UPDATE').get(project.id);
    if (Number((await tx.prepare('SELECT COUNT(*) n FROM sections WHERE project_id=?').get(project.id)).n)) return false;
    const sectionIds = new Map();
    for (const [pos, c] of chosen.entries()) {
      const owner = c.slot === null ? null : owners[c.slot];
      // a task for someone without an account yet keeps the name and speciality it was planned for
      const planned = c.slot !== null && !owner ? roster[c.slot] : null;
      const estimate = `${text(req, 'المدة التقديرية بالأيام')}: ${c.task.days}`;
      const row = await tx.prepare(`INSERT INTO sections(unit,pos,title,hint,owner_id,status,content,edit_mode,project_id,planned_name,planned_specialty)
        VALUES(?,?,?,?,?,'todo','',?,?,?,?) RETURNING id`).get(c.phase, pos, c.title, [c.task.description, estimate].filter(Boolean).join(' — '), owner, owner ? 'owner' : 'team', project.id, planned?.name ?? null, planned?.specialty ?? null);
      sectionIds.set(c.index, row.id);
    }
    for (const c of chosen) {
      for (const d of c.task.deps) {
        if (sectionIds.has(d.on)) await tx.prepare('INSERT INTO section_deps(section_id,depends_on_section_id,dependency_type) VALUES(?,?,?)').run(sectionIds.get(c.index), sectionIds.get(d.on), d.type);
      }
    }
    await tx.prepare('UPDATE projects SET unit_names=?, brief=? WHERE id=?').run(JSON.stringify(plan.phases), JSON.stringify({ title: input?.title || '', description: input?.description || '', tech: input?.tech || '' }), project.id);
    await tx.prepare('DELETE FROM plan_drafts WHERE project_id=?').run(project.id);
    return true;
  });
}

module.exports = router;

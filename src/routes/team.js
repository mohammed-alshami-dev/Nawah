// "My team": the member list, and invitations by email (team leader or administrator only).
const express = require('express');
const bcrypt = require('bcryptjs');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { text, userName } = require('../i18n');
const { isAdmin } = require('../permissions');
const { invalidateUsers } = require('../repo');
const { currentProject } = require('../projects');
const A = require('../accounts');
const M = require('../mail');
const J = require('../membership');
const { deletionPlan } = require('../accountdelete');
const { notifyUser } = require('../notifications');
const { SECURE } = require('../config');
const { esc, page, csrfField, projectTabs, noProjectPage, avatar } = require('../views');

const router = express.Router();
const INVITE_MAILS_PER_TEAM_PER_DAY = 20;
const MAX_SUPERVISORS = 2;

const membership = (teamId, userId) => db.prepare('SELECT role FROM team_members WHERE team_id=? AND user_id=?').get(teamId, userId);
async function canInvite(user, teamId) {
  if (isAdmin(user)) return Boolean(await db.prepare('SELECT 1 AS ok FROM teams WHERE id=?').get(teamId));
  return (await membership(teamId, user.id))?.role === 'leader';
}
const members = (teamId) => db.prepare(`SELECT u.id,u.name,u.email,u.specialty,u.active,u.must_change_password,u.invited_team_id,tm.role AS team_role
  FROM users u JOIN team_members tm ON tm.user_id=u.id WHERE tm.team_id=? ORDER BY CASE tm.role WHEN 'leader' THEN 0 WHEN 'supervisor' THEN 2 ELSE 1 END, u.id`).all(teamId);
// the supervisor is not a student: never counted in the team size
const students = (list) => list.filter((u) => u.team_role !== 'supervisor');

const RESULTS = {
  invited: 'أُرسلت الدعوة', member: 'عضو في الفريق بالفعل', full: 'اكتمل عدد الفريق', limit: 'بلغ الفريق حد الدعوات اليومي',
  mail: 'تعذّر إرسال البريد', bad: 'بريد غير صالح', blocked: 'تعذّرت دعوة هذا البريد', supfull: 'للمشروع مشرفان بالفعل',
  declined: 'رفض هذه الدعوة مؤخرًا. يمكنك دعوته مجددًا بعد أسبوع من الرفض',
};
const flashes = new Map(); // one-time invitation results, kept server-side so addresses never travel in the URL

router.get('/team', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.send(noProjectPage(req));
  const teamId = project.team_id, manage = await canInvite(req.user, teamId);
  const list = await members(teamId);
  const waiting = manage ? await J.invitesOfTeam(teamId) : []; // invited, has an account, has not answered yet
  const results = flashes.get(req.user.id) || [];
  flashes.delete(req.user.id);
  const rows = list.map((u) => {
    const pending = Boolean(u.must_change_password);
    const own = manage && pending;
    return `<li class="member">${avatar(u.id, userName(req, u))}<div class="member-main"><strong>${pending ? esc(userName(req, u)) : `<a class="profile-link" href="/users/${u.id}">${esc(userName(req, u))}</a>`}</strong>
      <span class="mut">${[u.team_role === 'leader' ? text(req, 'قائد الفريق') : u.team_role === 'supervisor' ? text(req, 'مشرف المشروع') : '', u.team_role !== 'supervisor' && u.specialty ? text(req, A.SPECIALTIES[u.specialty] || '') : '', manage && u.email ? `<bdi dir="ltr">${esc(u.email)}</bdi>` : ''].filter(Boolean).join(' · ')}</span></div>
      <span class="pill ${pending ? 'todo' : 'done'}">${text(req, pending ? 'بانتظار الانضمام' : 'منضم')}</span>
      ${own ? `<div class="member-actions"><form method="post" action="/team/${teamId}/invites/${u.id}/resend">${csrfField(req)}<button class="link" type="submit">${text(req, 'إعادة إرسال الدعوة')}</button></form>
      <form method="post" action="/team/${teamId}/invites/${u.id}/cancel" data-confirm="${text(req, 'إلغاء هذه الدعوة؟')}">${csrfField(req)}<button class="link danger-link" type="submit">${text(req, 'إلغاء الدعوة')}</button></form></div>`
      : manage && !pending && u.team_role === 'member' && u.id !== req.user.id ? `<div class="member-actions"><form method="post" action="/team/${teamId}/members/${u.id}/remove" data-confirm="${text(req, 'إزالة هذا العضو من الفريق؟ تبقى مساهماته، وتعود مهامه إلى الفريق كله.')}">${csrfField(req)}<button class="link danger-link" type="submit">${text(req, 'إزالة')}</button></form></div>`
      : manage && !pending && u.team_role === 'supervisor' ? `<div class="member-actions"><form method="post" action="/team/${teamId}/supervisors/${u.id}/remove" data-confirm="${text(req, 'إزالة المشرف من المشروع؟')}">${csrfField(req)}<button class="link danger-link" type="submit">${text(req, 'إزالة')}</button></form></div>` : ''}</li>`;
  }).join('') + waiting.map((i) => `<li class="member">${avatar(0, i.email)}<div class="member-main"><strong><bdi dir="ltr">${esc(i.email)}</bdi></strong>
      <span class="mut">${[i.role === 'supervisor' ? text(req, 'مشرف المشروع') : '', i.planned_name ? esc(i.planned_name) : ''].filter(Boolean).join(' · ')}</span></div>
      <span class="pill todo">${text(req, 'بانتظار قبول الدعوة')}</span>
      <div class="member-actions"><form method="post" action="/team/${teamId}/pending/${i.id}/cancel" data-confirm="${text(req, 'إلغاء هذه الدعوة؟')}">${csrfField(req)}<button class="link danger-link" type="submit">${text(req, 'إلغاء الدعوة')}</button></form></div></li>`).join('');
  const invitedSupervisors = waiting.filter((i) => i.role === 'supervisor').length;
  const free = Math.max(0, A.maxTeamSize() - students(list).length - (waiting.length - invitedSupervisors));
  const supervisorCount = list.length - students(list).length + invitedSupervisors;
  // people the plan was made for who have not joined: inviting them hands over their tasks
  const invitedNames = new Set(waiting.map((i) => i.planned_name));
  const planned = manage ? (await db.prepare(`SELECT s.planned_name AS name, MAX(s.planned_specialty) AS specialty, COUNT(*) AS tasks FROM sections s JOIN projects p ON p.id=s.project_id
    WHERE p.team_id=? AND s.archived=0 AND s.owner_id IS NULL AND s.planned_name IS NOT NULL GROUP BY s.planned_name ORDER BY s.planned_name`).all(teamId)).filter((p) => !invitedNames.has(p.name)) : [];
  const plannedCard = !planned.length ? '' : `<section class="card"><h2>${text(req, 'أعضاء في الخطة لم ينضموا بعد')}</h2><p class="mut">${text(req, 'اكتب بريد كل عضو وأرسل له الدعوة: تنتقل إليه مهامه تلقائيًا.')}</p>
    <ul class="member-list">${planned.map((p) => `<li class="member">${avatar(0, p.name)}<div class="member-main"><strong>${esc(p.name)}</strong><span class="mut">${esc(text(req, A.SPECIALTIES[p.specialty] || ''))} · ${text(req, 'المهام')}: ${p.tasks}</span></div>
      ${M.mailReady() ? `<form method="post" action="/team/${teamId}/invite-planned" class="planned-invite">${csrfField(req)}<input type="hidden" name="name" value="${esc(p.name)}"><input type="email" name="email" required maxlength="254" dir="ltr" placeholder="name@example.com" aria-label="${text(req, 'البريد الإلكتروني')}"><button class="btn" type="submit">${text(req, 'دعوة')}</button></form>` : ''}</li>`).join('')}</ul></section>`;
  const invite = !manage ? '' : `<section class="card"><h2>${text(req, 'دعوة زملاء الفريق')}</h2>
    ${!M.mailReady() ? `<p class="form-alert">${text(req, 'إرسال البريد غير مُعدّ بعد، لذلك الدعوات متوقفة.')}</p>`
      : !free && !isAdmin(req.user) ? `<p class="mut">${text(req, 'اكتمل عدد الفريق')}</p>`
      : `<form method="post" action="/team/${teamId}/invite">${csrfField(req)}
      <label>${text(req, 'بريد كل زميل في سطر')}<textarea name="emails" rows="4" maxlength="1500" required dir="ltr" placeholder="name@example.com"></textarea></label>
      <p class="mut">${text(req, 'تصل كل زميل رسالة فيها رابط الدخول وكلمة مرور مؤقتة. ومن لديه حساب في نواة ينضم بعد أن يقبل الدعوة.')}</p>
      <button class="btn" type="submit">${text(req, 'إرسال الدعوات')}</button></form>`}</section>
    <section class="card supervisor-card"><h2>${text(req, 'مشرف المشروع')}</h2><p class="mut">${text(req, 'ادعُ الدكتور المشرف: يطّلع على كل الأقسام والملفات، ويعلّق، ويعتمد الأقسام أو يطلب تعديلات، ولا يعدّل شيئًا. لا يُحسب من عدد الفريق.')}</p>
    ${!M.mailReady() ? '' : supervisorCount >= MAX_SUPERVISORS ? `<p class="mut">${text(req, 'للمشروع مشرفان بالفعل')}</p>`
      : `<form method="post" action="/team/${teamId}/invite-supervisor" class="planned-invite">${csrfField(req)}<input type="email" name="email" required maxlength="254" dir="ltr" placeholder="name@university.edu" aria-label="${text(req, 'بريد المشرف')}"><button class="btn" type="submit">${text(req, 'دعوة المشرف')}</button></form>`}</section>`;
  const mine = list.find((u) => u.id === req.user.id);
  const leaving = mine ? (await deletionPlan(req.user.id)).find((t) => t.id === teamId) : null;
  const leaveCard = !leaving ? '' : `<section class="card leave-card" id="leave"><h2>${text(req, 'مغادرة الفريق')}</h2>${leaving.removed && leaving.role !== 'supervisor'
    ? `<p class="mut">${text(req, 'أنت العضو الوحيد في الفريق، فلا يمكنك مغادرته. لحذف الفريق ومشروعه احذف حسابك من «ملفي الشخصي».')}</p>`
    : `<p class="mut">${text(req, 'تبقى مساهماتك في المشروع، وتعود مهامك إلى الفريق كله، ولا ترى المشروع بعدها إلا بدعوة جديدة.')}${leaving.newLeader ? ` ${text(req, 'تنتقل القيادة إلى')} ${esc(leaving.newLeader.name)}.` : ''}</p>
    <form method="post" action="/team/${teamId}/leave" data-confirm="${text(req, 'مغادرة الفريق؟ لن ترى المشروع بعدها.')}">${csrfField(req)}<button class="btn danger-btn" type="submit">${text(req, 'مغادرة الفريق')}</button></form>`}</section>`;
  res.send(page(req, 'فريقي', `${req.query.joined ? `<p class="form-success" role="status">${text(req, 'انضممت إلى الفريق. أهلًا بك!')}</p>` : ''}${req.query.created ? `<p class="form-success" role="status">${text(req, 'تم تأكيد بريدك وإنشاء فريقك. ادعُ زملاءك الآن.')}</p>` : ''}
    ${results.length ? `<section class="card"><ul class="invite-results">${results.map((r) => `<li class="${r.code === 'invited' ? 'good' : 'bad'}"><bdi dir="ltr">${esc(r.email)}</bdi> — ${text(req, RESULTS[r.code])}</li>`).join('')}</ul></section>` : ''}
    ${projectTabs(req, project)}<div class="split"><div><section class="card"><h1>${esc(project.team_name)}</h1><p class="mut">${esc(project.name)} · ${students(list).length} ${text(req, 'أعضاء')}</p><ul class="member-list">${rows}</ul></section>${plannedCard}${leaveCard}</div>${invite ? `<div>${invite}</div>` : ''}</div>`));
});

// A fresh temporary password for an account that was invited but never joined. The email goes out first:
// if it fails, the previous temporary password keeps working. Signs the account out everywhere.
async function reissueInvite(user, inviter, teamName, role) {
  const password = A.tempPassword();
  if (!(await M.sendMail((role === 'supervisor' ? M.supervisorInviteMail : M.inviteMail)(user.email, inviter, teamName, password, A.TEMP_PASSWORD_DAYS)))) return false;
  await db.prepare('UPDATE users SET pass_hash=?,temp_expires_at=? WHERE id=?').run(await bcrypt.hash(password, 10), Date.now() + A.TEMP_PASSWORD_DAYS * 864e5, user.id);
  await db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
  return true;
}

// creates the account with a temporary password; it is removed again if the email cannot be sent
async function inviteOne(req, team, email, name = '', role = 'member') {
  const existing = await db.prepare('SELECT id,email,active,must_change_password FROM users WHERE lower(email)=?').get(email);
  // invited before but never joined (the email was missed, or the password expired): inviting again re-sends it
  const pending = Boolean(existing?.must_change_password);
  const joined = existing ? await membership(team.id, existing.id) : null;
  if (joined && !pending) return 'member';
  if (existing && !existing.active) return 'blocked';
  const asked = existing && !joined ? await db.prepare('SELECT id,role,declined_at FROM team_invites WHERE team_id=? AND user_id=?').get(team.id, existing.id) : null;
  if (asked?.declined_at && Date.now() - Number(asked.declined_at) < J.DECLINE_REST_DAYS * 864e5) return 'declined';
  const waits = Boolean(asked && !asked.declined_at); // already invited: their place is counted
  if (waits && name) await db.prepare('UPDATE team_invites SET planned_name=? WHERE id=?').run(name, asked.id);
  if (!joined && !(waits && asked.role === role)) {
    const current = await members(team.id), invited = await J.invitesOfTeam(team.id);
    const supervisors = current.length - students(current).length + invited.filter((i) => i.role === 'supervisor').length;
    const seats = students(current).length + invited.filter((i) => i.role !== 'supervisor').length;
    if (role === 'supervisor' && supervisors >= MAX_SUPERVISORS) return 'supfull';
    if (role !== 'supervisor' && !isAdmin(req.user) && seats >= A.maxTeamSize()) return 'full';
  }
  if (existing && !A.allow('reinvite:' + existing.id, 3, 3600e3)) return 'limit';
  const since = Date.now() - 24 * 3600e3;
  if (Number((await db.prepare('SELECT COUNT(*) n FROM invite_log WHERE team_id=? AND sent_at>?').get(team.id, since)).n) >= INVITE_MAILS_PER_TEAM_PER_DAY) return 'limit';
  await db.prepare('INSERT INTO invite_log(team_id,sent_at) VALUES(?,?)').run(team.id, Date.now());

  if (pending) { // the person never received a usable password: send a new one, keeping the role they were invited with
    if (!joined) await db.prepare('INSERT INTO team_members(team_id,user_id,role) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(team.id, existing.id, role);
    if (await reissueInvite(existing, req.user.name, team.name, joined ? joined.role : role)) return 'invited';
    if (!joined) await db.prepare('DELETE FROM team_members WHERE team_id=? AND user_id=?').run(team.id, existing.id);
    return 'mail';
  }
  if (existing) { // already has an account: they join only if they accept (the invitation also waits inside the site)
    await J.invite(team, existing.id, role, req.user.id, name);
    await M.sendMail((role === 'supervisor' ? M.supervisorJoinMail : M.joinMail)(email, req.user.name, team.name));
    return 'invited';
  }
  const password = A.tempPassword();
  let userId;
  try { userId = await db.tx(async (tx) => {
    const user = await tx.prepare(`INSERT INTO users(username,name,pass_hash,role,active,email,must_change_password,temp_expires_at,invited_team_id)
      VALUES(?,?,?,'member',1,?,1,?,?) RETURNING id`).get(A.newUsername(email), (A.cleanLabel(name) || email.split('@')[0]).slice(0, 80), await bcrypt.hash(password, 10), email, Date.now() + A.TEMP_PASSWORD_DAYS * 864e5, team.id);
    await tx.prepare('INSERT INTO team_members(team_id,user_id,role) VALUES(?,?,?)').run(team.id, user.id, role);
    return user.id;
  }); } catch (error) {
    // the same email was invited at the same moment (a double click, or another team)
    if (error.code !== '23505') throw error;
    const other = await db.prepare('SELECT id FROM users WHERE lower(email)=?').get(email);
    if (!other) throw error;
    return (await membership(team.id, other.id)) ? 'invited' : inviteOne(req, team, email, name, role);
  }
  const mail = role === 'supervisor' ? M.supervisorInviteMail : M.inviteMail;
  if (await M.sendMail(mail(email, req.user.name, team.name, password, A.TEMP_PASSWORD_DAYS))) return 'invited';
  await db.prepare('DELETE FROM users WHERE id=?').run(userId);
  return 'mail';
}

async function managedTeam(req, res) {
  const teamId = Number(req.params.teamId);
  if (!Number.isInteger(teamId) || !(await canInvite(req.user, teamId))) { res.status(403).send(page(req, 'غير مسموح', `<p class="form-alert">${text(req, 'دعوة الأعضاء لقائد الفريق فقط.')}</p>`)); return null; }
  return db.prepare('SELECT id,name FROM teams WHERE id=?').get(teamId);
}

router.post('/team/:teamId/invite-planned', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  const name = A.cleanLabel(req.body.name), email = A.normalizeEmail(req.body.email);
  if (!M.mailReady() || !name) return res.redirect('/team');
  if (!email) { flashes.set(req.user.id, [{ email: String(req.body.email || '').slice(0, 254), code: 'bad' }]); return res.redirect('/team'); }
  const code = await inviteOne(req, team, email, name);
  if (code === 'invited' || code === 'member') {
    const user = await db.prepare('SELECT id FROM users WHERE lower(email)=?').get(email);
    // someone with an account gets the tasks when they accept (membership.js)
    if (await membership(team.id, user.id)) await db.tx((tx) => J.handOverPlanned(tx, team.id, name, user.id));
  }
  invalidateUsers();
  flashes.set(req.user.id, [{ email, code }]);
  res.redirect('/team');
});

router.post('/team/:teamId/invite', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  if (!M.mailReady()) return res.redirect('/team');
  const raw = [...new Set(String(req.body.emails || '').split(/[\s,;،]+/).map((v) => v.trim().toLowerCase()).filter(Boolean))].slice(0, 10);
  const results = [];
  for (const value of raw) {
    const email = A.normalizeEmail(value);
    results.push({ email: value.slice(0, 254), code: email ? await inviteOne(req, team, email) : 'bad' });
  }
  invalidateUsers();
  flashes.set(req.user.id, results);
  res.redirect('/team');
});

// only people this team invited, and only while they have not joined yet (several teams may have invited the same person)
async function pendingInvite(team, userId) {
  return db.prepare(`SELECT u.id,u.email,tm.role FROM users u JOIN team_members tm ON tm.user_id=u.id AND tm.team_id=?
    WHERE u.id=? AND u.must_change_password=1`).get(team.id, userId);
}

// someone who was invited but never joined tries to sign up: instead of "you already have an account",
// they get a fresh temporary password for the team that invited them. Returns null for any other account.
async function reinviteOnSignup(email) {
  const user = await db.prepare(`SELECT u.id,u.email,t.name AS team,tm.role,
      (SELECT l.name FROM team_members lm JOIN users l ON l.id=lm.user_id WHERE lm.team_id=t.id AND lm.role='leader' ORDER BY l.id LIMIT 1) AS leader
    FROM users u JOIN team_members tm ON tm.user_id=u.id JOIN teams t ON t.id=tm.team_id
    WHERE lower(u.email)=? AND u.must_change_password=1 AND u.active=1 ORDER BY (tm.team_id=u.invited_team_id) DESC, tm.team_id LIMIT 1`).get(email);
  if (!user) return null;
  return reissueInvite(user, user.leader || 'نواة', user.team, user.role);
}

router.post('/team/:teamId/invites/:userId/resend', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  const invite = await pendingInvite(team, Number(req.params.userId));
  if (!invite || !M.mailReady()) return res.redirect('/team');
  let code = 'limit';
  if (A.allow('reinvite:' + invite.id, 3, 3600e3)) code = (await reissueInvite(invite, req.user.name, team.name, invite.role)) ? 'invited' : 'mail';
  flashes.set(req.user.id, [{ email: invite.email, code }]);
  res.redirect('/team');
});

router.post('/team/:teamId/invites/:userId/cancel', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  const invite = await pendingInvite(team, Number(req.params.userId));
  if (invite) {
    await db.tx(async (tx) => {
      await J.detach(tx, team.id, invite.id);
      // the never-used account goes away unless another team has also added it
      if (!(await tx.prepare('SELECT 1 AS ok FROM team_members WHERE user_id=?').get(invite.id))) {
        await tx.prepare('DELETE FROM sessions WHERE user_id=?').run(invite.id);
        await tx.prepare('DELETE FROM users WHERE id=?').run(invite.id);
      }
    });
    invalidateUsers();
  }
  res.redirect('/team');
});

router.post('/team/:teamId/invite-supervisor', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  if (!M.mailReady()) return res.redirect('/team');
  const email = A.normalizeEmail(req.body.email);
  flashes.set(req.user.id, [{ email: email || String(req.body.email || '').slice(0, 254), code: email ? await inviteOne(req, team, email, '', 'supervisor') : 'bad' }]);
  invalidateUsers();
  res.redirect('/team');
});

// a supervisor who has joined can be removed; their comments and reviews stay
router.post('/team/:teamId/supervisors/:userId/remove', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  const userId = Number(req.params.userId);
  if (Number.isInteger(userId) && (await membership(team.id, userId))?.role === 'supervisor') await db.tx((tx) => J.detach(tx, team.id, userId));
  invalidateUsers();
  res.redirect('/team');
});

// ---------- invitations I received ----------
router.get('/invitations', needLogin, async (req, res) => {
  const list = await J.invitesOfUser(req.user.id);
  const cards = list.map((i) => `<li class="member invitation"><div class="member-main"><strong>${esc(i.team)}</strong>
      <span class="mut">${[i.project ? esc(i.project) : '', i.inviter ? `${text(req, 'دعوة من')} ${esc(i.inviter)}` : '', text(req, i.role === 'supervisor' ? 'مشرف المشروع' : 'عضو في الفريق')].filter(Boolean).join(' · ')}</span></div>
      <div class="member-actions"><form method="post" action="/invitations/${i.id}/accept">${csrfField(req)}<button class="btn" type="submit">${text(req, 'قبول')}</button></form>
      <form method="post" action="/invitations/${i.id}/decline" data-confirm="${text(req, 'رفض هذه الدعوة؟')}">${csrfField(req)}<button class="btn ghost" type="submit">${text(req, 'رفض')}</button></form></div></li>`).join('');
  const note = { declined: ['form-success', 'تم رفض الدعوة.'], gone: ['form-alert', 'هذه الدعوة لم تعد متاحة.'], left: ['form-success', 'غادرت الفريق.'] }[req.query.m];
  res.send(page(req, 'الدعوات', `<section class="card narrow-page"><h1>${text(req, 'الدعوات')}</h1>${note ? `<p class="${note[0]}" role="status">${text(req, note[1])}</p>` : ''}
    ${cards ? `<p class="mut">${text(req, 'لا تنضم إلى أي فريق قبل أن تقبل. عند القبول يرى أعضاء الفريق اسمك وصورتك وملفك الشخصي.')}</p><ul class="member-list">${cards}</ul>` : `<p class="mut">${text(req, 'لا توجد دعوات بانتظارك.')}</p>`}</section>`));
});
router.post('/invitations/:id/accept', needLogin, needCsrf, async (req, res) => {
  const joined = await J.accept(Number(req.params.id), req.user.id);
  if (!joined) return res.redirect('/invitations?m=gone');
  invalidateUsers();
  // open the project just joined
  if (joined.projectId) res.setHeader('Set-Cookie', `project=${joined.projectId}; SameSite=Lax; Path=/; Max-Age=31536000${SECURE ? '; Secure' : ''}`);
  res.redirect('/team?joined=1');
});
router.post('/invitations/:id/decline', needLogin, needCsrf, async (req, res) => {
  res.redirect('/invitations?m=' + (await J.decline(Number(req.params.id), req.user.id) ? 'declined' : 'gone'));
});
router.post('/team/:teamId/pending/:inviteId/cancel', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  await J.cancel(team.id, Number(req.params.inviteId));
  res.redirect('/team');
});

// ---------- leaving, and removing a member ----------
router.post('/team/:teamId/leave', needLogin, needCsrf, async (req, res) => {
  const teamId = Number(req.params.teamId);
  const left = await db.tx(async (tx) => {
    // one change to a team at a time, so two people leaving together cannot both be "not the last one"
    if (!Number.isInteger(teamId) || !(await tx.prepare('SELECT id FROM teams WHERE id=? FOR UPDATE').get(teamId))) return false;
    const plan = (await deletionPlan(req.user.id, tx)).find((t) => t.id === teamId);
    if (!plan || (plan.removed && plan.role !== 'supervisor')) return false;
    await J.detach(tx, teamId, req.user.id);
    if (plan.newLeader) {
      await tx.prepare("UPDATE team_members SET role='leader' WHERE team_id=? AND user_id=?").run(teamId, plan.newLeader.id);
      await notifyUser(tx, { userId: plan.newLeader.id, actorId: req.user.id, type: 'made_leader', sectionId: null, data: { team: plan.name } });
    }
    await J.tellLeaders(tx, teamId, req.user.id, 'member_left');
    return true;
  });
  if (!left) return res.redirect('/team#leave');
  invalidateUsers();
  res.redirect('/invitations?m=left');
});
// the leader is never removed this way (they leave by themselves), nor someone who has not joined (that is "cancel")
router.post('/team/:teamId/members/:userId/remove', needLogin, needCsrf, async (req, res) => {
  const team = await managedTeam(req, res); if (!team) return;
  const userId = Number(req.params.userId);
  await db.tx(async (tx) => {
    const m = await tx.prepare("SELECT u.id FROM team_members tm JOIN users u ON u.id=tm.user_id WHERE tm.team_id=? AND u.id=? AND tm.role='member' AND u.must_change_password=0 FOR UPDATE OF tm").get(team.id, userId);
    if (!m || userId === req.user.id) return;
    await J.detach(tx, team.id, userId);
    await notifyUser(tx, { userId, actorId: req.user.id, type: 'member_removed', sectionId: null, data: { team: team.name } });
  });
  invalidateUsers();
  res.redirect('/team');
});

router.reinviteOnSignup = reinviteOnSignup; // sign-up re-sends a missed invitation
router.inviteOne = inviteOne; // the planning assistant invites the members it plans for
module.exports = router;

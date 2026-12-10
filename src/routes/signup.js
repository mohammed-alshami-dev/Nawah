// Public sign-up with email verification, and the forced first sign-in of invited members.
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { needLogin, needCsrf, cookies } = require('../auth');
const { db } = require('../db');
const { text } = require('../i18n');
const { invalidateUsers } = require('../repo');
const A = require('../accounts');
const M = require('../mail');
const { esc, page, csrfField } = require('../views');
const { leadFor } = require('./leads');
const turnstile = require('../turnstile');
// one address may be a whole campus: a high cap per hour, and past a softer one a quick human check (if configured)
const REGISTER_PER_IP_HOUR = () => Number(process.env.REGISTER_PER_IP_HOUR) || 300;
const REGISTER_CHALLENGE_AFTER = () => Number(process.env.REGISTER_CHALLENGE_AFTER) || 15;
const needsHuman = (req) => turnstile.enabled() && A.hits('register:' + req.ip) >= REGISTER_CHALLENGE_AFTER();
const { reinviteOnSignup } = require('./team');

const router = express.Router();
const CODE_TTL = 15 * 60e3, RESEND_WAIT = 60e3, MAX_CODE_TRIES = 5, MAILS_PER_ADDRESS_PER_HOUR = 5;
const brand = '<div class="login-brand"><img class="on-light" src="/static/nawah-logo.png" alt="نواة — Nawah" width="74" height="110"><img class="on-dark" src="/static/nawah-logo-dark.png" alt="نواة — Nawah" width="74" height="110"></div>';
// a registered address gets "you already have an account", except someone invited who never joined:
// they never had a password of their own, so they get the invitation again with a fresh temporary password
async function takenMail(email) {
  const resent = await reinviteOnSignup(email);
  return resent === null ? M.sendMail(M.existsMail(email)) : resent;
}
// What was typed in a form that was sent back with an error, so nobody types it again. Kept here for 15 minutes
// (never in the address bar or a cookie), and never the password.
const typed = new Map();
function keepTyped(key, values) {
  const now = Date.now();
  if (typed.size > 500) for (const [k, v] of typed) if (now > v.until) typed.delete(k);
  if (typed.size > 5000) typed.clear();
  typed.set(key, { values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v ?? '').slice(0, 254)])), until: now + 15 * 60e3 });
}
const typedFor = (key) => { const t = typed.get(key); return t && Date.now() < t.until ? t.values : {}; };
const card = (req, title, intro, inner) => page(req, title, `<div class="card narrow">${brand}<h1>${text(req, title)}</h1><p class="mut">${text(req, intro)}</p>${inner}</div>`);

// ---------- 1. sign-up form ----------
const REGISTER_ERRORS = {
  invalid: 'راجع البيانات: كل الحقول مطلوبة، ولا يُسمح بالروابط في الأسماء.', email: 'البريد الإلكتروني غير صالح.',
  short: 'كلمة المرور يجب أن تكون من 8 إلى 72 حرفًا.', match: 'كلمتا المرور غير متطابقتين.',
  slow: 'محاولات كثيرة. حاول لاحقًا.', mail: 'تعذّر إرسال رسالة التأكيد. حاول لاحقًا.',
  human: 'أكّد أنك لست برنامجًا آليًا ثم أرسل النموذج مرة أخرى.',
};
// No account without an idea: the visitor must first present it to the AI assessment on the landing page.
const needIdea = (req, res) => res.status(403).send(card(req, 'قيّم فكرتك أولًا', 'لا يمكن إنشاء حساب قبل عرض فكرة مشروعك على التقييم. التقييم مجاني ويستغرق ثوانٍ، وبعده يمكنك إنشاء حسابك مباشرة.',
  `<p><a class="btn auth-submit" href="/welcome#idea">${text(req, 'قيّم فكرتك الآن')}</a></p><p class="auth-switch">${text(req, 'لديك حساب؟')} <a href="/login">${text(req, 'تسجيل الدخول')}</a></p>`));
router.get('/register', async (req, res) => {
  if (req.user) return res.redirect('/');
  const lead = await leadFor(req);
  if (!lead) return needIdea(req, res);
  if (!M.mailReady()) return res.status(503).send(card(req, 'إنشاء حساب', 'التسجيل غير متاح حاليًا.', `<p><a class="link" href="/login">${text(req, 'تسجيل الدخول')}</a></p>`));
  const was = typedFor('lead:' + lead.id);
  res.set('Cache-Control', 'no-store').send(card(req, 'إنشاء حساب', 'تنشئ حسابك وفريقك، ثم تدعو زملاءك.', `${A.alertBox(req, REGISTER_ERRORS[req.query.e])}${req.query.e && was.email ? `<p class="mut">${text(req, 'احتفظنا بما كتبته. أعد كتابة كلمة السر فقط.')}</p>` : ''}
  <form class="auth-form" method="post" action="/register" data-loading-label="${text(req, 'جارٍ إرسال رمز التأكيد...')}">
  ${A.field(req, 'الاسم الكامل', `name="name" maxlength="80" required autocomplete="name" value="${esc(was.name || '')}"`)}
  ${A.field(req, 'البريد الإلكتروني', `type="email" name="email" maxlength="254" required autocomplete="email" dir="ltr" value="${esc(was.email || '')}"`)}
  ${A.specialtySelect(req, was.specialty)}
  ${A.field(req, 'اسم الفريق', `name="team" maxlength="80" required value="${esc(was.team || '')}"`)}
  <div class="idea-note"><span class="bulb"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z"/></svg></span><span><b>${text(req, 'فكرتك:')} ${esc(JSON.parse(lead.input).title)}</b>${text(req, 'ستجد خطتها الكاملة جاهزة للمراجعة بعد تأكيد بريدك.')}</span></div>
  ${A.passwordField(req, 'new-password', 'new', 'كلمة السر')}
  ${A.passwordField(req, 'confirm-password', 'confirm', 'تأكيد كلمة السر', { match: true })}
  <p class="mut password-hint">${text(req, 'إنشاء كلمة مرور قوية')}</p>
  ${needsHuman(req) ? turnstile.widget(req) : ''}
  <button class="btn auth-submit" type="submit">${text(req, 'إنشاء الحساب')}</button></form>
  <p class="auth-switch">${text(req, 'لديك حساب؟')} <a href="/login">${text(req, 'تسجيل الدخول')}</a></p>`));
});

router.post('/register', A.sameSite, async (req, res) => {
  const lead = await leadFor(req);
  if (!lead) return needIdea(req, res);
  if (!M.mailReady()) return res.redirect('/register');
  keepTyped('lead:' + lead.id, { name: req.body.name, email: req.body.email, specialty: req.body.specialty, team: req.body.team });
  const fail = (code) => res.redirect('/register?e=' + code);
  if (needsHuman(req) && !(await turnstile.verify(req.body['cf-turnstile-response'], req.ip))) return fail('human');
  if (!A.allow('register:' + req.ip, REGISTER_PER_IP_HOUR(), 3600e3)) return fail('slow');
  const name = A.cleanLabel(req.body.name), team = A.cleanLabel(req.body.team), project = JSON.parse(lead.input).title;
  const specialty = Object.hasOwn(A.SPECIALTIES, req.body.specialty) ? req.body.specialty : '';
  if (!name || !team || !project || !specialty) return fail('invalid');
  const email = A.normalizeEmail(req.body.email);
  if (!email) return fail('email');
  if (!A.allow('register-email:' + email, 5, 3600e3)) return fail('slow'); // the limit that matters is per person
  const password = String(req.body.new || '');
  const problem = A.passwordProblem(password, String(req.body.confirm || ''));
  if (problem) return fail(problem);

  const now = Date.now();
  await db.prepare('DELETE FROM pending_signups WHERE created_at<?').run(now - 24 * 3600e3);
  const recent = Number((await db.prepare('SELECT COALESCE(SUM(sends),0) n FROM pending_signups WHERE email=? AND created_at>?').get(email, now - 3600e3)).n);
  if (recent >= MAILS_PER_ADDRESS_PER_HOUR) return fail('slow');

  // An address that already has an account gets the same screen (so nobody can probe who is registered); only the email differs.
  const taken = Boolean(await db.prepare('SELECT 1 AS ok FROM users WHERE lower(email)=?').get(email));
  const token = crypto.randomBytes(24).toString('hex'), code = A.newCode();
  await db.prepare(`INSERT INTO pending_signups(token_hash,email,name,specialty,team_name,project_name,pass_hash,code_hash,expires_at,last_sent_at,created_at,sends,attempts,taken,lead_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,1,0,?,?)`).run(A.sha256(token), email, name, specialty, team, project, await bcrypt.hash(password, 10), A.sha256(token + code), now + CODE_TTL, now, now, taken ? 1 : 0, lead.id);
  const sent = taken ? await takenMail(email) : await M.sendMail(M.codeMail(email, name, code));
  if (!sent) {
    await db.prepare('DELETE FROM pending_signups WHERE token_hash=?').run(A.sha256(token));
    return fail('mail');
  }
  res.redirect('/verify?t=' + token);
});

// ---------- 2. email code ----------
const VERIFY_ERRORS = {
  code: 'الرمز غير صحيح.', expired: 'انتهت صلاحية الرمز. اطلب رمزًا جديدًا.', tries: 'تجاوزت عدد المحاولات. اطلب رمزًا جديدًا.',
  slow: 'محاولات كثيرة. حاول لاحقًا.', wait: 'انتظر دقيقة قبل طلب رمز جديد.', mail: 'تعذّر إرسال رسالة التأكيد. حاول لاحقًا.',
};
const tokenOf = (value) => (/^[a-f0-9]{48}$/.test(String(value || '')) ? String(value) : '');
const pendingFor = (token) => token ? db.prepare('SELECT * FROM pending_signups WHERE token_hash=?').get(A.sha256(token)) : null;

router.get('/verify', async (req, res) => {
  if (req.user) return res.redirect('/');
  const token = tokenOf(req.query.t), pending = await pendingFor(token);
  if (!pending) return res.redirect('/register');
  res.set('Cache-Control', 'no-store').send(card(req, 'تأكيد البريد الإلكتروني', 'أدخل الرمز المكوّن من 6 أرقام الذي أرسلناه إلى بريدك.', `<p class="verify-email" dir="ltr">${esc(pending.email)}</p>
  ${A.alertBox(req, VERIFY_ERRORS[req.query.e])}${req.query.sent ? `<p class="form-success" role="status">${text(req, 'أرسلنا رمزًا جديدًا.')}</p>` : ''}
  <form class="auth-form" method="post" action="/verify"><input type="hidden" name="t" value="${token}">
  ${A.field(req, 'رمز التأكيد', 'class="code-input" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code" dir="ltr"')}
  <button class="btn auth-submit" type="submit">${text(req, 'تأكيد الحساب')}</button></form>
  <form method="post" action="/verify/resend" class="auth-switch"><input type="hidden" name="t" value="${token}"><button class="link" type="submit">${text(req, 'إعادة إرسال الرمز')}</button></form>
  <p class="mut">${text(req, 'لم تصلك الرسالة؟ تحقق من مجلد الرسائل غير المرغوبة.')}</p>`));
});

router.post('/verify', A.sameSite, async (req, res) => {
  const token = tokenOf(req.body.t);
  const fail = (code) => res.redirect(`/verify?t=${token}&e=${code}`);
  if (!A.allow('verify:' + req.ip, 30, 10 * 60e3)) return fail('slow');
  const pending = await pendingFor(token);
  if (!pending) return res.redirect('/register');
  if (Date.now() > Number(pending.expires_at)) return fail('expired');
  // count the attempt first, atomically, so parallel guesses cannot get past the limit
  const counted = await db.prepare('UPDATE pending_signups SET attempts=attempts+1 WHERE token_hash=? AND attempts<?').run(pending.token_hash, MAX_CODE_TRIES);
  if (!counted.changes) return fail('tries');
  if (pending.taken || A.sha256(token + String(req.body.code || '').trim()) !== pending.code_hash) return fail('code');

  let userId = null;
  try {
    userId = await db.tx(async (tx) => {
      // deleting first makes the code single-use even if the form is sent twice
      if (!(await tx.prepare('DELETE FROM pending_signups WHERE token_hash=?').run(pending.token_hash)).changes) return null;
      const user = await tx.prepare(`INSERT INTO users(username,name,pass_hash,role,active,email,email_verified_at,specialty)
        VALUES(?,?,?,'member',1,?,?,?) RETURNING id`).get(A.newUsername(pending.email), pending.name, pending.pass_hash, pending.email, new Date().toISOString(), pending.specialty);
      // one assessment opens one account: lock it, and stop if it was used meanwhile
      const lead = pending.lead_id ? await tx.prepare("SELECT * FROM leads WHERE id=? AND status='assessed' FOR UPDATE").get(pending.lead_id) : null;
      if (!lead) throw new Error('assessment missing or already used');
      const team = await tx.prepare('INSERT INTO teams(name) VALUES(?) RETURNING id').get(pending.team_name);
      await tx.prepare("INSERT INTO team_members(team_id,user_id,role) VALUES(?,?,'leader')").run(team.id, user.id);
      const project = await tx.prepare('INSERT INTO projects(team_id,name) VALUES(?,?) RETURNING id').get(team.id, pending.project_name);
      // the full plan waits on /plan: the speciality slots were placeholders, so nobody owns a task yet.
      // An idea saved without an AI preview has no plan: /plan then opens the planner with the idea filled in.
      const input = JSON.parse(lead.input), plan = JSON.parse(lead.plan || 'null');
      if (plan) plan.tasks.forEach((t) => { t.owner = null; });
      await tx.prepare('INSERT INTO plan_drafts(project_id,input,questions,plan,updated_at) VALUES(?,?,NULL,?,?)')
        .run(project.id, JSON.stringify({ title: input.title, description: input.description, weeks: input.weeks, tech: input.tech }), JSON.stringify(plan), Date.now());
      await tx.prepare("UPDATE leads SET status='used',user_id=?,decided_at=? WHERE id=?").run(user.id, Date.now(), lead.id);
      await tx.prepare('DELETE FROM pending_signups WHERE email=?').run(pending.email);
      return user.id;
    });
  } catch (error) { console.error('Sign-up could not be completed:', error.message); }
  if (!userId) return res.redirect('/login');
  invalidateUsers();
  typed.delete('lead:' + pending.lead_id);
  await A.startSession(res, userId);
  res.append('Set-Cookie', 'lead=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.redirect('/plan?created=1');
});

router.post('/verify/resend', A.sameSite, async (req, res) => {
  const token = tokenOf(req.body.t);
  const fail = (code) => res.redirect(`/verify?t=${token}&e=${code}`);
  if (!A.allow('resend:' + req.ip, 10, 3600e3)) return fail('slow');
  const pending = await pendingFor(token);
  if (!pending) return res.redirect('/register');
  const now = Date.now();
  if (now - Number(pending.last_sent_at) < RESEND_WAIT) return fail('wait');
  const sentLately = Number((await db.prepare('SELECT COALESCE(SUM(sends),0) n FROM pending_signups WHERE email=? AND created_at>?').get(pending.email, now - 3600e3)).n);
  if (sentLately >= MAILS_PER_ADDRESS_PER_HOUR) return fail('slow');
  const code = A.newCode();
  await db.prepare('UPDATE pending_signups SET code_hash=?,expires_at=?,last_sent_at=?,sends=sends+1,attempts=0 WHERE token_hash=?')
    .run(A.sha256(token + code), now + CODE_TTL, now, pending.token_hash);
  if (!(pending.taken ? await takenMail(pending.email) : await M.sendMail(M.codeMail(pending.email, pending.name, code)))) return fail('mail');
  res.redirect(`/verify?t=${token}&sent=1`);
});

// ---------- 3. first sign-in of an invited member: the temporary password must be replaced ----------
const FIRST_ERRORS = {
  invalid: 'اكتب اسمك واختر تخصصك.', short: 'كلمة المرور يجب أن تكون من 8 إلى 72 حرفًا.', match: 'كلمتا المرور غير متطابقتين.',
  same: 'اختر كلمة مرور مختلفة عن الكلمة المؤقتة.',
};
// an invited supervisor is not a student: no speciality to choose
const invitedAsSupervisor = async (userId) => Boolean(await db.prepare(`SELECT 1 AS ok FROM users u JOIN team_members tm ON tm.user_id=u.id AND tm.team_id=u.invited_team_id
  WHERE u.id=? AND tm.role='supervisor'`).get(userId));
router.get('/first-login', needLogin, async (req, res) => {
  if (!req.user.mustChange) return res.redirect('/');
  const supervisor = await invitedAsSupervisor(req.user.id), was = typedFor('user:' + req.user.id);
  res.send(card(req, 'أكمل حسابك', 'غيّر كلمة المرور المؤقتة قبل المتابعة.', `${A.alertBox(req, FIRST_ERRORS[req.query.e])}
  <form class="auth-form" method="post" action="/first-login">${csrfField(req)}
  ${A.field(req, 'الاسم الكامل', `name="name" maxlength="80" required autocomplete="name" value="${esc(was.name || '')}"`)}
  ${supervisor ? '' : A.specialtySelect(req, was.specialty)}
  ${A.passwordField(req, 'new-password', 'new', 'كلمة السر الجديدة')}
  ${A.passwordField(req, 'confirm-password', 'confirm', 'تأكيد كلمة السر', { match: true })}
  <button class="btn auth-submit" type="submit">${text(req, 'حفظ والمتابعة')}</button></form>`));
});
router.post('/first-login', needLogin, needCsrf, async (req, res) => {
  if (!req.user.mustChange) return res.redirect('/');
  keepTyped('user:' + req.user.id, { name: req.body.name, specialty: req.body.specialty });
  const fail = (code) => res.redirect('/first-login?e=' + code);
  const name = A.cleanLabel(req.body.name), specialty = Object.hasOwn(A.SPECIALTIES, req.body.specialty) ? req.body.specialty : '';
  if (!name || (!specialty && !(await invitedAsSupervisor(req.user.id)))) return fail('invalid');
  const password = String(req.body.new || '');
  const problem = A.passwordProblem(password, String(req.body.confirm || ''));
  if (problem) return fail(problem);
  const user = await db.prepare('SELECT pass_hash FROM users WHERE id=?').get(req.user.id);
  if (await bcrypt.compare(password, user.pass_hash)) return fail('same');
  // reaching this point proves the person read the invitation, so the address is verified
  await db.prepare('UPDATE users SET name=?,specialty=?,pass_hash=?,must_change_password=0,temp_expires_at=NULL,invited_team_id=NULL,email_verified_at=? WHERE id=?')
    .run(name, specialty, await bcrypt.hash(password, 10), new Date().toISOString(), req.user.id);
  await db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(req.user.id, cookies(req).sid);
  invalidateUsers();
  typed.delete('user:' + req.user.id);
  res.redirect('/?welcome=1');
});

module.exports = router;

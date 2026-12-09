// "Forgot your password?": a one-time link by email, valid for an hour. The answer never reveals whether an
// address has an account. Setting a new password signs the account out everywhere.
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { text } = require('../i18n');
const A = require('../accounts');
const M = require('../mail');
const { page } = require('../views');

const router = express.Router();
const LINK_TTL = 60 * 60e3;
const brand = '<div class="login-brand"><img class="on-light" src="/static/nawah-logo.png" alt="نواة — Nawah" width="74" height="110"><img class="on-dark" src="/static/nawah-logo-dark.png" alt="نواة — Nawah" width="74" height="110"></div>';
const card = (req, title, intro, inner) => page(req, title, `<div class="card narrow">${brand}<h1>${text(req, title)}</h1><p class="mut">${text(req, intro)}</p>${inner}</div>`);
const back = (req) => `<p class="auth-switch"><a href="/login">${text(req, 'العودة إلى تسجيل الدخول')}</a></p>`;
const tokenOf = (raw) => (/^[a-f0-9]{64}$/.test(String(raw || '')) ? String(raw) : '');
const findReset = (token) => token ? db.prepare(`SELECT r.user_id,r.token_hash FROM password_resets r JOIN users u ON u.id=r.user_id
  WHERE r.token_hash=? AND r.expires_at>? AND u.active=1`).get(A.sha256(token), Date.now()) : null;

router.get('/forgot', (req, res) => {
  if (req.user) return res.redirect('/profile#password');
  if (req.query.sent) return res.send(card(req, 'تحقق من بريدك', 'إذا كان هذا البريد مسجّلًا في نواة، فقد أرسلنا إليه رابطًا لتعيين كلمة سر جديدة. الرابط صالح لمدة ساعة. لم تصلك الرسالة؟ تحقق من الرسائل غير المرغوب فيها.', back(req)));
  if (!M.mailReady()) return res.status(503).send(card(req, 'نسيت كلمة السر؟', 'استعادة كلمة السر غير متاحة حاليًا. تواصل مع قائد فريقك أو مدير الموقع.', back(req)));
  res.set('Cache-Control', 'no-store').send(card(req, 'نسيت كلمة السر؟', 'اكتب بريدك الإلكتروني وسنرسل لك رابطًا لتعيين كلمة سر جديدة.',
    `<form class="auth-form" method="post" action="/forgot" data-loading-label="${text(req, 'جارٍ الإرسال...')}">
    ${A.field(req, 'البريد الإلكتروني', 'type="email" name="email" maxlength="254" required autocomplete="email" dir="ltr"')}
    <button class="btn auth-submit" type="submit">${text(req, 'أرسل الرابط')}</button></form>${back(req)}`));
});

router.post('/forgot', A.sameSite, async (req, res) => {
  const done = () => res.redirect('/forgot?sent=1');
  const email = A.normalizeEmail(req.body.email);
  // the same answer whatever happens below, so nobody can probe which addresses have accounts
  if (!email || !M.mailReady() || !A.allow('forgot:' + req.ip, 10, 3600e3) || !A.allow('forgot:' + email, 3, 3600e3)) return done();
  // invited people who never joined have no password of their own yet: their leader re-sends the invitation
  const user = await db.prepare('SELECT id,name,email FROM users WHERE lower(email)=? AND active=1 AND must_change_password=0').get(email);
  if (!user) return done();
  const token = crypto.randomBytes(32).toString('hex'), now = Date.now();
  await db.prepare('DELETE FROM password_resets WHERE user_id=? OR expires_at<?').run(user.id, now);
  await db.prepare('INSERT INTO password_resets(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(A.sha256(token), user.id, now + LINK_TTL, now);
  if (!(await M.sendMail(M.resetMail(user.email, user.name, `${M.appUrl()}/reset?t=${token}`)))) await db.prepare('DELETE FROM password_resets WHERE user_id=?').run(user.id);
  done();
});

const ERRORS = { short: 'كلمة المرور يجب أن تكون من 8 إلى 72 حرفًا.', match: 'كلمتا المرور غير متطابقتين.' };
const expired = (req, res) => res.status(410).send(card(req, 'الرابط غير صالح', 'انتهت صلاحية هذا الرابط أو استُخدم من قبل. اطلب رابطًا جديدًا.',
  `<p><a class="btn auth-submit" href="/forgot">${text(req, 'اطلب رابطًا جديدًا')}</a></p>${back(req)}`));

router.get('/reset', async (req, res) => {
  const token = tokenOf(req.query.t);
  if (!(await findReset(token))) return expired(req, res);
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').send(card(req, 'كلمة سر جديدة', 'اختر كلمة سر جديدة لحسابك. ستخرج بعدها من كل أجهزتك.',
    `${A.alertBox(req, ERRORS[req.query.e])}<form class="auth-form" method="post" action="/reset" data-loading-label="${text(req, 'جارٍ الحفظ...')}"><input type="hidden" name="t" value="${token}">
    ${A.passwordField(req, 'new-password', 'new', 'كلمة السر الجديدة')}
    ${A.passwordField(req, 'confirm-password', 'confirm', 'تأكيد كلمة السر', { match: true })}
    <p class="mut password-hint">${text(req, 'إنشاء كلمة مرور قوية')}</p>
    <button class="btn auth-submit" type="submit">${text(req, 'حفظ كلمة السر')}</button></form>`));
});

router.post('/reset', A.sameSite, async (req, res) => {
  const token = tokenOf(req.body.t);
  const reset = await findReset(token);
  if (!reset) return expired(req, res);
  const password = String(req.body.new || '');
  const problem = A.passwordProblem(password, String(req.body.confirm || ''));
  if (problem) return res.redirect(`/reset?t=${token}&e=${problem}`);
  const hash = await bcrypt.hash(password, 10);
  await db.tx(async (tx) => {
    // deleting first makes the link single-use even if the form is sent twice
    if (!(await tx.prepare('DELETE FROM password_resets WHERE token_hash=?').run(reset.token_hash)).changes) return;
    await tx.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hash, reset.user_id);
    await tx.prepare('DELETE FROM password_resets WHERE user_id=?').run(reset.user_id);
    await tx.prepare('DELETE FROM sessions WHERE user_id=?').run(reset.user_id); // sign out every device
  });
  res.redirect('/login?reset=1');
});

module.exports = router;

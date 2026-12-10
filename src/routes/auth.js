const express = require('express');
const bcrypt = require('bcryptjs');
const { cookies, setCookie, needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { text } = require('../i18n');
const { alertBox, field, eyeButton, passwordField, sameSite, startSession } = require('../accounts');
const { invitesOfUser } = require('../membership');
const { page, csrfField } = require('../views');

const router = express.Router();

// ---------- auth ----------
const fails = new Map();
const DUMMY_HASH = bcrypt.hashSync('no-such-account', 10);
router.get('/login', async (req, res) => {
  if (req.user) return res.redirect('/');
  const ERRORS = { user: 'أدخل بريدك أو اسم المستخدم.', password: 'أدخل كلمة المرور.', invalid: 'البيانات غير صحيحة. تحقق من البريد وكلمة السر.', expired: 'انتهت صلاحية كلمة المرور المؤقتة. اطلب من قائد فريقك إعادة إرسال الدعوة.' };
  const error = req.query.b ? 'محاولات كثيرة، حاول بعد قليل' : ERRORS[req.query.e];
  const done = req.query.reset ? `<p class="form-success" role="status">${text(req, 'تم تعيين كلمة السر الجديدة. سجّل الدخول بها.')}</p>`
    : req.query.deleted ? `<p class="form-success" role="status">${text(req, 'تم حذف حسابك. شكرًا لاستخدامك نواة.')}</p>` : '';
  res.send(page(req, 'دخول', `<form class="card narrow auth-form" method="post" action="/login" data-loading-label="${text(req, 'جارٍ تسجيل الدخول...')}"><div class="login-brand"><img class="on-light" src="/static/nawah-logo.png" alt="نواة — Nawah" width="74" height="110"><img class="on-dark" src="/static/nawah-logo-dark.png" alt="نواة — Nawah" width="74" height="110"></div><h1>${text(req, 'أهلًا بكم 👋')}</h1><p class="mut">${text(req, 'أدخل بريدك الإلكتروني وكلمة السر.')}</p>${done}${alertBox(req, error)}
  ${field(req, 'البريد الإلكتروني أو اسم المستخدم', 'name="identifier" maxlength="254" required autocomplete="username" autocapitalize="none" spellcheck="false"')}
  ${passwordField(req, 'login-password', 'password', 'كلمة السر', { autocomplete: 'current-password', minlength: false })}
  <p class="forgot-link"><a href="/forgot">${text(req, 'نسيت كلمة السر؟')}</a></p>
  <button class="btn auth-submit" type="submit">${text(req, 'دخول')}</button>
  <p class="auth-switch">${text(req, 'ليس لديك حساب؟')} <a href="/register">${text(req, 'إنشاء حساب')}</a></p>
  <p class="auth-legal"><a href="/privacy">${text(req, 'الخصوصية وشروط الاستخدام')}</a></p></form>`));
});
router.post('/login', sameSite, async (req, res) => {
  const identifier = String(req.body.identifier || '').trim().slice(0, 254);
  if (!identifier) return res.redirect('/login?e=user');
  const key = req.ip + ':' + identifier.toLowerCase();
  const f = fails.get(key) || { n: 0, t: 0 };
  if (f.n >= 8 && Date.now() - f.t < 10 * 60e3) return res.redirect('/login?b=1');
  const password = String(req.body.password || '');
  if (!password) return res.redirect('/login?e=password');
  // email or username; accounts created before sign-up existed (no email) may still use their display name
  const lower = identifier.toLowerCase();
  const u = await db.prepare('SELECT * FROM users WHERE active=1 AND (lower(email)=? OR lower(username)=? OR (email IS NULL AND name=?)) ORDER BY id LIMIT 1').get(lower, lower, identifier);
  // always run one hash comparison, so the response time does not reveal whether the account exists
  const matches = await bcrypt.compare(password, u ? u.pass_hash : DUMMY_HASH);
  if (!u || !matches) {
    if (fails.size > 2000) for (const [k, v] of fails) if (Date.now() - v.t > 10 * 60e3) fails.delete(k); // keep the map small
    fails.set(key, { n: f.n + 1, t: Date.now() });
    return res.redirect('/login?e=invalid');
  }
  fails.delete(key);
  if (u.must_change_password && Date.now() > Number(u.temp_expires_at || 0)) return res.redirect('/login?e=expired');
  await startSession(res, u.id);
  if (u.must_change_password) return res.redirect('/first-login');
  if ((await invitesOfUser(u.id)).length) return res.redirect('/invitations'); // an invitation waits for an answer
  // someone who only supervises starts from the board of all their teams
  const roles = (await db.prepare('SELECT DISTINCT role FROM team_members WHERE user_id=?').all(u.id)).map((r) => r.role);
  res.redirect(u.role !== 'admin' && roles.length === 1 && roles[0] === 'supervisor' ? '/supervise' : '/?welcome=1');
});
router.post('/logout', needLogin, needCsrf, async (req, res) => {
  await db.prepare('DELETE FROM sessions WHERE id=?').run(cookies(req).sid);
  setCookie(res, '', 0); res.redirect('/login');
});
router.get('/password', needLogin, async (req, res) => {
  const currentError = req.query.e === 'old' ? text(req, 'كلمة المرور الحالية غير صحيحة.') : '';
  const newError = req.query.e === 'short' ? text(req, 'كلمة المرور الجديدة يجب أن تتكون من 8 أحرف على الأقل.') : '';
  const confirmError = req.query.e === 'match' ? text(req, 'كلمتا المرور الجديدتان غير متطابقتين.') : '';
  const success = req.query.ok ? `<p class="form-success" role="status">${text(req, 'تم تغيير كلمة السر')}</p>` : '';
  const passField = (id, name, label, error, autocomplete, match = false) => `<label class="${error ? 'has-error' : ''}">${label}<span class="password-control"><input id="${id}" type="password" name="${name}" required ${match || name === 'old' ? '' : 'minlength="8"'} autocomplete="${autocomplete}" ${match ? 'data-match-password="new"' : ''} aria-invalid="${Boolean(error)}" aria-describedby="${id}-error">${eyeButton(req, id)}</span><span class="field-error" id="${id}-error" role="alert">${error}</span></label>`;
  res.send(page(req, 'كلمة السر', `<form class="card narrow auth-form" method="post" action="/password" data-loading-label="${text(req, 'جارٍ حفظ كلمة المرور...')}"><h1>${text(req, 'تغيير كلمة السر')}</h1>${success}${csrfField(req)}
  ${passField('current-password', 'old', text(req, 'الحالية'), currentError, 'current-password')}
  ${passField('new-password', 'new', text(req, 'الجديدة'), newError, 'new-password')}
  ${passField('confirm-password', 'confirm', text(req, 'تأكيد كلمة المرور الجديدة'), confirmError, 'new-password', true)}
  <p class="mut password-hint">${text(req, 'إنشاء كلمة مرور قوية')}</p><button class="btn auth-submit" type="submit">${text(req, 'حفظ')}</button></form>`));
});
router.post('/password', needLogin, needCsrf, async (req, res) => {
  // the form lives on the profile page too; answer there
  const back = req.body.from === 'profile' ? (q) => res.redirect(`/profile?pw=${q}#password`) : (q) => res.redirect(`/password?${q === 'ok' ? 'ok=1' : 'e=' + q}`);
  const u = await db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  const nw = String(req.body.new || '');
  if (!(await bcrypt.compare(String(req.body.old || ''), u.pass_hash))) return back('old');
  if (nw.length < 8 || Buffer.byteLength(nw) > 72) return back('short');
  if (nw !== String(req.body.confirm || '')) return back('match');
  await db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(await bcrypt.hash(nw, 10), u.id);
  await db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(u.id, cookies(req).sid); // sign out every other device
  back('ok');
});

module.exports = router;

// Shared rules for accounts: validation, secrets, rate limits and sessions.
const crypto = require('crypto');
const { db } = require('./db');
const { setCookie } = require('./auth');
const { ADMIN_USERNAME } = require('./config');
const { text } = require('./i18n');
const { esc } = require('./views');

const SPECIALTIES = {
  frontend: 'برمجة الواجهات الأمامية', backend: 'برمجة الخلفية', mobile: 'تطبيقات الجوال', database: 'قواعد البيانات',
  design: 'تصميم الواجهات', analysis: 'التحليل والتوثيق', ai: 'الذكاء الاصطناعي', other: 'تخصص آخر',
};
const MIN_PASSWORD = 8, MAX_PASSWORD = 72; // bcrypt ignores anything after 72 bytes
const TEMP_PASSWORD_DAYS = 7;
const maxTeamSize = () => Number(process.env.MAX_TEAM_SIZE) || 6;

const normalizeEmail = (raw) => {
  const email = String(raw || '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>()[\]\\,;:"]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email) ? email : null;
};
// names end up inside emails sent to other people: no control characters and no links
const cleanLabel = (raw, max = 80) => {
  const value = String(raw || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
  // an email program turns "example.com" into a link too (names such as ASP.NET and Node.js stay allowed)
  return /:\/\/|www\.|[\p{L}\p{N}-]\.(com|org|info|xyz|top|link|site|online|shop|store|click|live|ly|tk|ru|cn)(?![\p{L}\p{N}])/iu.test(value) ? '' : value;
};
const passwordProblem = (password, confirm) => {
  if (password.length < MIN_PASSWORD || Buffer.byteLength(password) > MAX_PASSWORD) return 'short';
  return password === confirm ? null : 'match';
};

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
// easy to retype from an email: no 0/O, 1/l/I
function tempPassword(length = 12) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return Array.from({ length }, () => alphabet[crypto.randomInt(0, alphabet.length)]).join('');
}
// public sign-ups always get a random suffix, so nobody can claim the administrator's username
function newUsername(email) {
  const base = email.split('@')[0].replace(/[^a-z0-9._-]/g, '').slice(0, 20) || 'user';
  let name;
  do name = `${base}-${crypto.randomBytes(3).toString('hex')}`; while (name === ADMIN_USERNAME);
  return name;
}

// small in-memory fixed-window limiter (one server instance)
const windows = new Map();
function allow(key, max, windowMs) {
  const now = Date.now();
  if (windows.size > 5000) for (const [k, v] of windows) if (now > v.until) windows.delete(k);
  let w = windows.get(key);
  if (!w || now > w.until) { w = { n: 0, until: now + windowMs }; windows.set(key, w); }
  return ++w.n <= max;
}
const hits = (key) => { const w = windows.get(key); return w && Date.now() <= w.until ? w.n : 0; };

// forms used before signing in have no session token: refuse posts coming from another site
const sameSite = (req, res, next) => (req.get('sec-fetch-site') === 'cross-site' ? res.status(403).send('Forbidden') : next());

async function startSession(res, userId) {
  const sid = crypto.randomBytes(24).toString('hex');
  await db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(sid, userId, crypto.randomBytes(16).toString('hex'), Date.now());
  setCookie(res, sid, 14 * 86400);
}

// ---------- form pieces ----------
const alertBox = (req, message) => message ? `<p class="form-alert" role="alert">${text(req, message)}</p>` : '';
const field = (req, label, attrs) => `<label>${text(req, label)}<input ${attrs}><span class="field-error" role="alert"></span></label>`;
// the eye that shows or hides a password (app.js switches it; the label is for screen readers and the tooltip)
function eyeButton(req, id) {
  const show = text(req, 'أظهر كلمة المرور');
  return `<button class="password-toggle" type="button" data-password-toggle="${id}" data-show-label="${show}" data-hide-label="${text(req, 'أخفِ كلمة المرور')}" aria-label="${show}" title="${show}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M4 4l16 16"/></svg></button>`;
}
function passwordField(req, id, name, label, { autocomplete = 'new-password', minlength = true, match = false } = {}) {
  return `<label>${text(req, label)}<span class="password-control"><input id="${id}" type="password" name="${name}" required maxlength="${MAX_PASSWORD}"${minlength ? ` minlength="${MIN_PASSWORD}"` : ''} autocomplete="${autocomplete}"${match ? ' data-match-password="new"' : ''}>${eyeButton(req, id)}</span><span class="field-error" role="alert"></span></label>`;
}
const specialtySelect = (req, selected = '') => `<label>${text(req, 'تخصصك')}<select name="specialty" required><option value="">${text(req, 'اختر تخصصك')}</option>${Object.entries(SPECIALTIES).map(([key, label]) => `<option value="${key}"${key === selected ? ' selected' : ''}>${esc(text(req, label))}</option>`).join('')}</select><span class="field-error" role="alert"></span></label>`;

module.exports = {
  SPECIALTIES, TEMP_PASSWORD_DAYS, maxTeamSize, normalizeEmail, cleanLabel, passwordProblem, sha256, newCode, tempPassword,
  newUsername, allow, hits, sameSite, startSession, alertBox, field, eyeButton, passwordField, specialtySelect,
};

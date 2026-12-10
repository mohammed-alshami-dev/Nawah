const { SECURE, ADMIN_EMAILS } = require('./config');
const { db } = require('./db');
const { text } = require('./i18n');
const { isAdmin } = require('./permissions');
const { ready } = require('./seed');
const { page } = require('./views');

const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
const setCookie = (res, v, age) => res.setHeader('Set-Cookie', `sid=${v}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${SECURE ? '; Secure' : ''}`);
const sessionMiddleware = async (req, res, next) => {
  await ready;
  const cookie = cookies(req);
  req.lang = cookie.lang === 'en' ? 'en' : 'ar';
  const sid = cookie.sid;
  req.user = null;
  req.unread = 0;
  // these never need the user: skip the database round trip entirely
  if (req.path === '/theme.css' || req.path === '/sw.js' || req.path.startsWith('/.well-known/')) return next();
  if (sid) {
    // one round trip: session + user + unread count for the bell (the count is skipped on non-page requests)
    const withCount = req.method === 'GET' && !['/theme.css', '/sw.js', '/notifications/count'].includes(req.path);
    const row = await db.prepare(`SELECT s.csrf, u.id, u.name, u.role, u.must_change_password, u.email, u.email_verified_at,
      ${withCount ? '(SELECT COUNT(*) FROM notifications n WHERE n.user_id=u.id AND n.read_at IS NULL)' : '0'} AS unread,
      EXISTS(SELECT 1 FROM team_members m WHERE m.user_id=u.id AND m.role='supervisor') AS supervises
      FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.created_at>? AND u.active=1`).get(sid, Date.now() - 14 * 864e5);
    if (row) { req.user = { id: row.id, name: row.name, email: row.email || '', role: row.role, mustChange: Boolean(row.must_change_password), supervises: Boolean(row.supervises) }; req.csrf = row.csrf; req.unread = Number(row.unread); }
    // the owner's verified email (ADMIN_EMAIL) always has the admin role, even for an account made after the server started
    if (row && row.role !== 'admin' && row.email_verified_at && ADMIN_EMAILS.includes(String(row.email || '').toLowerCase())) {
      await db.prepare("UPDATE users SET role='admin' WHERE id=?").run(row.id);
      req.user.role = 'admin';
    }
  }
  // an invited member can do nothing until the temporary password has been replaced
  if (req.user?.mustChange && !['/first-login', '/logout', '/sw.js', '/theme.css'].includes(req.path) && !req.path.startsWith('/language/')) {
    return req.method === 'GET' ? res.redirect('/first-login') : res.status(403).send('Change your temporary password first.');
  }
  next();
};

const needLogin = (req, res, next) => req.user ? next() : res.redirect('/login');
const needAdmin = (req, res, next) => isAdmin(req.user) ? next() : res.status(403).send(page(req, 'غير مسموح', `<p class="form-alert">${text(req, 'لا تملك صلاحية فتح لوحة الإدارة.')}</p>`));
const sameToken = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  return require('crypto').timingSafeEqual(Buffer.from(a), Buffer.from(b));
};
const needCsrf = (req, res, next) => (req.body && sameToken(req.body._csrf, req.csrf)) ? next() : res.status(403).send(page(req, 'غير مسموح', `<p class="card">${text(req, 'انتهت صلاحية الصفحة. ارجع وحدّثها ثم حاول مجددًا.')}</p>`));

module.exports = { cookies, setCookie, needLogin, needAdmin, needCsrf, sessionMiddleware };

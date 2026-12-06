// Emails the site owner when the server hits an unexpected error, so a failure is noticed without reading the logs.
// Recipient: ALERT_EMAIL, otherwise the email of the admin account (ADMIN_USERNAME). Set ALERT_EMAIL=off to switch off.
// The message holds only where it happened and the error itself: never request bodies, cookies or user data.
// The same error is sent at most once an hour, and at most MAX_PER_DAY alerts go out a day.
const { sendMail, mailReady, appUrl } = require('./mail');

const REPEAT_MS = 60 * 60 * 1000;
const MAX_PER_DAY = 20;
const lastSent = new Map(); // error signature -> { at, skipped }
let day = '', sentToday = 0;
let adminEmail = null;

// called once the database is ready; the address is kept so alerts still work when the database is down
function setAdminEmail(email) { adminEmail = email || null; }

function recipient() {
  const configured = String(process.env.ALERT_EMAIL || '').trim();
  if (configured.toLowerCase() === 'off') return null;
  return configured || adminEmail;
}

// numbers and ids change from one occurrence to the next; drop them so repeats count as the same error
const signature = (where, error) => `${where}|${String(error?.message || error).replace(/\d+/g, '#').slice(0, 200)}`;

function clean(text, max) {
  return String(text ?? '').replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://…').slice(0, max);
}

// where: a short label such as "GET /sections/:id" or "unhandledRejection". Resolves to true when an email went out.
async function reportError(where, error) {
  try {
    const to = recipient();
    if (!to || !mailReady()) return false;
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== day) { day = today; sentToday = 0; }
    const key = signature(where, error);
    const seen = lastSent.get(key);
    if (seen && now - seen.at < REPEAT_MS) { seen.skipped += 1; return false; }
    if (sentToday >= MAX_PER_DAY) return false;
    sentToday += 1;
    const skipped = seen ? seen.skipped : 0;
    lastSent.set(key, { at: now, skipped: 0 });
    if (lastSent.size > 500) lastSent.delete(lastSent.keys().next().value);

    const message = clean(error?.message || error, 500);
    const stack = clean(String(error?.stack || '').split('\n').slice(1, 9).join('\n'), 2000);
    const text = [
      'حدث خطأ غير متوقع في خادم نواة.',
      '',
      `المكان: ${clean(where, 200)}`,
      `الخطأ: ${message}`,
      `الوقت: ${new Date(now).toISOString()}`,
      `الموقع: ${appUrl()}`,
      skipped ? `تكرر نفس الخطأ ${skipped} مرة خلال الساعة الماضية ولم تُرسل عنه رسائل.` : '',
      '',
      'لن تصلك رسالة عن نفس الخطأ قبل مرور ساعة. التفاصيل الكاملة في سجلات Render (Logs).',
      '',
      '---',
      `Unexpected error on the Nawah server at ${clean(where, 200)}: ${message}`,
      stack ? `\n${stack}` : '',
    ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n');
    return await sendMail({ to, subject: `تنبيه: خطأ في نواة — ${clean(where, 80)}`, text });
  } catch (e) {
    console.error('Alert not sent:', e.message);
    return false;
  }
}

// for tests
function resetAlerts() { lastSent.clear(); day = ''; sentToday = 0; }

module.exports = { reportError, setAdminEmail, resetAlerts };

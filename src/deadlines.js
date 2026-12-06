// Due dates of sections and the daily reminder emails.
// Dates are plain days (YYYY-MM-DD) in the team's time zone; "today" is always taken in that zone.
const { db } = require('./db');
const M = require('./mail');

const TZ = 'Asia/Jerusalem';
const REMIND_FROM_HOUR = 7; // no reminder emails before 07:00 local time
const SOON_DAYS = 2;        // the first reminder goes out two days before the due date

const localDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const localHour = (d = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(d));
const addDays = (day, n) => { const t = new Date(day + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const validDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
// overdue | today | soon (within 3 days) | later; null when there is no date or the section is complete
function dueState(s, today = localDay()) {
  if (!s.due_date || s.status === 'done') return null;
  if (s.due_date < today) return 'overdue';
  if (s.due_date === today) return 'today';
  return s.due_date <= addDays(today, 3) ? 'soon' : 'later';
}
const fmtDay = (day, lang = 'ar') => new Date(day + 'T12:00:00Z').toLocaleDateString(lang === 'en' ? 'en-GB' : 'ar-u-nu-latn', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

// One run for a given day: who gets reminded is decided per section, then each person gets ONE email listing
// everything that concerns them. Each (section, person, kind, due date) is reminded once, so repeated runs send nothing
// new, and moving the due date starts over. Returns the number of emails sent.
async function runReminders(today = localDay()) {
  const rows = await db.prepare(`SELECT s.id,s.title,s.due_date,s.owner_id,p.team_id,p.name AS project_name FROM sections s JOIN projects p ON p.id=s.project_id
    WHERE s.archived=0 AND p.archived=0 AND s.status<>'done' AND s.due_date IS NOT NULL AND s.due_date<=? ORDER BY s.due_date,s.id`).all(addDays(today, SOON_DAYS));
  const perUser = new Map();
  for (const s of rows) {
    const kind = s.due_date < today ? 'overdue' : s.due_date === today ? 'today' : 'soon';
    // the owner; a section without an owner belongs to every student of the team (never the supervisor)
    const people = s.owner_id
      ? await db.prepare('SELECT id,name,email FROM users WHERE id=? AND active=1').all(s.owner_id)
      : await db.prepare(`SELECT u.id,u.name,u.email FROM users u JOIN team_members tm ON tm.user_id=u.id
          WHERE tm.team_id=? AND tm.role<>'supervisor' AND u.active=1`).all(s.team_id);
    for (const u of people) {
      const fresh = await db.prepare(`INSERT INTO reminder_log(section_id,user_id,kind,due_date,sent_at) VALUES(?,?,?,?,?)
        ON CONFLICT DO NOTHING RETURNING section_id`).get(s.id, u.id, kind, s.due_date, Date.now());
      if (!fresh) continue;
      await db.prepare(`INSERT INTO notifications(user_id,type,section_id,actor_id,data,created_at) VALUES(?,'due',?,NULL,?,?)`)
        .run(u.id, s.id, JSON.stringify({ kind, due: s.due_date }), new Date().toISOString());
      if (!perUser.has(u.id)) perUser.set(u.id, { user: u, items: [] });
      perUser.get(u.id).items.push({ id: s.id, title: s.title, project: s.project_name, due: s.due_date, kind });
    }
  }
  let sent = 0;
  for (const { user, items } of perUser.values()) {
    if (user.email && await M.sendMail(M.dueMail(user.email, user.name, items, (day) => fmtDay(day, 'ar'), (day) => fmtDay(day, 'en')))) sent += 1;
  }
  return sent;
}

// called every half hour and when the server starts: runs at most once a day, from 07:00 local time
async function maybeRunReminders(now = new Date()) {
  if (localHour(now) < REMIND_FROM_HOUR) return false;
  const today = localDay(now);
  // claim today's run; a second server instance or a second call the same day gets no row back
  const claimed = await db.prepare(`INSERT INTO settings(key,value) VALUES('reminders_day',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value
    WHERE settings.value<>excluded.value RETURNING key`).get(today);
  if (!claimed) return false;
  await runReminders(today);
  return true;
}

module.exports = { TZ, localDay, addDays, validDay, dueState, fmtDay, runReminders, maybeRunReminders };

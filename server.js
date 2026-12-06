const { app } = require('./src/app');
const { computeFlow } = require('./src/flow');
const { ready } = require('./src/seed');
const { pool, db } = require('./src/db');
const { PORT, IS_MAIN, ADMIN_USERNAME, ADMIN_EMAILS } = require('./src/config');
const { reportError, setAdminEmail } = require('./src/alerts');
const { maybeRunReminders } = require('./src/deadlines');

if (IS_MAIN) {
  // errors outside a request: email the owner, then (for a crash) let Render restart the server
  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection:', reason?.message || reason);
    reportError('unhandledRejection', reason);
  });
  process.on('uncaughtException', (error) => {
    console.error('Uncaught exception:', error);
    const exit = () => process.exit(1);
    setTimeout(exit, 8000).unref();
    reportError('uncaughtException (the server restarted)', error).finally(exit);
  });
  ready.then(async () => {
    try {
      const admin = (await pool.query('SELECT email FROM users WHERE username=$1', [ADMIN_USERNAME])).rows[0];
      setAdminEmail(ADMIN_EMAILS[0] || admin?.email);
    } catch (e) { console.error('Admin email not loaded:', e.message); }
    const server = app.listen(PORT, () => console.log('TENDRO docs on :' + PORT));
    // sessions last 14 days; remove expired ones hourly so the table stays small
    const cleanup = () => Promise.all([
      db.prepare('DELETE FROM sessions WHERE created_at<?').run(Date.now() - 14 * 864e5),
      // read notifications are kept 30 days, any notification 180 days
      db.prepare('DELETE FROM notifications WHERE (read_at IS NOT NULL AND read_at<?) OR created_at<?').run(new Date(Date.now() - 30 * 864e5).toISOString(), new Date(Date.now() - 180 * 864e5).toISOString()),
    ]).catch((e) => { console.error('Cleanup failed:', e.message); reportError('hourly cleanup', e); });
    cleanup();
    setInterval(cleanup, 60 * 60 * 1000).unref();
    // due-date reminders: checked at start (a scheduled GitHub job wakes the server each morning) and every 30 minutes
    const remind = () => maybeRunReminders().catch((e) => { console.error('Reminders failed:', e.message); reportError('due-date reminders', e); });
    remind();
    setInterval(remind, 30 * 60 * 1000).unref();
    const stop = () => server.close(() => pool.end().finally(() => process.exit(0)));
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  });
}
module.exports = { app, computeFlow, ready, pool };

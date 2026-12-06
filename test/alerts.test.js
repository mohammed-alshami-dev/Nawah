// Error alerts reach the owner once per kind of error, never leak connection strings, and can be switched off.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');

const outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'nawah-alerts-'));
Object.assign(process.env, { MAIL_DEV_OUTBOX: outbox, APP_URL: 'https://example.test' });
delete process.env.ALERT_EMAIL;
const { reportError, setAdminEmail, resetAlerts } = require('../src/alerts');

const mails = () => fs.readdirSync(outbox).sort().map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8')));
const clear = () => { for (const f of fs.readdirSync(outbox)) fs.unlinkSync(path.join(outbox, f)); resetAlerts(); };

test('without ALERT_EMAIL or an admin email nothing is sent', async () => {
  clear(); setAdminEmail(null);
  assert.strictEqual(await reportError('GET /x', new Error('boom')), false);
  assert.strictEqual(mails().length, 0);
});

test('falls back to the admin email; ALERT_EMAIL wins when set', async () => {
  clear(); setAdminEmail('admin@example.test');
  assert.strictEqual(await reportError('GET /a', new Error('first')), true);
  process.env.ALERT_EMAIL = 'owner@example.test';
  assert.strictEqual(await reportError('GET /b', new Error('second')), true);
  delete process.env.ALERT_EMAIL;
  assert.deepStrictEqual(mails().map((m) => m.to), ['admin@example.test', 'owner@example.test']);
  assert.match(mails()[0].subject, /GET \/a/);
  assert.match(mails()[0].text, /first/);
});

test('the same error is sent once an hour, even when ids in the message differ', async () => {
  clear(); setAdminEmail('admin@example.test');
  assert.strictEqual(await reportError('GET /sections/:id', new Error('row 12 missing')), true);
  assert.strictEqual(await reportError('GET /sections/:id', new Error('row 13 missing')), false);
  assert.strictEqual(await reportError('GET /team', new Error('row 12 missing')), true);
  assert.strictEqual(mails().length, 2);
});

test('connection strings never appear in the email', async () => {
  clear(); setAdminEmail('admin@example.test');
  await reportError('startup', new Error('cannot reach postgresql://user:secret@host/db?sslmode=require'));
  const [mail] = mails();
  assert.doesNotMatch(mail.text, /secret/);
  assert.doesNotMatch(mail.text, /user:/);
});

test('ALERT_EMAIL=off switches alerts off', async () => {
  clear(); setAdminEmail('admin@example.test');
  process.env.ALERT_EMAIL = 'off';
  assert.strictEqual(await reportError('GET /x', new Error('boom')), false);
  delete process.env.ALERT_EMAIL;
  assert.strictEqual(mails().length, 0);
});

test('at most 20 alerts a day', async () => {
  clear(); setAdminEmail('admin@example.test');
  for (let i = 0; i < 25; i++) await reportError('GET /p' + 'abcdefghijklmnopqrstuvwxyz'[i], new Error('e'));
  assert.strictEqual(mails().length, 20);
});

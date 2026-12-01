// Account recovery, run by the owner on their own computer:  node scripts/reset-password.js
// Lists the accounts (never password data), then sets a new password typed here. Uses DATABASE_URL from .env,
// or asks for it. Signs that account out everywhere.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');

const envFile = path.join(__dirname, '..', '.env');
let url = process.env.DATABASE_URL || '';
if (!url && fs.existsSync(envFile)) {
  const m = fs.readFileSync(envFile, 'utf8').match(/^\s*DATABASE_URL\s*=\s*(.*?)\s*$/m);
  if (m) url = m[1].replace(/^(['"])(.*)\1$/, '$2');
}

let hidden = false;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const write = rl._writeToOutput.bind(rl);
rl._writeToOutput = (text) => { if (!hidden) write(text); };
const ask = (question, secret = false) => new Promise((resolve) => {
  rl.question(question, (answer) => { if (secret) { hidden = false; process.stdout.write('\n'); } resolve(answer.trim()); });
  hidden = secret;
});

(async () => {
  if (!url) url = await ask('Paste DATABASE_URL (from Render > Environment). It stays hidden: ', true);
  let host;
  try { host = new URL(url).host; } catch { throw new Error('That is not a valid database URL.'); }
  console.log(`\nDatabase server: ${host}`);
  console.log('Check that it is the same server as DATABASE_URL in Render.\n');
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT id,username,name,role,active FROM users ORDER BY id LIMIT 50');
    console.table(rows.map((u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: Boolean(u.active) })));
    const id = Number(await ask('Type the id of YOUR account: '));
    const user = rows.find((u) => u.id === id);
    if (!user) throw new Error('No account with that id.');
    const password = await ask('New password (8 to 72 characters, hidden): ', true);
    if (password.length < 8 || Buffer.byteLength(password) > 72) throw new Error('The password must be 8 to 72 characters.');
    if (password !== await ask('Type it again: ', true)) throw new Error('The two passwords do not match.');
    await client.query('UPDATE users SET pass_hash=$1 WHERE id=$2', [await bcrypt.hash(password, 10), id]);
    await client.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    console.log(`\nDone. Sign in with the username "${user.username}" and your new password.`);
  } finally { await client.end(); }
})().catch((error) => { console.error('\nStopped: ' + error.message); process.exitCode = 1; }).finally(() => rl.close());

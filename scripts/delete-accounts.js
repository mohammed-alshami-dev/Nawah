// Permanently removes test accounts, run by the owner on their own computer:  node scripts/delete-accounts.js
// Shows every account, asks which ones to delete, shows what disappears with them, and only acts after "DELETE".
// A team whose members are all being deleted is removed together with its projects and their content.
// Teams that keep at least one member keep all their content. Administrators cannot be deleted.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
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
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const all = async (sql, params) => (await db.query(sql, params)).rows;
    const users = await all(`SELECT u.id,u.username,u.name,u.email,u.role,
      COALESCE(string_agg(t.name, ', '), '-') AS teams FROM users u
      LEFT JOIN team_members tm ON tm.user_id=u.id LEFT JOIN teams t ON t.id=tm.team_id GROUP BY u.id ORDER BY u.id`);
    console.table(users.map((u) => ({ id: u.id, username: u.username, name: u.name, email: u.email || '-', role: u.role, teams: u.teams })));

    const typed = await ask('Ids to DELETE, separated by commas (empty = cancel): ');
    if (!typed) { console.log('Cancelled. Nothing was changed.'); return; }
    const ids = [...new Set(typed.split(/[\s,]+/).filter(Boolean).map(Number))];
    const chosen = ids.map((id) => users.find((u) => u.id === id));
    if (chosen.some((u) => !u)) throw new Error('One of those ids does not exist. Nothing was changed.');
    if (chosen.some((u) => u.role === 'admin')) throw new Error('Administrator accounts cannot be deleted. Nothing was changed.');

    // teams that will be left without any member
    const teams = await all(`SELECT t.id,t.name FROM teams t
      WHERE EXISTS (SELECT 1 FROM team_members m WHERE m.team_id=t.id AND m.user_id = ANY($1))
      AND NOT EXISTS (SELECT 1 FROM team_members m WHERE m.team_id=t.id AND NOT (m.user_id = ANY($1)))`, [ids]);
    const teamIds = teams.map((t) => t.id);
    const sectionIds = (await all('SELECT s.id FROM sections s JOIN projects p ON p.id=s.project_id WHERE p.team_id = ANY($1)', [teamIds])).map((r) => r.id);
    const comments = (await all('SELECT COUNT(*)::int n FROM comments WHERE section_id = ANY($1)', [sectionIds]))[0].n;

    console.log('\nThis will be removed PERMANENTLY:');
    for (const u of chosen) console.log(`  account  ${u.id}  ${u.name}  ${u.email || u.username}`);
    for (const t of teams) console.log(`  team     ${t.name} (with its projects)`);
    console.log(`  sections: ${sectionIds.length}, their comments: ${comments}`);
    console.log(`Accounts that stay: ${users.filter((u) => !ids.includes(u.id)).map((u) => u.name).join(', ')}\n`);
    if (await ask('Type DELETE to confirm: ') !== 'DELETE') { console.log('Cancelled. Nothing was changed.'); return; }

    await db.query('BEGIN');
    try {
      await db.query('DELETE FROM comments WHERE section_id = ANY($1)', [sectionIds]);
      await db.query('DELETE FROM sections WHERE id = ANY($1)', [sectionIds]); // dependencies, attachments and notifications follow
      await db.query('DELETE FROM teams WHERE id = ANY($1)', [teamIds]); // projects, drafts and memberships follow
      await db.query('UPDATE sections SET owner_id=NULL, edit_mode=\'team\' WHERE owner_id = ANY($1)', [ids]);
      await db.query('UPDATE sections SET editor_id=NULL WHERE editor_id = ANY($1)', [ids]);
      await db.query('DELETE FROM sessions WHERE user_id = ANY($1)', [ids]);
      await db.query('DELETE FROM pending_signups WHERE lower(email) IN (SELECT lower(email) FROM users WHERE id = ANY($1) AND email IS NOT NULL)', [ids]);
      await db.query('DELETE FROM users WHERE id = ANY($1)', [ids]);
      await db.query('COMMIT');
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    console.log(`Done. Deleted ${ids.length} account(s) and ${teams.length} team(s).`);
  } finally { await db.end(); }
})().catch((error) => { console.error('\nStopped: ' + error.message); process.exitCode = 1; }).finally(() => rl.close());

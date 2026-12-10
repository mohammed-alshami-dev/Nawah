const { Pool, types } = require('pg');
const { AsyncLocalStorage } = require('async_hooks');

types.setTypeParser(20, (v) => Number(v)); // COUNT(*) / BIGINT -> number

// ---------- database (PostgreSQL) ----------
// Same call shape as before (prepare(sql).get/all/run, exec), but every call is async.
// "?" placeholders are converted to $1, $2, ...
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX) || 5, idleTimeoutMillis: 30000 });
// per-request query timing (used only when SERVER_TIMING=1, see app.js)
const timing = new AsyncLocalStorage();
const stats = { connects: 0 };
pool.on('connect', () => { stats.connects++; });
const timed = async (fn) => {
  const st = timing.getStore();
  if (!st) return fn();
  const t = process.hrtime.bigint();
  try { return await fn(); } finally { st.n++; st.ms += Number(process.hrtime.bigint() - t) / 1e6; }
};
pool.on('error', (error) => console.error('Postgres pool error:', error.message));
const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
function dbApi(runner) {
  return {
    prepare(sql) {
      const text = toPg(sql);
      return {
        get: async (...params) => (await runner(text, params)).rows[0],
        all: async (...params) => (await runner(text, params)).rows,
        run: async (...params) => { const r = await runner(text, params); return { changes: r.rowCount, rows: r.rows }; },
      };
    },
    exec: (sql) => runner(sql, []),
  };
}
const db = dbApi((text, params) => timed(() => pool.query(text, params.length ? params : undefined)));
db.tx = async (fn) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(dbApi((text, params) => timed(() => client.query(text, params.length ? params : undefined))));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
    throw error;
  } finally { client.release(); }
};

async function initSchema() {
  await db.exec(`
CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, username TEXT UNIQUE, name TEXT, pass_hash TEXT, role TEXT DEFAULT 'member', active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user_id INTEGER, csrf TEXT, created_at BIGINT);
CREATE TABLE IF NOT EXISTS sections(
  id SERIAL PRIMARY KEY, unit INTEGER, pos INTEGER, title TEXT, hint TEXT DEFAULT '',
  owner_id INTEGER, status TEXT DEFAULT 'todo', content TEXT DEFAULT '',
  edit_mode TEXT DEFAULT 'owner', editor_id INTEGER, updated_at TEXT, updated_by INTEGER,
  content_ar TEXT DEFAULT '', content_en TEXT DEFAULT '', content_source_lang TEXT DEFAULT '', archived INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS comments(id SERIAL PRIMARY KEY, section_id INTEGER, user_id INTEGER, body TEXT, created_at TEXT,
  body_ar TEXT DEFAULT '', body_en TEXT DEFAULT '', source_lang TEXT DEFAULT '', client_request_id TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS section_deps(
  section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  depends_on_section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  dependency_type TEXT NOT NULL CHECK(dependency_type IN ('mandatory','helpful')),
  note_ar TEXT NOT NULL DEFAULT '', note_en TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(section_id, depends_on_section_id),
  CHECK(section_id <> depends_on_section_id));
CREATE TABLE IF NOT EXISTS teams(id SERIAL PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team_members(
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(team_id, user_id));
CREATE TABLE IF NOT EXISTS projects(
  id SERIAL PRIMARY KEY, team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name TEXT NOT NULL, archived INTEGER DEFAULT 0);
ALTER TABLE sections ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id);
CREATE INDEX IF NOT EXISTS sections_project ON sections(project_id, archived, unit, pos);
CREATE INDEX IF NOT EXISTS team_members_user ON team_members(user_id);
CREATE INDEX IF NOT EXISTS projects_team ON projects(team_id);
CREATE INDEX IF NOT EXISTS sections_active_order ON sections(archived, unit, pos);
CREATE INDEX IF NOT EXISTS sections_owner ON sections(owner_id);
CREATE INDEX IF NOT EXISTS comments_section ON comments(section_id, id);
CREATE INDEX IF NOT EXISTS section_deps_prereq ON section_deps(depends_on_section_id);
CREATE INDEX IF NOT EXISTS sessions_created ON sessions(created_at);
CREATE TABLE IF NOT EXISTS attachments(
  id SERIAL PRIMARY KEY, section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('file','link')),
  name TEXT NOT NULL, url TEXT, mime TEXT, size INTEGER NOT NULL DEFAULT 0, data BYTEA, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS attachments_section ON attachments(section_id, id);
CREATE TABLE IF NOT EXISTS notifications(
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL, section_id INTEGER REFERENCES sections(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  data TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, read_at TEXT);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id DESC);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(user_id) WHERE read_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS comments_client_request_id ON comments(client_request_id) WHERE client_request_id IS NOT NULL;
-- sign-up, email verification and team invitations (additive only: existing accounts are untouched)
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS specialty TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS temp_expires_at BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_team_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(lower(email)) WHERE email IS NOT NULL;
ALTER TABLE team_members ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member';
CREATE TABLE IF NOT EXISTS password_resets(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS pending_signups(
  token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, specialty TEXT NOT NULL,
  team_name TEXT NOT NULL, project_name TEXT NOT NULL, pass_hash TEXT NOT NULL, code_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL, last_sent_at BIGINT NOT NULL, created_at BIGINT NOT NULL,
  sends INTEGER NOT NULL DEFAULT 1, attempts INTEGER NOT NULL DEFAULT 0, taken INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS pending_signups_email ON pending_signups(email);
CREATE TABLE IF NOT EXISTS invite_log(id SERIAL PRIMARY KEY, team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE, sent_at BIGINT NOT NULL);
-- planning assistant: per-project phase names, the unapproved draft, and a usage log for the daily quota
ALTER TABLE projects ADD COLUMN IF NOT EXISTS unit_names TEXT;
CREATE TABLE IF NOT EXISTS plan_drafts(project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  input TEXT NOT NULL, questions TEXT, plan TEXT, updated_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_usage(id SERIAL PRIMARY KEY, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS ai_usage_time ON ai_usage(created_at);
-- landing page: anonymous idea assessments and the join requests that follow (the owner approves each one)
CREATE TABLE IF NOT EXISTS leads(id SERIAL PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, ip_hash TEXT NOT NULL, input TEXT NOT NULL, plan TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'assessed', name TEXT, email TEXT, phone TEXT, university TEXT, specialty TEXT,
  created_at BIGINT NOT NULL, requested_at BIGINT, decided_at BIGINT, user_id INTEGER);
CREATE INDEX IF NOT EXISTS leads_ip ON leads(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS leads_status ON leads(status, requested_at);
ALTER TABLE pending_signups ADD COLUMN IF NOT EXISTS lead_id INTEGER;
-- the team the plan is built for: names, specialities and optional emails (never sent to the AI)
ALTER TABLE plan_drafts ADD COLUMN IF NOT EXISTS roster TEXT;
-- a task planned for a member who has not joined yet: it moves to them when the leader invites them
ALTER TABLE sections ADD COLUMN IF NOT EXISTS planned_name TEXT;
ALTER TABLE sections ADD COLUMN IF NOT EXISTS planned_specialty TEXT;
-- the supervisor (team_members.role='supervisor') reads everything, comments, and approves or sends back a section
ALTER TABLE sections ADD COLUMN IF NOT EXISTS review_state TEXT;
ALTER TABLE sections ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sections ADD COLUMN IF NOT EXISTS reviewed_at TEXT;
-- due dates (a plain day, YYYY-MM-DD) set by the team leader, and the reminders already sent for them
ALTER TABLE sections ADD COLUMN IF NOT EXISTS due_date TEXT;
CREATE INDEX IF NOT EXISTS sections_due ON sections(due_date) WHERE due_date IS NOT NULL AND archived=0;
CREATE TABLE IF NOT EXISTS reminder_log(
  section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, due_date TEXT NOT NULL, sent_at BIGINT NOT NULL,
  PRIMARY KEY(section_id, user_id, kind, due_date));
-- version history: the text of a section after each saved change (kind 'edit' or 'restore')
CREATE TABLE IF NOT EXISTS section_versions(id SERIAL PRIMARY KEY,
  section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  content TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'edit', restored_from INTEGER);
CREATE INDEX IF NOT EXISTS section_versions_section ON section_versions(section_id, id DESC);
-- what an AI call was for (plan: the planning assistant; section: the writing assistant inside a section)
ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'plan';
-- the idea the plan was built from (title, description, technologies), kept for the writing assistant
ALTER TABLE projects ADD COLUMN IF NOT EXISTS brief TEXT;
-- profile page: a short bio and one public link; when the account was made (unknown for older accounts)
ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS link TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TEXT;
CREATE TABLE IF NOT EXISTS user_photos(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, data BYTEA NOT NULL, updated_at BIGINT NOT NULL);
-- an invitation to someone who already has an account: they join only when they accept it (see membership.js)
CREATE TABLE IF NOT EXISTS team_invites(id SERIAL PRIMARY KEY,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member', invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  planned_name TEXT, created_at BIGINT NOT NULL, declined_at BIGINT, UNIQUE(team_id, user_id));
CREATE INDEX IF NOT EXISTS team_invites_user ON team_invites(user_id);
-- the supervisor's grade and note for a phase (shared=0: only that supervisor sees it)
CREATE TABLE IF NOT EXISTS phase_reviews(
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, unit INTEGER NOT NULL,
  supervisor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score INTEGER CHECK(score BETWEEN 0 AND 100), note TEXT NOT NULL DEFAULT '', shared INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, unit, supervisor_id));
ALTER TABLE users ALTER COLUMN created_at SET DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
`);
}

module.exports = { pool, db, initSchema, timing, stats };

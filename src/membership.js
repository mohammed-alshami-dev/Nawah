// Joining and leaving a team.
// Someone who already has an account is never added without their consent: the leader's invitation waits in
// team_invites until they accept or decline it. (A person without an account gets a temporary password instead:
// signing in with it is their consent, see routes/team.js.)
const { db } = require('./db');
const { notifyUser } = require('./notifications');

const DECLINE_REST_DAYS = 7; // after "no", the same team cannot ask again for a while

const invitesOfTeam = (teamId, conn = db) => conn.prepare(`SELECT i.id,i.user_id,i.role,i.planned_name,u.email FROM team_invites i JOIN users u ON u.id=i.user_id
  WHERE i.team_id=? AND i.declined_at IS NULL AND u.active=1 AND NOT EXISTS(SELECT 1 FROM team_members tm WHERE tm.team_id=i.team_id AND tm.user_id=i.user_id) ORDER BY i.id`).all(teamId);
const invitesOfUser = (userId, conn = db) => conn.prepare(`SELECT i.id,i.role,t.name AS team,u.name AS inviter,
    (SELECT p.name FROM projects p WHERE p.team_id=t.id AND p.archived=0 ORDER BY p.id LIMIT 1) AS project
  FROM team_invites i JOIN teams t ON t.id=i.team_id LEFT JOIN users u ON u.id=i.invited_by
  WHERE i.user_id=? AND i.declined_at IS NULL AND NOT EXISTS(SELECT 1 FROM team_members tm WHERE tm.team_id=i.team_id AND tm.user_id=i.user_id) ORDER BY i.id`).all(userId);

const dropNotice = (conn, inviteId) => conn.prepare("DELETE FROM notifications WHERE type='team_invite' AND data LIKE ?").run(`{"invite":${Number(inviteId)},%`);
async function tellLeaders(conn, teamId, actorId, type) {
  const team = await conn.prepare('SELECT name FROM teams WHERE id=?').get(teamId);
  const leaders = await conn.prepare("SELECT user_id FROM team_members WHERE team_id=? AND role='leader'").all(teamId);
  for (const l of leaders) await notifyUser(conn, { userId: l.user_id, actorId, type, sectionId: null, data: { team: team.name } });
}

// the tasks planned under a name before its owner joined become theirs
async function handOverPlanned(conn, teamId, name, userId) {
  if (!name) return;
  const specialty = (await conn.prepare('SELECT MAX(planned_specialty) AS s FROM sections s JOIN projects p ON p.id=s.project_id WHERE p.team_id=? AND s.planned_name=?').get(teamId, name))?.s;
  await conn.prepare(`UPDATE sections SET owner_id=?, edit_mode='owner', planned_name=NULL, planned_specialty=NULL
    WHERE owner_id IS NULL AND planned_name=? AND project_id IN (SELECT id FROM projects WHERE team_id=?)`).run(userId, name, teamId);
  if (specialty) await conn.prepare("UPDATE users SET specialty=? WHERE id=? AND COALESCE(specialty,'')=''").run(specialty, userId);
}

// creates the invitation, or renews one that was already sent
async function invite(team, userId, role, inviterId, plannedName) {
  await db.tx(async (tx) => {
    const row = await tx.prepare(`INSERT INTO team_invites(team_id,user_id,role,invited_by,planned_name,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(team_id,user_id) DO UPDATE SET role=EXCLUDED.role, invited_by=EXCLUDED.invited_by, declined_at=NULL,
        planned_name=COALESCE(EXCLUDED.planned_name,team_invites.planned_name) RETURNING id`).get(team.id, userId, role, inviterId, plannedName || null, Date.now());
    await dropNotice(tx, row.id);
    await notifyUser(tx, { userId, actorId: inviterId, type: 'team_invite', sectionId: null, data: { invite: row.id, team: team.name, role } });
  });
}

// returns the team joined, or null when the invitation is not there any more
async function accept(inviteId, userId) {
  return db.tx(async (tx) => {
    const i = await tx.prepare('SELECT * FROM team_invites WHERE id=? AND user_id=? AND declined_at IS NULL FOR UPDATE').get(inviteId, userId);
    if (!i) return null;
    await tx.prepare('INSERT INTO team_members(team_id,user_id,role) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(i.team_id, userId, i.role);
    if (i.role !== 'supervisor') await handOverPlanned(tx, i.team_id, i.planned_name, userId);
    await tx.prepare('DELETE FROM team_invites WHERE id=?').run(i.id);
    await dropNotice(tx, i.id);
    await tellLeaders(tx, i.team_id, userId, 'invite_accepted');
    return { teamId: i.team_id, projectId: (await tx.prepare('SELECT id FROM projects WHERE team_id=? AND archived=0 ORDER BY id LIMIT 1').get(i.team_id))?.id };
  });
}
async function decline(inviteId, userId) {
  return db.tx(async (tx) => {
    const i = await tx.prepare('UPDATE team_invites SET declined_at=? WHERE id=? AND user_id=? AND declined_at IS NULL RETURNING id,team_id').get(Date.now(), inviteId, userId);
    if (!i) return false;
    await dropNotice(tx, i.id);
    await tellLeaders(tx, i.team_id, userId, 'invite_declined');
    return true;
  });
}
const cancel = (teamId, inviteId) => db.tx(async (tx) => {
  const i = await tx.prepare('DELETE FROM team_invites WHERE id=? AND team_id=? AND declined_at IS NULL RETURNING id').get(inviteId, teamId);
  if (i) await dropNotice(tx, i.id);
});

// what someone did stays in the project; the tasks they were responsible for go back to the whole team
async function detach(conn, teamId, userId) {
  const inTeam = 'project_id IN (SELECT id FROM projects WHERE team_id=?)';
  await conn.prepare(`UPDATE sections SET owner_id=NULL, edit_mode='team', editor_id=NULL WHERE owner_id=? AND ${inTeam}`).run(userId, teamId);
  await conn.prepare(`UPDATE sections SET editor_id=NULL, edit_mode=CASE WHEN edit_mode='person' THEN 'owner' ELSE edit_mode END WHERE editor_id=? AND ${inTeam}`).run(userId, teamId);
  await conn.prepare(`DELETE FROM notifications WHERE user_id=? AND section_id IN (SELECT id FROM sections WHERE ${inTeam})`).run(userId, teamId);
  // grades a supervisor kept private go with them
  await conn.prepare('DELETE FROM phase_reviews WHERE supervisor_id=? AND shared=0 AND project_id IN (SELECT id FROM projects WHERE team_id=?)').run(userId, teamId);
  await conn.prepare('DELETE FROM team_members WHERE team_id=? AND user_id=?').run(teamId, userId);
}

module.exports = { DECLINE_REST_DAYS, invitesOfTeam, invitesOfUser, tellLeaders, handOverPlanned, invite, accept, decline, cancel, detach };

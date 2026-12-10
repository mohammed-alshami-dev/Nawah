// Deleting an account (by its owner from "My profile", or by the site admin when someone asks by email).
// What the person wrote in a project shared with others stays there, under "Deleted account", as the privacy
// page says; everything that identifies them is removed. A team nobody else has joined goes completely.
const { db } = require('./db');
const { deletePhoto } = require('./photos');
const { invalidateUsers } = require('./repo');
const { detach } = require('./membership');

const DELETED_NAME = 'حساب محذوف';

// what deleting would do to each team, so the person can see it before confirming
async function deletionPlan(userId, conn = db) {
  const teams = await conn.prepare(`SELECT t.id,t.name,tm.role FROM team_members tm JOIN teams t ON t.id=tm.team_id WHERE tm.user_id=? ORDER BY t.id`).all(userId);
  for (const t of teams) {
    // people who joined and work on it (not supervisors, not invitations nobody accepted)
    t.others = await conn.prepare(`SELECT u.id,u.name,tm.role FROM team_members tm JOIN users u ON u.id=tm.user_id
      WHERE tm.team_id=? AND tm.user_id<>? AND tm.role<>'supervisor' AND u.active=1 AND u.must_change_password=0 ORDER BY u.id`).all(t.id, userId);
    t.removed = t.others.length === 0;
    t.newLeader = !t.removed && t.role === 'leader' && !t.others.some((o) => o.role === 'leader') ? t.others[0] : null;
  }
  return teams;
}

async function deleteAccount(userId) {
  const done = await db.tx(async (tx) => {
    const user = await tx.prepare('SELECT id,email,role FROM users WHERE id=? FOR UPDATE').get(userId);
    if (!user || user.role === 'admin') return false; // the site admin cannot remove themselves this way
    for (const t of await deletionPlan(userId, tx)) {
      if (t.removed) {
        const projects = (await tx.prepare('SELECT id FROM projects WHERE team_id=?').all(t.id)).map((p) => p.id);
        for (const p of projects) {
          // comments are not tied to sections by a foreign key; everything else under a section goes with it
          await tx.prepare('DELETE FROM comments WHERE section_id IN (SELECT id FROM sections WHERE project_id=?)').run(p);
          await tx.prepare('DELETE FROM sections WHERE project_id=?').run(p);
        }
        await tx.prepare('DELETE FROM teams WHERE id=?').run(t.id); // its projects, plan drafts, members and invitation log follow
      } else if (t.newLeader) {
        await tx.prepare("UPDATE team_members SET role='leader' WHERE team_id=? AND user_id=?").run(t.id, t.newLeader.id);
      }
    }
    for (const t of await tx.prepare('SELECT team_id FROM team_members WHERE user_id=?').all(userId)) await detach(tx, t.team_id, userId); // their tasks go back to the team
    await tx.prepare('DELETE FROM team_invites WHERE user_id=?').run(userId);
    await tx.prepare('UPDATE sections SET owner_id=NULL WHERE owner_id=?').run(userId); // anything left from teams they were no longer in
    await tx.prepare('UPDATE sections SET editor_id=NULL WHERE editor_id=?').run(userId);
    for (const table of ['sessions', 'password_resets', 'notifications', 'reminder_log']) await tx.prepare(`DELETE FROM ${table} WHERE user_id=?`).run(userId);
    if (user.email) await tx.prepare('DELETE FROM pending_signups WHERE lower(email)=?').run(String(user.email).toLowerCase());
    // the idea assessment that opened the account keeps the idea (for the team) but not who sent it
    await tx.prepare('UPDATE leads SET name=NULL,email=NULL,phone=NULL,university=NULL,user_id=NULL WHERE user_id=?').run(userId);
    await tx.prepare(`UPDATE users SET name=?, username=?, email=NULL, email_verified_at=NULL, bio=NULL, link=NULL, specialty='',
      pass_hash='!', active=0, must_change_password=0 WHERE id=?`).run(DELETED_NAME, 'deleted-' + userId, userId);
    return true;
  });
  if (!done) return false;
  await deletePhoto(userId);
  invalidateUsers();
  return true;
}

module.exports = { deleteAccount, deletionPlan, DELETED_NAME };

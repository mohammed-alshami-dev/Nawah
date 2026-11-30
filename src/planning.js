// Who may use the planning assistant, and when.
const { db } = require('./db');
const { isAdmin } = require('./permissions');

async function canPlan(user, teamId) {
  if (isAdmin(user)) return true;
  return (await db.prepare('SELECT role FROM team_members WHERE team_id=? AND user_id=?').get(teamId, user.id))?.role === 'leader';
}
// archived sections count too: a project that already had content is not "new"
const isEmptyProject = async (projectId) => Number((await db.prepare('SELECT COUNT(*) n FROM sections WHERE project_id=?').get(projectId)).n) === 0;

module.exports = { canPlan, isEmptyProject };

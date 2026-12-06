// Teams -> projects -> sections. A person sees the projects of the teams they belong to; admins see all projects.
// A team member's role is 'leader', 'member' or 'supervisor'. The supervisor (the course teacher) sees the whole
// project and comments, but never edits, owns or is assigned anything.
const { db } = require('./db');
const { cookies } = require('./auth');
const { isAdmin } = require('./permissions');

async function projectsFor(user) {
  if (isAdmin(user)) {
    return db.prepare('SELECT p.id,p.name,p.team_id,p.unit_names,t.name AS team_name, NULL AS team_role FROM projects p JOIN teams t ON t.id=p.team_id WHERE p.archived=0 ORDER BY p.id').all();
  }
  return db.prepare(`SELECT p.id,p.name,p.team_id,p.unit_names,t.name AS team_name, tm.role AS team_role FROM projects p JOIN teams t ON t.id=p.team_id
    JOIN team_members tm ON tm.team_id=p.team_id AND tm.user_id=? WHERE p.archived=0 ORDER BY p.id`).all(user.id);
}
// the project chosen with the switcher (cookie), or the first one the user may see
async function currentProject(req) {
  if (req.projectInfo !== undefined) return req.projectInfo;
  const list = await projectsFor(req.user);
  const wanted = Number(cookies(req).project);
  const project = list.find((p) => p.id === wanted) || list[0] || null;
  req.projectInfo = project ? { ...project, all: list } : { all: list, id: null };
  return req.projectInfo;
}
async function canViewProject(user, projectId) {
  if (!projectId) return false;
  if (isAdmin(user)) return true;
  return Boolean(await db.prepare(`SELECT 1 AS ok FROM projects p JOIN team_members tm ON tm.team_id=p.team_id
    WHERE p.id=? AND tm.user_id=? AND p.archived=0`).get(projectId, user.id));
}
// true when the person supervises this project (admins are never treated as supervisors)
async function isSupervisor(user, projectId) {
  if (!projectId || isAdmin(user)) return false;
  return (await db.prepare(`SELECT tm.role FROM projects p JOIN team_members tm ON tm.team_id=p.team_id
    WHERE p.id=? AND tm.user_id=?`).get(projectId, user.id))?.role === 'supervisor';
}
// the students of the project (supervisors left out): owners, editors and assignees come only from this list
async function projectMembers(projectId) {
  return db.prepare(`SELECT u.id,u.name,u.username,u.role,u.active FROM users u JOIN team_members tm ON tm.user_id=u.id
    JOIN projects p ON p.team_id=tm.team_id WHERE p.id=? AND tm.role<>'supervisor' ORDER BY u.id`).all(projectId);
}
async function isProjectMember(projectId, userId) {
  return Boolean(await db.prepare(`SELECT 1 AS ok FROM projects p JOIN team_members tm ON tm.team_id=p.team_id
    WHERE p.id=? AND tm.user_id=? AND tm.role<>'supervisor'`).get(projectId, userId));
}
module.exports = { projectsFor, currentProject, canViewProject, isSupervisor, projectMembers, isProjectMember };


const isAdmin = (u) => u?.role === 'admin';
// s.viewerIsSupervisor is set by the section routes: a supervisor reads and comments but never edits
const canEdit = (u, s) => isAdmin(u) || (!s.viewerIsSupervisor && (s.owner_id == null || u.id === s.owner_id || s.edit_mode === 'team' || (s.edit_mode === 'person' && s.editor_id === u.id)));
const canManage = (u, s) => isAdmin(u) || (!s.viewerIsSupervisor && (s.owner_id == null || u.id === s.owner_id));

module.exports = { isAdmin, canEdit, canManage };

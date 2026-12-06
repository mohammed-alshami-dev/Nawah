// @mentions in comments: "@Full Name" of anyone on the project's team (the supervisor included).
// The text keeps the plain name; mentions are found by matching team names, longest first, so "@Sara Ahmad" never
// also counts as "@Sara".
const { db } = require('./db');
const { esc } = require('./views');

const people = (projectId, conn = db) => conn.prepare(`SELECT u.id,u.name,u.email FROM projects p JOIN team_members tm ON tm.team_id=p.team_id
  JOIN users u ON u.id=tm.user_id AND u.active=1 WHERE p.id=? ORDER BY u.name`).all(projectId);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// one regex for the whole team: @ then one of the names, not followed by more of a word
function pattern(list) {
  const names = [...new Set(list.map((p) => String(p.name || '').trim()).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length);
  return names.length ? new RegExp(`@(${names.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'gu') : null;
}

// the ids of the people mentioned in a text
function mentionedIds(body, list) {
  const re = pattern(list);
  if (!re) return [];
  const byName = new Map(list.map((p) => [String(p.name).trim(), p.id]));
  return [...new Set([...String(body || '').matchAll(re)].map((m) => byName.get(m[1])).filter(Boolean))];
}

// escaped HTML with every mention highlighted (the mention of the reader stands out)
function renderMentions(body, list, viewerId) {
  const source = String(body || '');
  const re = pattern(list);
  if (!re) return esc(source);
  const byName = new Map(list.map((p) => [String(p.name).trim(), p.id]));
  let html = '', last = 0;
  for (const m of source.matchAll(re)) {
    html += esc(source.slice(last, m.index)) + `<span class="mention${byName.get(m[1]) === viewerId ? ' me' : ''}">@${esc(m[1])}</span>`;
    last = m.index + m[0].length;
  }
  return html + esc(source.slice(last));
}

module.exports = { people, mentionedIds, renderMentions };

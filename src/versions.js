// Version history per section: every saved change of a section's text is kept, so the team can see who changed what
// and bring an older text back. Saves by the same person a few minutes apart count as one version.
const MERGE_MS = 5 * 60 * 1000;
const KEEP = 100; // versions kept per section (the oldest are dropped)

// Call inside the transaction that saves new text. `before` is the section row as it was before the save.
async function recordVersion(tx, before, content, userId, { kind = 'edit', restoredFrom = null } = {}) {
  const now = new Date();
  const last = await tx.prepare('SELECT id,user_id,created_at,kind FROM section_versions WHERE section_id=? ORDER BY id DESC LIMIT 1').get(before.id);
  // the first time a section with text is changed, keep the text it had (it was written before history existed)
  if (!last && before.content && before.content !== content) {
    await tx.prepare("INSERT INTO section_versions(section_id,user_id,content,created_at,kind) VALUES(?,?,?,?,'edit')")
      .run(before.id, before.updated_by || before.owner_id || null, before.content, before.updated_at || now.toISOString());
  }
  if (last && kind === 'edit' && last.kind === 'edit' && last.user_id === userId && now - new Date(last.created_at) < MERGE_MS) {
    await tx.prepare('UPDATE section_versions SET content=?, created_at=? WHERE id=?').run(content, now.toISOString(), last.id);
  } else {
    await tx.prepare('INSERT INTO section_versions(section_id,user_id,content,created_at,kind,restored_from) VALUES(?,?,?,?,?,?)')
      .run(before.id, userId, content, now.toISOString(), kind, restoredFrom);
  }
  await tx.prepare(`DELETE FROM section_versions WHERE section_id=? AND id NOT IN
    (SELECT id FROM section_versions WHERE section_id=? ORDER BY id DESC LIMIT ${KEEP})`).run(before.id, before.id);
}

// Line by line differences between two texts: [{ op: '=', '+', '-', line }]. Very long texts fall back to "all removed, all added".
function diffLines(a, b) {
  const x = String(a || '').split(/\r?\n/), y = String(b || '').split(/\r?\n/);
  if (!a) return String(b || '') ? y.map((line) => ({ op: '+', line })) : [];
  if (!b) return x.map((line) => ({ op: '-', line }));
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let endX = x.length, endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) { endX--; endY--; }
  const head = x.slice(0, start).map((line) => ({ op: '=', line }));
  const tail = x.slice(endX).map((line) => ({ op: '=', line }));
  const mx = x.slice(start, endX), my = y.slice(start, endY);
  let middle;
  if (mx.length * my.length > 4_000_000) {
    middle = [...mx.map((line) => ({ op: '-', line })), ...my.map((line) => ({ op: '+', line }))];
  } else {
    // longest common subsequence table, filled from the end
    const n = mx.length, m = my.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = mx[i] === my[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    middle = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (mx[i] === my[j]) { middle.push({ op: '=', line: mx[i] }); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) middle.push({ op: '-', line: mx[i++] });
      else middle.push({ op: '+', line: my[j++] });
    }
    while (i < n) middle.push({ op: '-', line: mx[i++] });
    while (j < m) middle.push({ op: '+', line: my[j++] });
  }
  return [...head, ...middle, ...tail];
}

module.exports = { recordVersion, diffLines, MERGE_MS, KEEP };

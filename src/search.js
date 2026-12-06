// Search inside one project: sections (title, text, guidance), comments, and files / links.
// Arabic is matched loosely: hamza forms of alef, alef maqsura / ya, ta marbuta / ha, diacritics and tatweel
// are ignored on both sides, so "مقدمة" finds "مُقدِّمة" and "اهداف" finds "أهداف".
const { db } = require('./db');
const { esc } = require('./views');

const MARKS = /[ً-ٰٟـ]/g; // harakat, superscript alef, tatweel
const FOLD = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ة': 'ه', 'ؤ': 'و', 'ئ': 'ي' };
const foldChar = (c) => FOLD[c] || c;
const normalize = (s) => String(s || '').toLowerCase().replace(MARKS, '').replace(/[أإآٱىةؤئ]/g, foldChar);

// the same rules in SQL, applied to a column expression
const sqlNorm = (expr) => `translate(regexp_replace(lower(${expr}), '[ً-ٰٟـ]', '', 'g'), 'أإآٱىةؤئ', 'اااايهوي')`;
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

// the words to look for: up to 5, after normalising; null when the query is too short
function terms(q) {
  const words = normalize(String(q || '').slice(0, 100)).split(/\s+/).filter(Boolean);
  const unique = [...new Set(words)].slice(0, 5);
  return unique.join('').length >= 2 ? unique : null;
}
// "every word appears somewhere in expr"
const allTerms = (expr, words) => ({ sql: words.map(() => `${sqlNorm(expr)} LIKE ? ESCAPE '\\'`).join(' AND '), params: words.map((w) => `%${likeEscape(w)}%`) });

// the normalised text plus, for each of its characters, where it came from in the original
function mapped(s) {
  const source = String(s || '');
  let norm = '';
  const at = [];
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (/[ً-ٰٟـ]/.test(c)) continue;
    const f = foldChar(c.toLowerCase());
    for (const ch of f) { norm += ch; at.push(i); }
  }
  return { norm, at };
}

// a short piece of text around the first match, escaped, with every match wrapped in <mark>
function snippet(text, words, size = 220) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return '';
  const { norm, at } = mapped(source);
  const ranges = [];
  for (const w of words) {
    let from = 0, i;
    while ((i = norm.indexOf(w, from)) !== -1) {
      let end = at[i + w.length - 1] + 1;
      while (end < source.length && /[ً-ٰٟـ]/.test(source[end])) end++; // keep the word's trailing marks inside the highlight
      ranges.push([at[i], end]); from = i + w.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]); }
  const first = merged[0]?.[0] ?? 0;
  let start = Math.max(0, first - Math.floor(size / 3));
  if (start > 0) { const space = source.indexOf(' ', start); if (space !== -1 && space < first) start = space + 1; }
  let end = Math.min(source.length, start + size);
  if (end < source.length) { const space = source.lastIndexOf(' ', end); if (space > first) end = space; }
  let html = start > 0 ? '… ' : '', pos = start;
  for (const [a, b] of merged) {
    if (b <= start || a >= end) continue;
    const s = Math.max(a, start), e = Math.min(b, end);
    html += esc(source.slice(pos, s)) + `<mark>${esc(source.slice(s, e))}</mark>`;
    pos = e;
  }
  return html + esc(source.slice(pos, end)) + (end < source.length ? ' …' : '');
}
const has = (text, words) => { const n = normalize(text); return words.some((w) => n.includes(w)); };

async function search(projectId, words) {
  const sec = allTerms("s.title || ' ' || coalesce(s.content,'') || ' ' || coalesce(s.content_ar,'') || ' ' || coalesce(s.content_en,'') || ' ' || coalesce(s.hint,'')", words);
  const sections = await db.prepare(`SELECT s.id,s.unit,s.pos,s.title,s.content,s.content_ar,s.content_en,s.hint,s.status,s.owner_id FROM sections s
    WHERE s.project_id=? AND s.archived=0 AND ${sec.sql} ORDER BY s.unit,s.pos LIMIT 60`).all(projectId, ...sec.params);
  const com = allTerms("coalesce(c.body,'') || ' ' || coalesce(c.body_ar,'') || ' ' || coalesce(c.body_en,'')", words);
  const comments = await db.prepare(`SELECT c.id,c.body,c.body_ar,c.body_en,c.user_id,c.created_at,s.id section_id,s.title FROM comments c JOIN sections s ON s.id=c.section_id
    WHERE s.project_id=? AND s.archived=0 AND ${com.sql} ORDER BY c.id DESC LIMIT 40`).all(projectId, ...com.params);
  const att = allTerms("coalesce(a.name,'') || ' ' || coalesce(a.url,'')", words);
  const files = await db.prepare(`SELECT a.id,a.kind,a.name,a.url,a.user_id,a.created_at,s.id section_id,s.title FROM attachments a JOIN sections s ON s.id=a.section_id
    WHERE s.project_id=? AND s.archived=0 AND ${att.sql} ORDER BY a.id DESC LIMIT 30`).all(projectId, ...att.params);
  // sections whose title matches come first
  sections.sort((a, b) => Number(has(b.title, words)) - Number(has(a.title, words)));
  return { sections, comments, files };
}

module.exports = { normalize, terms, snippet, has, search };

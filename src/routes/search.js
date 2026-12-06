// "Search": everything written in the current project — sections, comments, files and links.
const express = require('express');
const { needLogin } = require('../auth');
const { text, userName } = require('../i18n');
const { currentProject } = require('../projects');
const { users } = require('../repo');
const { sectionText, commentText } = require('../translate');
const S = require('../search');
const { esc, page, projectTabs, noProjectPage, unitLabel, pill, chip, fmt } = require('../views');

const router = express.Router();

router.get('/search', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.send(noProjectPage(req));
  const q = String(req.query.q || '').trim().slice(0, 100);
  const words = S.terms(q);
  const form = `<form class="search-form" method="get" action="/search" role="search">
    <input type="search" name="q" value="${esc(q)}" maxlength="100" placeholder="${text(req, 'ابحث في الأقسام والتعليقات والملفات…')}" aria-label="${text(req, 'بحث')}" autofocus>
    <button class="btn" type="submit">${text(req, 'بحث')}</button></form>`;
  const head = `${projectTabs(req, project, 'search')}<section class="card search-card"><h1>${text(req, 'بحث')}</h1><p class="mut">${esc(project.team_name)} · ${esc(project.name)}</p>${form}`;
  if (!q) return res.send(page(req, 'بحث', `${head}<p class="mut search-tip">${text(req, 'اكتب كلمة أو أكثر. البحث يتجاهل الهمزات والتشكيل، فـ«اهداف» تجد «أهداف».')}</p></section>`));
  if (!words) return res.send(page(req, 'بحث', `${head}<p class="form-alert">${text(req, 'اكتب حرفين على الأقل.')}</p></section>`));

  const found = await S.search(project.id, words);
  const U = Object.fromEntries((await users()).map((u) => [u.id, u]));
  const total = found.sections.length + found.comments.length + found.files.length;
  const group = (title, n, items) => n ? `<section class="search-group"><h2>${text(req, title)} <span class="mut">(${n})</span></h2><ul class="search-list">${items}</ul></section>` : '';

  const sections = found.sections.map((s) => {
    const body = sectionText(s, req.lang);
    const inBody = S.has(body, words);
    const piece = inBody ? S.snippet(body, words) : s.hint && S.has(s.hint, words) ? S.snippet(text(req, s.hint), words) : body ? S.snippet(body.slice(0, 220), []) : '';
    return `<li><a href="/sections/${s.id}"><div class="sr-top"><b>${S.snippet(text(req, s.title), words, 200)}</b>${pill(s.status, req)}</div>
      <span class="mut sr-meta">${text(req, 'الوحدة')} ${s.unit}: ${unitLabel(req, s.unit, project.unit_names)}${U[s.owner_id] ? ` · ${esc(userName(req, U[s.owner_id]))}` : ''}</span>
      ${piece ? `<p class="sr-snip">${piece}</p>` : ''}</a></li>`;
  }).join('');
  const comments = found.comments.map((c) => `<li><a href="/sections/${c.section_id}#c${c.id}"><div class="sr-top"><b>${esc(text(req, c.title))}</b><span class="mut">${esc(fmt(c.created_at, req.lang))}</span></div>
    <span class="mut sr-meta">${chip(U[c.user_id], req.lang)}</span><p class="sr-snip">${S.snippet(commentText(c, req.lang), words)}</p></a></li>`).join('');
  const files = found.files.map((a) => `<li><a href="/sections/${a.section_id}#attachments"><div class="sr-top"><b>${S.snippet(a.name, words, 120)}</b><span class="att-kind">${a.kind === 'link' ? text(req, 'رابط') : text(req, 'ملف')}</span></div>
    <span class="mut sr-meta">${esc(text(req, a.title))}${U[a.user_id] ? ` · ${esc(userName(req, U[a.user_id]))}` : ''}</span></a></li>`).join('');

  const summary = total
    ? `<p class="mut search-count" role="status">${text(req, 'النتائج:')} ${total}</p>`
    : `<p class="search-empty" role="status">${text(req, 'لا توجد نتائج. جرّب كلمة أقصر أو مختلفة.')}</p>`;
  res.send(page(req, 'بحث', `${head}${summary}</section>
    ${group('الأقسام', found.sections.length, sections)}${group('التعليقات', found.comments.length, comments)}${group('الملفات والروابط', found.files.length, files)}`));
});

module.exports = router;

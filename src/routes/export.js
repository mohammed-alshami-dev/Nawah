// "Export": the project as a Word file, or as a print-ready page to save as PDF. Anyone on the team can export,
// the supervisor included.
const express = require('express');
const { needLogin } = require('../auth');
const { text } = require('../i18n');
const { currentProject } = require('../projects');
const X = require('../export');
const { esc, page, projectTabs, noProjectPage } = require('../views');

const router = express.Router();
const options = (q) => ({ owners: q.owners !== '0', empty: q.empty === '1' });

router.get('/export', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.send(noProjectPage(req));
  res.send(page(req, 'تصدير المشروع', `${projectTabs(req, project, 'export')}<section class="card narrow export-card"><h1>${text(req, 'تصدير المشروع')}</h1>
    <p class="mut">${esc(project.team_name)} · ${esc(project.name)}</p>
    <p>${text(req, 'ملف واحد فيه صفحة غلاف بأسماء الفريق والمشرف، وفهرس، وكل الأقسام مرتّبة حسب المراحل.')}</p>
    <form method="get" action="/export/docx" class="export-form">
      <input type="hidden" name="owners" value="0"><label class="r"><input type="checkbox" name="owners" value="1" checked> ${text(req, 'اكتب اسم من كتب كل قسم')}</label>
      <label class="r"><input type="checkbox" name="empty" value="1"> ${text(req, 'أضف الأقسام التي لم يُكتب فيها شيء بعد')}</label>
      <div class="export-actions"><button class="btn" type="submit">${text(req, 'تنزيل ملف Word')}</button>
      <button class="btn ghost" type="submit" formaction="/export/print" formtarget="_blank">${text(req, 'نسخة PDF للطباعة')}</button></div>
      <p class="mut export-note">${text(req, 'نسخة PDF تفتح في صفحة جديدة: اضغط «طباعة» واختر «حفظ بتنسيق PDF». الفهرس في ملف Word يكتمل تلقائيًا عند فتحه (إذا سألك Word عن تحديث الحقول فاختر «نعم»).')}</p>
    </form></section>`));
});

router.get('/export/docx', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.redirect('/');
  const buffer = await X.docxBuffer(await X.exportData(req, project, options(req.query)));
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'Content-Disposition': `attachment; filename="project.docx"; filename*=UTF-8''${encodeURIComponent(X.fileName(project.name, 'docx'))}`,
    'Cache-Control': 'private, no-store',
  });
  res.send(buffer);
});

router.get('/export/print', needLogin, async (req, res) => {
  const project = await currentProject(req);
  if (!project.id) return res.redirect('/');
  const d = await X.exportData(req, project, options(req.query));
  const L = d.labels, ar = d.lang === 'ar';
  const anchor = (s) => `s${s.id}`;
  const body = d.units.map((u) => `<section class="unit"><h1>${esc(L.phase)} ${u.n}: ${esc(u.name)}</h1>${u.sections.map((s) => `<article id="${anchor(s)}"><h2>${esc(s.title)}</h2>
    ${s.author ? `<p class="author">${esc(L.author)}: ${esc(s.author)}</p>` : ''}${s.body ? s.body.split(/\r?\n/).map((line) => line.trim() ? `<p>${esc(line)}</p>` : '').join('') : `<p class="empty">${esc(L.empty)}</p>`}</article>`).join('')}</section>`).join('');
  const toc = d.units.map((u) => `<li><a href="#${anchor(u.sections[0])}">${esc(L.phase)} ${u.n}: ${esc(u.name)}</a><ol>${u.sections.map((s) => `<li><a href="#${anchor(s)}">${esc(s.title)}</a></li>`).join('')}</ol></li>`).join('');
  res.set('Cache-Control', 'private, no-store').send(`<!doctype html><html lang="${d.lang}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.project)}</title><link rel="stylesheet" href="/static/print.css?v=1"><script src="/static/print.js?v=1" defer></script></head><body>
<div class="toolbar"><button type="button" id="print-now">${text(req, 'طباعة / حفظ PDF')}</button><a href="/export">${text(req, 'رجوع')}</a><span>${text(req, 'في نافذة الطباعة اختر «حفظ بتنسيق PDF» كوجهة.')}</span></div>
<section class="cover"><h1>${esc(d.project)}</h1><p class="team">${esc(L.team)}: ${esc(d.team)}</p>
<p class="label">${esc(L.by)}:</p><ul>${d.students.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
${d.supervisors.length ? `<p class="label">${esc(L.supervisor)}: ${esc(d.supervisors.join('، '))}</p>` : ''}<p class="date">${esc(d.date)}</p></section>
<section class="toc"><h1>${esc(L.contents)}</h1>${toc ? `<ol>${toc}</ol>` : `<p>${esc(L.nothing)}</p>`}</section>
${body}</body></html>`);
});

module.exports = router;

// Exporting the project document: one data model, two outputs.
// Word: a real .docx built on the server (right-to-left for Arabic, a table of contents Word fills in on opening).
// PDF: a print-ready HTML page; the browser's "Save as PDF" shapes Arabic text correctly, which PDF libraries do not.
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, TableOfContents, PageBreak, Footer, PageNumber } = require('docx');
const { db } = require('./db');
const { text, unitName, userName } = require('./i18n');
const { sectionText } = require('./translate');

// a phase name as plain text (the HTML helper in views.js escapes it)
function phaseName(req, n, unitNames) {
  let own = null;
  try { own = JSON.parse(unitNames || 'null'); } catch { /* default names */ }
  return Array.isArray(own) && own[n - 1] ? String(own[n - 1]) : unitName(req, n);
}

// options: owners (show who wrote each section), empty (keep sections with nothing written yet)
async function exportData(req, project, { owners = true, empty = false } = {}) {
  const sections = await db.prepare('SELECT id,unit,pos,title,owner_id,content,content_ar,content_en FROM sections WHERE archived=0 AND project_id=? ORDER BY unit,pos,id').all(project.id);
  const people = await db.prepare(`SELECT u.id,u.name,tm.role FROM users u JOIN team_members tm ON tm.user_id=u.id
    WHERE tm.team_id=? AND u.active=1 ORDER BY CASE tm.role WHEN 'leader' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, u.id`).all(project.team_id);
  const byId = new Map(people.map((u) => [u.id, u]));
  const units = [];
  for (const s of sections) {
    const body = sectionText(s, req.lang).trim();
    if (!body && !empty) continue;
    let unit = units.find((u) => u.n === s.unit);
    if (!unit) { unit = { n: s.unit, name: phaseName(req, s.unit, project.unit_names), sections: [] }; units.push(unit); }
    unit.sections.push({ id: s.id, title: text(req, s.title), body, author: owners && byId.get(s.owner_id) ? userName(req, byId.get(s.owner_id)) : '' });
  }
  return {
    lang: req.lang === 'en' ? 'en' : 'ar',
    project: project.name, team: project.team_name,
    students: people.filter((u) => u.role !== 'supervisor').map((u) => userName(req, u)),
    supervisors: people.filter((u) => u.role === 'supervisor').map((u) => userName(req, u)),
    date: new Date().toLocaleDateString(req.lang === 'en' ? 'en-GB' : 'ar-u-nu-latn', { timeZone: 'Asia/Jerusalem', dateStyle: 'long' }),
    units,
    labels: {
      team: text(req, 'الفريق'), by: text(req, 'إعداد'), supervisor: text(req, 'إشراف'), contents: text(req, 'المحتويات'),
      phase: text(req, 'المرحلة'), author: text(req, 'كتبه'), empty: text(req, '(لم يُكتب بعد)'), nothing: text(req, 'لا يوجد محتوى مكتوب بعد.'),
    },
  };
}

const NAVY = '1F2A44';
async function docxBuffer(data) {
  const rtl = data.lang === 'ar';
  const run = (value, o = {}) => new TextRun({ text: value, rightToLeft: rtl, ...o });
  const para = (children, o = {}) => new Paragraph({ bidirectional: rtl, alignment: rtl ? AlignmentType.RIGHT : AlignmentType.LEFT, ...o, children });
  const centered = (children, o = {}) => para(children, { alignment: AlignmentType.CENTER, ...o });
  const L = data.labels;

  const cover = [
    centered([run(data.project, { bold: true, size: 56, color: NAVY })], { spacing: { before: 2400, after: 400 } }),
    centered([run(`${L.team}: ${data.team}`, { size: 30 })], { spacing: { after: 600 } }),
    centered([run(`${L.by}:`, { bold: true, size: 26 })], { spacing: { after: 120 } }),
    ...data.students.map((name) => centered([run(name, { size: 26 })])),
    ...(data.supervisors.length ? [centered([run(`${L.supervisor}: ${data.supervisors.join('، ')}`, { size: 26 })], { spacing: { before: 400 } })] : []),
    centered([run(data.date, { size: 22, color: '6B7790' })], { spacing: { before: 800 } }),
    para([new PageBreak()]),
  ];
  const contents = [
    para([run(L.contents, { bold: true, size: 32, color: NAVY })], { spacing: { after: 240 } }),
    new TableOfContents(L.contents, { hyperlink: true, headingStyleRange: '1-2' }),
    para([new PageBreak()]),
  ];
  const body = [];
  if (!data.units.length) body.push(para([run(L.nothing, { italics: true })]));
  for (const unit of data.units) {
    body.push(para([run(`${L.phase} ${unit.n}: ${unit.name}`)], { heading: HeadingLevel.HEADING_1 }));
    for (const s of unit.sections) {
      body.push(para([run(s.title)], { heading: HeadingLevel.HEADING_2 }));
      if (s.author) body.push(para([run(`${L.author}: ${s.author}`, { italics: true, size: 20, color: '6B7790' })], { spacing: { after: 120 } }));
      if (!s.body) { body.push(para([run(L.empty, { italics: true, color: '6B7790' })])); continue; }
      for (const line of s.body.split(/\r?\n/)) body.push(para([run(line)], { spacing: { after: 120, line: 320 } }));
    }
  }
  const heading = (id, size, before) => ({ id, name: id.replace('Heading', 'Heading '), basedOn: 'Normal', next: 'Normal', quickFormat: true,
    run: { bold: true, size, color: NAVY, font: 'Arial' }, paragraph: { spacing: { before, after: 160 }, keepNext: true } });
  const doc = new Document({
    creator: 'Nawah', title: data.project,
    features: { updateFields: true }, // Word fills in the table of contents when the file is opened
    styles: {
      default: { document: { run: { font: 'Arial', size: 24 } } },
      paragraphStyles: [heading('Heading1', 34, 480), heading('Heading2', 28, 320)],
    },
    sections: [{
      properties: {},
      footers: { default: new Footer({ children: [centered([new TextRun({ children: [PageNumber.CURRENT] })])] }) },
      children: [...cover, ...contents, ...body],
    }],
  });
  return Packer.toBuffer(doc);
}

// a safe download name: the project name without characters file systems refuse
const fileName = (name, ext) => `${String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 80) || 'project'}.${ext}`;

module.exports = { exportData, docxBuffer, fileName, phaseName };

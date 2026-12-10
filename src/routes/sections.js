const express = require('express');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { STATUS, text, statusName, userName } = require('../i18n');
const { canEdit, canManage } = require('../permissions');
const { dependencyRowsFor, users, userById } = require('../repo');
const { bilingualText, sectionText, commentText } = require('../translate');
const { canViewProject, isSupervisor, projectMembers } = require('../projects');
const { canPlan } = require('../planning');
const { SPECIALTIES } = require('../accounts');
const { notifyProject, notifyUser, notifySome } = require('../notifications');
const A = require('../attachments');
const { recordVersion, diffLines } = require('../versions');
const { aiReady, isFake } = require('../ai');
const SAI = require('../sectionai');
const { phaseName } = require('../export');
const MN = require('../mentions');
const M = require('../mail');
const { esc, unitLabel, nowIso, fmt, chip, pill, page, csrfField, dependencyPresentation, dependencyNoteMarkup, reviewBadge, dueChip } = require('../views');

const router = express.Router();

// ---------- section ----------
const notFound = (req, res) => { res.status(404).send(page(req, 'غير موجود', `<p class="card">${text(req, 'القسم غير موجود')}</p>`)); return null; };
async function loadSection(req, res) {
  const s = await db.prepare('SELECT * FROM sections WHERE id=? AND archived=0').get(Number(req.params.id));
  if (s && !(await canViewProject(req.user, s.project_id))) return notFound(req, res);
  if (!s) { res.status(404).send(page(req, 'غير موجود', `<p class="card">${text(req, 'القسم غير موجود')}</p>`)); return null; }
  s.viewerIsSupervisor = await isSupervisor(req.user, s.project_id);
  return s;
}
router.get('/sections/:id', needLogin, async (req, res) => {
  const s = await loadSection(req, res); if (!s) return;
  if (process.env.GOOGLE_TRANSLATE_API_KEY && s.content && (!s.content_ar || !s.content_en)) {
    const pair = await bilingualText(s.content);
    if (pair.translated) {
      await db.prepare('UPDATE sections SET content_ar=?,content_en=?,content_source_lang=? WHERE id=?')
        .run(pair.ar, pair.en, pair.sourceLang, s.id);
      s.content_ar = pair.ar; s.content_en = pair.en; s.content_source_lang = pair.sourceLang;
    }
  }
  const owner = s.owner_id ? await userById(s.owner_id) : null;
  const unitNames = (await db.prepare('SELECT unit_names FROM projects WHERE id=?').get(s.project_id))?.unit_names;
  const edit = canEdit(req.user, s), manage = canManage(req.user, s);
  const dependencyPresentationForSection = dependencyPresentation(req, s, (await dependencyRowsFor([s.id])).get(s.id) || []);
  const U = Object.fromEntries((await users()).map((u) => [u.id, u]));
  // long threads: show the latest COMMENTS_PAGE comments; ?comments=all shows everything
  const COMMENTS_PAGE = 30;
  const team = await MN.people(s.project_id);
  const versionCount = Number((await db.prepare('SELECT COUNT(*) n FROM section_versions WHERE section_id=?').get(s.id)).n);
  const totalComments = (await db.prepare('SELECT COUNT(*) n FROM comments WHERE section_id=?').get(s.id)).n;
  const showAllComments = req.query.comments === 'all' || totalComments <= COMMENTS_PAGE;
  const com = showAllComments
    ? await db.prepare('SELECT * FROM comments WHERE section_id=? ORDER BY id').all(s.id)
    : await db.prepare('SELECT * FROM (SELECT * FROM comments WHERE section_id=? ORDER BY id DESC LIMIT ?) t ORDER BY id').all(s.id, COMMENTS_PAGE);
  if (process.env.GOOGLE_TRANSLATE_API_KEY) {
    await Promise.all(com.filter((c) => c.body && (!c.body_ar || !c.body_en)).map(async (c) => {
      const pair = await bilingualText(c.body);
      if (!pair.translated) return;
      await db.prepare('UPDATE comments SET body_ar=?,body_en=?,source_lang=? WHERE id=?').run(pair.ar, pair.en, pair.sourceLang, c.id);
      c.body_ar = pair.ar; c.body_en = pair.en; c.source_lang = pair.sourceLang;
    }));
  }
  let h = `<p class="crumb"><a href="/">${text(req, '← كل الأقسام')}</a> · ${text(req, 'الوحدة')} ${s.unit}: ${unitLabel(req, s.unit, unitNames)}</p>${dependencyNoteMarkup(req, dependencyPresentationForSection, true)}
  <div class="sec-layout"><div class="sec-main"><form id="section-form" class="section-form" method="post" action="/sections/${s.id}/save-all" data-baseline="${esc(JSON.stringify({ content: s.content, status: s.status, mode: s.edit_mode, editor: s.editor_id == null ? '' : String(s.editor_id) }))}">${csrfField(req)}
  <section class="card"><div class="top"><h1>${esc(text(req, s.title))}</h1><span class="top-tags">${dueChip(req, s)}${pill(s.status, req)}</span></div>
  <p class="meta2">${text(req, 'المسؤول:')} ${chip(owner, req.lang, true)}${s.edit_mode === 'team' && owner ? ` · ${text(req, 'التعديل مفتوح للفريق')}` : ''}${s.edit_mode === 'person' ? ` · ${text(req, 'يشاركه التعديل:')} ${chip(U[s.editor_id], req.lang, true)}` : ''}${s.updated_at ? ` · ${text(req, 'آخر تعديل')} ${esc(fmt(s.updated_at, req.lang))} ${text(req, 'بواسطة')} ${esc(userName(req, U[s.updated_by]) || '')}` : ''}</p>${versionCount ? `<p class="vh-entry"><a class="btn ghost vh-btn" href="/sections/${s.id}/history"><span aria-hidden="true">🕘</span> ${text(req, 'سجل النسخ')} <b>${versionCount}</b></a><span class="mut">${text(req, 'كل تعديل على النص محفوظ هنا، وتقدر تقارن أو ترجع لأي نسخة.')}</span></p>` : ''}${req.query.restored ? `<p class="form-success" role="status">${text(req, 'تم استرجاع النسخة. النص السابق محفوظ في سجل النسخ.')}</p>` : ''}${reviewBadge(req, s, U[s.reviewed_by], true)}
  ${s.hint ? `<p class="hint">💡 ${esc(text(req, s.hint))}</p>` : ''}`;
  const displayedContent = sectionText(s, req.lang);
  if (edit) {
    h += `<label>${text(req, 'الحالة')}<select name="status">${Object.entries(STATUS).map(([k]) => `<option value="${k}"${k === s.status ? ' selected' : ''}>${statusName(req, k)}</option>`).join('')}</select></label>
    <label>${text(req, 'المحتوى')}<textarea name="content" rows="14" maxlength="50000" placeholder="${text(req, 'اكتب هنا...')}">${esc(displayedContent)}</textarea></label>`;
    if (aiReady()) h += `<div class="ai-box" id="ai-box" data-section="${s.id}" data-csrf="${esc(req.csrf)}" data-lang="${req.lang === 'en' ? 'en' : 'ar'}">
      <div class="ai-head"><b>✨ ${text(req, 'مساعد الكتابة')}</b><span class="mut">${text(req, 'يقترح فقط، ولا يُحفظ شيء حتى تضغط «حفظ التغييرات».')}${isFake() ? ` <b>${text(req, '(وضع تجريبي)')}</b>` : ''}</span></div>
      <div class="ai-actions"><button type="button" class="btn ghost" data-ai="draft">${text(req, 'اقترح مسودة')}</button><button type="button" class="btn ghost" data-ai="improve">${text(req, 'حسّن الصياغة')}</button><button type="button" class="btn ghost" data-ai="review">${text(req, 'راجع النص')}</button></div>
      <div class="ai-result" hidden><p class="ai-status mut" role="status" aria-live="polite"></p><div class="ai-output"></div>
        <div class="ai-use" hidden><button type="button" class="btn" data-ai-use="replace">${text(req, 'استبدل النص بهذا')}</button><button type="button" class="btn ghost" data-ai-use="append">${text(req, 'أضفه في النهاية')}</button><button type="button" class="link" data-ai-use="close">${text(req, 'تجاهل')}</button></div></div></div>`;
  } else {
    h += displayedContent ? `<div class="content">${esc(displayedContent)}</div>` : `<p class="mut">${text(req, 'لم يُكتب شيء بعد.')}</p>`;
    h += `<p class="lock">${text(req, s.viewerIsSupervisor ? '🔒 أنت مشرف المشروع: تقرأ وتعلّق، وتعتمد القسم أو تطلب تعديلات من بطاقة المراجعة.' : '🔒 للعرض فقط. يمكنك كتابة تعليق في الأسفل.')}</p>`;
  }
  h += '</section>';
  // the "who can edit" card sits in the side column; its fields still belong to the section form
  let modeCard = '';
  if (manage && owner) {
    const others = (await projectMembers(s.project_id)).filter((u) => u.active && u.id !== s.owner_id);
    modeCard = `<section class="card"><h2>${text(req, 'من يمكنه تعديل هذا القسم؟')}</h2>
    <label class="r"><input type="radio" form="section-form" name="mode" value="owner"${s.edit_mode === 'owner' ? ' checked' : ''}> ${text(req, 'أنا فقط')}</label>
    <label class="r"><input type="radio" form="section-form" name="mode" value="team"${s.edit_mode === 'team' ? ' checked' : ''}> ${text(req, 'الفريق كله')}</label>
    <label class="r"><input type="radio" form="section-form" name="mode" value="person"${s.edit_mode === 'person' ? ' checked' : ''}> ${text(req, 'شخص محدد:')}
      <select form="section-form" name="editor">${others.map((u) => `<option value="${u.id}"${u.id === s.editor_id ? ' selected' : ''}>${esc(userName(req, u))}</option>`).join('')}</select></label>
    </section>`;
  }
  h += `<section class="card" id="comments-card"><h2>${text(req, 'التعليقات')} (<span id="comment-count">${totalComments}</span>)</h2>${req.query.commented ? `<p class="form-success" role="status">${text(req, 'تمت إضافة تعليقك.')}</p>` : ''}${showAllComments ? '' : `<p class="mut older-note">${text(req, 'يظهر آخر 30 تعليقًا.')} <a href="/sections/${s.id}?comments=all">${text(req, 'عرض كل التعليقات')}</a></p>`}<div id="comments-list">${com.map((c) => `<div class="cm" id="c${c.id}" data-comment-id="${c.id}"><div class="cmh">${chip(U[c.user_id], req.lang, true)}<span class="mut">${esc(fmt(c.created_at, req.lang))}</span>
    ${c.user_id === req.user.id ? `<span class="delete-comment"><button class="link" type="button" data-delete-comment="${c.id}" data-csrf="${esc(req.csrf)}">${text(req, 'حذف')}</button></span>` : ''}</div><p>${MN.renderMentions(commentText(c, req.lang), team, req.user.id)}</p>${U[c.user_id] && c.user_id !== req.user.id ? `<button class="link reply-btn" type="button" data-reply="${esc(String(U[c.user_id].name || '').trim())}">${text(req, 'رد')}</button>` : ''}</div>`).join('') || `<p class="mut" data-empty-comments>${text(req, 'لا توجد تعليقات.')}</p>`}</div>
  <label>${text(req, 'أضف تعليقًا')}<textarea id="comment-draft" name="comment" rows="3" maxlength="2000" placeholder="${text(req, 'ملاحظة أو اقتراح... اكتب @ للإشارة إلى أحد أعضاء الفريق')}" data-people="${esc(JSON.stringify(team.filter((u) => u.id !== req.user.id).map((u) => String(u.name || '').trim()).filter(Boolean)))}" autocomplete="off"></textarea></label><ul class="mention-menu" id="mention-menu" role="listbox" hidden></ul></section>
  `;
  const toolbar = `<div class="save-all-wrap save-toolbar"><span id="save-state" class="save-state" role="status" aria-live="polite">${text(req, 'لا توجد تغييرات غير محفوظة')}</span><button class="btn" type="submit" form="section-form" id="save-all">${text(req, 'حفظ التغييرات')}</button></div>`;
  // ---- files and links (separate forms, outside the main section form) ----
  const attachments = await db.prepare('SELECT id,kind,name,url,mime,size,user_id,created_at FROM attachments WHERE section_id=? ORDER BY id').all(s.id);
  const attMessages = { ok: ['ok', 'تمت الإضافة.'], deleted: ['ok', 'تم الحذف.'], type: ['err', 'نوع الملف غير مسموح أو محتواه لا يطابق امتداده.'], size: ['err', 'الملف أكبر من الحد المسموح.'],
    readonly: ['err', 'المشرف يطّلع على الملفات ولا يضيفها.'], limit: ['err', 'وصلت لأقصى عدد مرفقات لهذا القسم.'], full: ['err', 'مساحة التخزين ممتلئة. تواصل مع المدير.'], team: ['err', 'امتلأت مساحة فريقك. احذف ملفات لا تحتاجها، أو ارفع الملف على Google Drive وأضف رابطه.'], link: ['err', 'الرابط غير صالح. استخدم رابط http أو https.'], invalid: ['err', 'تعذّر رفع الملف.'], denied: ['err', 'لا تملك صلاحية حذف هذا المرفق.'] };
  const att = attMessages[req.query.att];
  const maxMb = Math.round(A.MAX_FILE_BYTES / 1048576), used = s.viewerIsSupervisor ? 0 : await A.teamBytes(s.project_id);
  h += `</form></div><div class="sec-side">${modeCard}`;
  // the team leader decides who owns each task (members only); "planned for" shows who it was meant for
  const projectRow = await db.prepare('SELECT team_id FROM projects WHERE id=?').get(s.project_id);
  const leader = projectRow && await canPlan(req.user, projectRow.team_id);
  const plannedNote = !s.owner_id && s.planned_name ? `<p class="hint">${text(req, 'مخصصة لـ')} <b>${esc(s.planned_name)}</b>${s.planned_specialty ? ` (${esc(text(req, SPECIALTIES[s.planned_specialty] || ''))})` : ''} — ${text(req, 'تنتقل إليه تلقائيًا عند دعوته من صفحة «فريقي».')}</p>` : '';
  if (s.viewerIsSupervisor) {
    const done = { approved: ['form-success', 'تم اعتماد القسم وإبلاغ الفريق.'], changes: ['form-success', 'أُرسل طلب التعديلات إلى الفريق.'], note: ['form-alert', 'اكتب للفريق ما الذي يحتاج إلى تعديل.'] }[req.query.review];
    h += `<section class="card review-card" id="review"><h2>${text(req, 'مراجعة المشرف')}</h2>${done ? `<p class="${done[0]}" role="status">${text(req, done[1])}</p>` : ''}
    ${s.status === 'review' ? `<p class="hint">${text(req, 'الفريق ينتظر مراجعتك لهذا القسم.')}</p>` : ''}
    <form method="post" action="/sections/${s.id}/review" class="review-form">${csrfField(req)}
    <label>${text(req, 'ملاحظة للفريق')}<textarea name="note" rows="3" maxlength="2000" placeholder="${text(req, 'مطلوبة عند طلب التعديلات، واختيارية عند الاعتماد.')}"></textarea></label>
    <div class="review-actions"><button class="btn" type="submit" name="decision" value="approved">${text(req, 'اعتماد القسم')}</button><button class="btn ghost" type="submit" name="decision" value="changes">${text(req, 'طلب تعديلات')}</button></div></form></section>`;
  } else if (leader) {
    const team = (await projectMembers(s.project_id)).filter((u) => u.active);
    h += `<section class="card" id="assign"><h2>${text(req, 'إسناد المهمة')}</h2>${req.query.assigned ? `<p class="form-success" role="status">${text(req, 'تم إسناد المهمة')}</p>` : ''}${plannedNote}
    <form method="post" action="/sections/${s.id}/owner" class="assign-form">${csrfField(req)}<label>${text(req, 'المسؤول:')}<select name="owner"><option value="">${text(req, 'الفريق كله (بدون مسؤول)')}</option>${team.map((u) => `<option value="${u.id}"${u.id === s.owner_id ? ' selected' : ''}>${esc(userName(req, u))}</option>`).join('')}</select></label>
    <button class="btn" type="submit">${text(req, 'إسناد')}</button></form><p class="mut due-link"><a href="/deadlines#edit">${text(req, s.due_date ? 'تعديل موعد التسليم' : 'تحديد موعد التسليم')}</a></p></section>`;
  } else h += plannedNote ? `<section class="card">${plannedNote}</section>` : '';
  h += `<section class="card" id="attachments"><h2>${text(req, 'الملفات والروابط')} (${attachments.length})</h2>
  ${att ? `<p class="${att[0] === 'ok' ? 'form-success' : 'form-alert'}" role="status">${text(req, att[1])}</p>` : ''}
  <ul class="att-list">${attachments.map((a) => {
    const isImg = a.kind === 'file' && A.INLINE.has(A.extOf(a.name));
    const who = U[a.user_id];
    const target = a.kind === 'link' ? `<a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(a.name)}</a> <span class="mut att-host">${esc(new URL(a.url).hostname)}</span>`
      : `<a href="/attachments/${a.id}${isImg ? '' : '?dl=1'}"${isImg ? ' target="_blank" rel="noopener"' : ''}>${esc(a.name)}</a> <span class="mut">${A.prettySize(a.size)}</span>`;
    const canDelete = a.user_id === req.user.id || manage;
    return `<li class="att">${isImg ? `<img class="att-thumb" src="/attachments/${a.id}" alt="" loading="lazy" width="56" height="56">` : `<span class="att-kind">${a.kind === 'link' ? text(req, 'رابط') : esc(A.extOf(a.name).toUpperCase())}</span>`}
      <div class="att-main">${target}<div class="mut att-meta">${chip(who, req.lang, true)} · ${esc(fmt(a.created_at, req.lang))}</div></div>
      ${canDelete ? `<form method="post" action="/attachments/${a.id}/delete" class="att-del">${csrfField(req)}<button class="link" type="submit">${text(req, 'حذف')}</button></form>` : ''}</li>`;
  }).join('') || `<li class="mut">${text(req, 'لا توجد ملفات أو روابط.')}</li>`}</ul>
  ${s.viewerIsSupervisor ? '' : `<div class="att-forms">
    <form method="post" action="/sections/${s.id}/attachments" enctype="multipart/form-data" class="att-form">${csrfField(req)}
      <label>${text(req, 'رفع ملف (PDF أو Word أو صورة أو ZIP أو drawio…)')}<input type="file" name="file" accept="${A.ACCEPT}" required></label>
      <p class="mut att-hint">${text(req, 'الحد الأقصى')} ${maxMb} MB · ${text(req, 'مساحة الفريق:')} <bdi dir="ltr">${used ? A.prettySize(used) : '0'} / ${Math.round(A.MAX_TEAM_BYTES / 1048576)} MB</bdi></p><button class="btn ghost" type="submit">${text(req, 'رفع')}</button></form>
    <form method="post" action="/sections/${s.id}/links" class="att-form">${csrfField(req)}
      <label>${text(req, 'رابط لملف')}<input type="url" name="url" maxlength="500" placeholder="https://" required></label>
      <label>${text(req, 'عنوان (اختياري)')}<input name="title" maxlength="120"></label><button class="btn ghost" type="submit">${text(req, 'إضافة الرابط')}</button></form>
  </div>`}</section></div></div>${toolbar}`;

  if (edit && aiReady()) h += '<script src="/static/section-ai.js?v=1" defer></script>';
  h += '<script src="/static/mentions.js?v=2" defer></script>';
  res.send(page(req, s.title, h));
});
router.post('/sections/:id/owner', needLogin, needCsrf, async (req, res) => {
  const s = await loadSection(req, res); if (!s) return;
  const projectRow = await db.prepare('SELECT team_id FROM projects WHERE id=?').get(s.project_id);
  if (!projectRow || !(await canPlan(req.user, projectRow.team_id))) return res.status(403).send(page(req, 'غير مسموح', `<p class="card">${text(req, 'إسناد المهام لقائد الفريق فقط.')}</p>`));
  const wanted = Number(req.body.owner) || null;
  const member = wanted ? (await projectMembers(s.project_id)).find((u) => u.id === wanted && u.active) : null;
  if (wanted && !member) return res.redirect(`/sections/${s.id}#assign`);
  await db.tx(async (tx) => {
    if (member) {
      // a real owner replaces the "planned for" note; the owner cannot also be the extra editor
      await tx.prepare(`UPDATE sections SET owner_id=?, edit_mode=?, editor_id=CASE WHEN editor_id=? THEN NULL ELSE editor_id END,
        planned_name=NULL, planned_specialty=NULL WHERE id=?`).run(member.id, s.edit_mode === 'team' ? 'owner' : s.edit_mode, member.id, s.id);
    } else {
      await tx.prepare("UPDATE sections SET owner_id=NULL, edit_mode='team', editor_id=NULL WHERE id=?").run(s.id);
    }
    if (member && member.id !== s.owner_id) await notifyUser(tx, { userId: member.id, actorId: req.user.id, type: 'assigned', sectionId: s.id });
  });
  res.redirect(`/sections/${s.id}?assigned=1#assign`);
});

router.post('/sections/:id/save', needLogin, needCsrf, async (req, res) => {
  const s = await loadSection(req, res); if (!s) return;
  if (!canEdit(req.user, s)) return res.status(403).send(page(req, 'غير مسموح', `<p class="card">${text(req, 'ليست لديك صلاحية تعديل هذا القسم.')}</p>`));

  const sets = [], values = [];
  if (Object.prototype.hasOwnProperty.call(req.body, 'content')) {
    sets.push('content=?');
    values.push(String(req.body.content).slice(0, 50000));
  }
  if (Object.prototype.hasOwnProperty.call(req.body, 'status') && STATUS[req.body.status]) {
    sets.push('status=?');
    values.push(req.body.status);
  }
  const same = (s.content || '') === String(req.body.content ?? s.content ?? '').slice(0, 50000) && (!STATUS[req.body.status] || req.body.status === s.status);
  if (!sets.length || same) return res.redirect(`/sections/${s.id}`); // nothing new: no new "last edited", no "saved"

  sets.push('updated_at=?', 'updated_by=?');
  values.push(nowIso(), req.user.id, s.id);
  const newStatus = Object.prototype.hasOwnProperty.call(req.body, 'status') && STATUS[req.body.status] ? req.body.status : s.status;
  await db.tx(async (tx) => {
    await tx.prepare(`UPDATE sections SET ${sets.join(',')} WHERE id=?`).run(...values);
    if (Object.prototype.hasOwnProperty.call(req.body, 'content') && String(req.body.content).slice(0, 50000) !== (s.content || '')) await recordVersion(tx, s, String(req.body.content).slice(0, 50000), req.user.id);
    if (newStatus !== s.status) await notifyProject(tx, { projectId: s.project_id, actorId: req.user.id, type: 'status', sectionId: s.id, data: { from: s.status, to: newStatus } });
    if (newStatus === 'review' && s.status !== 'review') await tx.prepare('UPDATE sections SET review_state=NULL WHERE id=?').run(s.id);
  });
  res.redirect(`/sections/${s.id}?ok=1`);
});
router.post('/sections/:id/save-all', needLogin, needCsrf, async (req, res) => {
  const s = await loadSection(req, res); if (!s) return;
  if (!canEdit(req.user, s) && Object.prototype.hasOwnProperty.call(req.body, 'content')) return res.status(403).json({ error: req.lang === 'en' ? 'You are not allowed to edit this section.' : 'لا تملك صلاحية تعديل المحتوى.' });
  if (!canManage(req.user, s) && Object.prototype.hasOwnProperty.call(req.body, 'mode')) return res.status(403).json({ error: req.lang === 'en' ? 'You are not allowed to change section permissions.' : 'لا تملك صلاحية تغيير صلاحيات القسم.' });
  if (Object.prototype.hasOwnProperty.call(req.body, 'status')) {
    if (!STATUS[req.body.status]) return res.status(400).json({ error: req.lang === 'en' ? 'This status does not exist.' : 'هذه الحالة غير موجودة.' });
    if (!canEdit(req.user, s) && req.body.status !== s.status) return res.status(403).json({ error: req.lang === 'en' ? 'You are not allowed to change the status of this section.' : 'لا تملك صلاحية تغيير حالة هذا القسم.' });
  }
  const contentChanged = Object.prototype.hasOwnProperty.call(req.body, 'content')
    && String(req.body.content || '').slice(0, 50000) !== sectionText(s, req.lang);
  const contentPair = contentChanged ? await bilingualText(req.body.content) : null;
  const newComment = String(req.body.comment || '').trim().slice(0, 2000);
  const commentPair = newComment ? await bilingualText(newComment) : null;
  const requestId = /^[\da-f-]{36}$/i.test(String(req.body.client_request_id || '')) ? String(req.body.client_request_id) : null;
  let mentioned = [];
  await db.tx(async (tx) => {
  let newStatus = s.status;
  const commentAlreadySaved = requestId && newComment
    ? await tx.prepare('SELECT id FROM comments WHERE client_request_id=? AND user_id=?').get(requestId, req.user.id)
    : null;
  if (contentPair && canEdit(req.user, s)) {
    const st = STATUS[req.body.status] ? req.body.status : s.status;
    await tx.prepare('UPDATE sections SET content=?, content_ar=?, content_en=?, content_source_lang=?, status=?, updated_at=?, updated_by=? WHERE id=?')
      .run(String(req.body.content || '').slice(0, 50000), contentPair.ar, contentPair.en, contentPair.sourceLang, st, nowIso(), req.user.id, s.id);
    await recordVersion(tx, s, String(req.body.content || '').slice(0, 50000), req.user.id);
    newStatus = st;
  } else if (Object.prototype.hasOwnProperty.call(req.body, 'content') && canEdit(req.user, s)) {
    const st = STATUS[req.body.status] ? req.body.status : s.status;
    if (st !== s.status) await tx.prepare('UPDATE sections SET status=?, updated_at=?, updated_by=? WHERE id=?').run(st, nowIso(), req.user.id, s.id);
    newStatus = st;
  } else if (Object.prototype.hasOwnProperty.call(req.body, 'status') && STATUS[req.body.status] && req.body.status !== s.status && canEdit(req.user, s)) {
    await tx.prepare('UPDATE sections SET status=?, updated_at=?, updated_by=? WHERE id=?')
      .run(req.body.status, nowIso(), req.user.id, s.id);
    newStatus = req.body.status;
  }
  if (newStatus !== s.status) await notifyProject(tx, { projectId: s.project_id, actorId: req.user.id, type: 'status', sectionId: s.id, data: { from: s.status, to: newStatus } });
  if (newStatus === 'review' && s.status !== 'review') await tx.prepare('UPDATE sections SET review_state=NULL WHERE id=?').run(s.id);

  if (Object.prototype.hasOwnProperty.call(req.body, 'mode') && canManage(req.user, s) && s.owner_id) {
    const mode = ['owner', 'team', 'person'].includes(req.body.mode) ? req.body.mode : 'owner';
    let editor = null;
    if (mode === 'person') {
      editor = Number(req.body.editor);
      if (!(await tx.prepare('SELECT 1 AS ok FROM projects p JOIN team_members tm ON tm.team_id=p.team_id WHERE p.id=? AND tm.user_id=? AND tm.role<>\'supervisor\'').get(s.project_id, editor)) || editor === s.owner_id) editor = s.editor_id || null;
    }
    await tx.prepare('UPDATE sections SET edit_mode=?, editor_id=? WHERE id=?').run(mode, editor, s.id);
  }

  if (newComment && !commentAlreadySaved) {
    await tx.prepare('INSERT INTO comments(section_id,user_id,body,created_at,body_ar,body_en,source_lang,client_request_id) VALUES(?,?,?,?,?,?,?,?)')
      .run(s.id, req.user.id, newComment, nowIso(), commentPair.ar, commentPair.en, commentPair.sourceLang, requestId);
    // told: the section owner, the person allowed to edit it, and everyone who already commented on it
    const earlier = (await tx.prepare('SELECT DISTINCT user_id FROM comments WHERE section_id=? AND user_id<>?').all(s.id, req.user.id)).map((r) => r.user_id);
    mentioned = MN.mentionedIds(newComment, await MN.people(s.project_id, tx)).filter((id) => id !== req.user.id);
    await notifySome(tx, { projectId: s.project_id, userIds: mentioned, actorId: req.user.id, type: 'mention', sectionId: s.id });
    await notifySome(tx, { projectId: s.project_id, userIds: [s.owner_id, s.edit_mode === 'person' ? s.editor_id : null, ...earlier].filter((id) => !mentioned.includes(id)), actorId: req.user.id, type: 'comment_added', sectionId: s.id });
  }
  });
  mailMentions(req, s, mentioned, newComment);
  if (req.get('X-Requested-With') === 'fetch') return res.json({ ok: true, commented: Boolean(newComment), savedAt: nowIso(), sectionId: s.id, sectionTitle: s.title, unit: s.unit, translationPending: Boolean((contentPair && !contentPair.translated) || (commentPair && !commentPair.translated)) });
  res.redirect(`/sections/${s.id}?ok=1`);
});
// the supervisor approves a section (it becomes complete) or sends it back with a note (it returns to "in progress")
router.post('/sections/:id/review', needLogin, needCsrf, async (req, res) => {
  const s = await loadSection(req, res); if (!s) return;
  if (!s.viewerIsSupervisor) return res.status(403).send(page(req, 'غير مسموح', `<p class="card">${text(req, 'مراجعة الأقسام لمشرف المشروع فقط.')}</p>`));
  const decision = ['approved', 'changes'].includes(req.body.decision) ? req.body.decision : null;
  const note = String(req.body.note || '').trim().slice(0, 2000);
  if (!decision) return res.redirect(`/sections/${s.id}#review`);
  if (decision === 'changes' && !note) return res.redirect(`/sections/${s.id}?review=note#review`);
  const pair = note ? await bilingualText(note) : null;
  let mentioned = [];
  await db.tx(async (tx) => {
    await tx.prepare('UPDATE sections SET review_state=?, reviewed_by=?, reviewed_at=?, status=? WHERE id=?')
      .run(decision, req.user.id, nowIso(), decision === 'approved' ? 'done' : 'doing', s.id);
    if (note) {
      await tx.prepare('INSERT INTO comments(section_id,user_id,body,created_at,body_ar,body_en,source_lang) VALUES(?,?,?,?,?,?,?)')
        .run(s.id, req.user.id, note, nowIso(), pair.ar, pair.en, pair.sourceLang);
      mentioned = MN.mentionedIds(note, await MN.people(s.project_id, tx)).filter((id) => id !== req.user.id);
      await notifySome(tx, { projectId: s.project_id, userIds: mentioned, actorId: req.user.id, type: 'mention', sectionId: s.id });
    }
    await notifyProject(tx, { projectId: s.project_id, actorId: req.user.id, type: 'review', sectionId: s.id, data: { decision } });
  });
  mailMentions(req, s, mentioned, note);
  res.redirect(`/sections/${s.id}?review=${decision}#review`);
});
router.post('/comments/:id/delete', needLogin, needCsrf, async (req, res) => {
  const c = await db.prepare('SELECT * FROM comments WHERE id=?').get(Number(req.params.id));
  const cs = c ? await db.prepare('SELECT project_id FROM sections WHERE id=?').get(c.section_id) : null;
  if (!c || c.user_id !== req.user.id || !cs || !(await canViewProject(req.user, cs.project_id))) {
    if (req.get('X-Requested-With') === 'fetch') return res.status(c ? 403 : 404).json({ error: req.lang === 'en' ? 'Could not delete the comment.' : 'تعذّر حذف التعليق.' });
    return res.redirect(c ? `/sections/${c.section_id}` : '/');
  }
  const sec = await db.prepare('SELECT owner_id FROM sections WHERE id=?').get(c.section_id);
  await db.tx(async (tx) => {
    await tx.prepare('DELETE FROM comments WHERE id=?').run(c.id);
    await notifyUser(tx, { userId: sec?.owner_id, actorId: req.user.id, type: 'comment_deleted', sectionId: c.section_id });
  });
  if (req.get('X-Requested-With') === 'fetch') return res.json({ ok: true, id: c.id, sectionId: c.section_id });
  res.redirect(c ? `/sections/${c.section_id}` : '/');
});

// ---------- writing assistant ----------
const aiRunning = new Set(); // one request per person at a time
const aiLimit = (name, fallback) => Number(process.env[name]) || fallback;
async function takeSectionQuota(projectId, userId) {
  const since = Date.now() - 864e5;
  const n = async (where, ...params) => Number((await db.prepare(`SELECT COUNT(*) n FROM ai_usage WHERE created_at>? ${where}`).get(since, ...params)).n);
  if (await n("AND kind='section' AND user_id=?", userId) >= aiLimit('AI_DAILY_SECTION_PER_USER', 20)) return false;
  if (await n("AND kind='section' AND project_id=?", projectId) >= aiLimit('AI_DAILY_SECTION_PER_PROJECT', 60)) return false;
  if (await n('') >= aiLimit('AI_DAILY_TOTAL', 300)) return false;
  await db.prepare("INSERT INTO ai_usage(project_id,user_id,created_at,kind) VALUES(?,?,?,'section')").run(projectId, userId, Date.now());
  return true;
}
router.post('/sections/:id/ai', needLogin, needCsrf, async (req, res) => {
  const en = req.lang === 'en';
  const fail = (status, ar, enText) => res.status(status).json({ error: en ? enText : ar });
  const s = await db.prepare('SELECT * FROM sections WHERE id=? AND archived=0').get(Number(req.params.id));
  if (!s || !(await canViewProject(req.user, s.project_id))) return fail(404, 'القسم غير موجود.', 'Section not found.');
  s.viewerIsSupervisor = await isSupervisor(req.user, s.project_id);
  if (!canEdit(req.user, s)) return fail(403, 'المساعد متاح لمن يملك صلاحية تعديل القسم.', 'The assistant is for people who can edit this section.');
  if (!aiReady()) return fail(503, 'المساعد غير مفعّل على الموقع حاليًا.', 'The assistant is not set up on this site yet.');
  const action = SAI.ACTIONS.includes(req.body.action) ? req.body.action : null;
  if (!action) return fail(400, 'طلب غير معروف.', 'Unknown request.');
  const current = String(req.body.content ?? sectionText(s, req.lang) ?? '');
  if (action !== 'draft' && current.trim().length < 20) return fail(400, 'اكتب بضعة أسطر أولًا، ثم اطلب تحسينها أو مراجعتها.', 'Write a few lines first, then ask to improve or review them.');
  if (current.length > SAI.MAX_INPUT) return fail(400, 'النص طويل جدًّا على المساعد. جرّب على جزء منه.', 'The text is too long for the assistant. Try it on a part of it.');
  if (aiRunning.has(req.user.id)) return fail(429, 'هناك طلب قيد التنفيذ. انتظر لحظة.', 'A request is already running. Wait a moment.');
  if (!(await takeSectionQuota(s.project_id, req.user.id))) return fail(429, 'وصلت للحد اليومي لطلبات المساعد. جرّب غدًا.', 'You reached today’s limit for the assistant. Try again tomorrow.');
  aiRunning.add(req.user.id);
  try {
    const p = await db.prepare('SELECT name,unit_names,brief FROM projects WHERE id=?').get(s.project_id);
    let brief = {};
    try { brief = JSON.parse(p?.brief || '{}') || {}; } catch { /* no saved brief */ }
    const siblings = (await db.prepare('SELECT title FROM sections WHERE project_id=? AND archived=0 AND id<>? ORDER BY unit,pos LIMIT 30').all(s.project_id, s.id)).map((r) => text(req, r.title));
    const result = await SAI.assist(action, { project: p?.name || '', description: brief.description || '', tech: brief.tech || '', phase: phaseName(req, s.unit, p?.unit_names),
      title: text(req, s.title), hint: s.hint ? text(req, s.hint) : '', siblings, text: current }, req.lang);
    if (!result) return fail(502, 'لم يصل رد صالح من المساعد. حاول مرة أخرى بعد قليل.', 'The assistant did not send a usable answer. Try again in a moment.');
    res.json({ ok: true, action, ...result });
  } finally { aiRunning.delete(req.user.id); }
});

// ---------- version history ----------
router.get('/sections/:id/history', needLogin, async (req, res) => {
  const s = await loadSection(req, res); if (!s) return;
  const versions = await db.prepare('SELECT id,user_id,created_at,kind,restored_from,LENGTH(content) AS size FROM section_versions WHERE section_id=? ORDER BY id DESC').all(s.id);
  const U = Object.fromEntries((await users()).map((u) => [u.id, u]));
  const number = new Map(versions.map((v, i) => [v.id, versions.length - i]));
  const crumb = `<p class="crumb"><a href="/sections/${s.id}">${text(req, '← رجوع للقسم')}</a></p>`;
  if (!versions.length) {
    return res.send(page(req, 'سجل النسخ', `${crumb}<section class="card narrow"><h1>${text(req, 'سجل النسخ')}: ${esc(text(req, s.title))}</h1><p class="mut">${text(req, 'لا توجد نسخ محفوظة بعد. كل حفظ لنص هذا القسم يضيف نسخة هنا.')}</p></section>`));
  }
  const wanted = Number(req.query.v) || versions[0].id;
  const current = versions.find((v) => v.id === wanted) || versions[0];
  const idx = versions.indexOf(current);
  const v = await db.prepare('SELECT content FROM section_versions WHERE id=?').get(current.id);
  const prev = versions[idx + 1] ? await db.prepare('SELECT content FROM section_versions WHERE id=?').get(versions[idx + 1].id) : { content: '' };
  const showText = req.query.view === 'text';
  const isLatest = (v.content || '') === (s.content || '');
  const who = (u) => esc(userName(req, u) || text(req, 'عضو سابق'));
  const label = (x) => x.kind === 'restore' ? `${text(req, 'استرجاع النسخة')} ${number.get(x.restored_from) || ''}`.trim() : text(req, 'تعديل');
  const list = versions.map((x) => `<li${x.id === current.id ? ' class="on"' : ''}><a href="/sections/${s.id}/history?v=${x.id}${showText ? '&view=text' : ''}">
    <span><b>${text(req, 'النسخة')} ${number.get(x.id)}</b>${x === versions[0] ? ` <span class="vh-now">${text(req, 'الأحدث')}</span>` : ''}</span>
    <span class="mut">${who(U[x.user_id])} · ${esc(fmt(x.created_at, req.lang))}</span><span class="mut">${label(x)} · ${x.size} ${text(req, 'حرف')}</span></a></li>`).join('');
  const diff = diffLines(prev.content, v.content);
  const added = diff.filter((d) => d.op === '+').length, removed = diff.filter((d) => d.op === '-').length;
  const body = showText
    ? (v.content ? `<div class="content">${esc(v.content)}</div>` : `<p class="mut">${text(req, 'النص فارغ في هذه النسخة.')}</p>`)
    : (added || removed
      ? `<p class="mut vh-sum">${text(req, 'مقارنة بالنسخة السابقة:')} <span class="vh-add">+${added}</span> <span class="vh-del">−${removed}</span> ${text(req, 'سطر')}</p><div class="vh-diff">${diff.map((d) => `<div class="vh-l vh-${d.op === '+' ? 'a' : d.op === '-' ? 'd' : 'e'}"><span class="vh-op">${d.op === '=' ? '' : d.op === '+' ? '+' : '−'}</span><span>${esc(d.line) || '&nbsp;'}</span></div>`).join('')}</div>`
      : `<p class="mut">${text(req, 'لا يوجد فرق عن النسخة السابقة.')}</p>`);
  const restore = !isLatest && canEdit(req.user, s)
    ? `<form method="post" action="/sections/${s.id}/restore" class="vh-restore">${csrfField(req)}<input type="hidden" name="version" value="${current.id}"><button class="btn" type="submit">${text(req, 'استرجاع هذه النسخة')}</button><span class="mut">${text(req, 'النص الحالي يبقى محفوظًا في السجل.')}</span></form>` : '';
  res.send(page(req, 'سجل النسخ', `${crumb}<div class="vh-layout"><section class="card vh-main"><h1>${text(req, 'سجل النسخ')}: ${esc(text(req, s.title))}</h1>
    <div class="top vh-head"><div><b>${text(req, 'النسخة')} ${number.get(current.id)}</b> <span class="mut">${who(U[current.user_id])} · ${esc(fmt(current.created_at, req.lang))}</span></div>
    <div class="vh-tabs"><a href="/sections/${s.id}/history?v=${current.id}"${showText ? '' : ' class="on"'}>${text(req, 'التغييرات')}</a><a href="/sections/${s.id}/history?v=${current.id}&view=text"${showText ? ' class="on"' : ''}>${text(req, 'النص كاملًا')}</a></div></div>
    ${body}${restore}</section>
    <aside class="card vh-side"><h2>${text(req, 'كل النسخ')} (${versions.length})</h2><ol class="vh-list">${list}</ol></aside></div>`));
});
router.post('/sections/:id/restore', needLogin, needCsrf, async (req, res) => {
  const s = await loadSection(req, res); if (!s) return;
  if (!canEdit(req.user, s)) return res.status(403).send(page(req, 'غير مسموح', `<p class="card">${text(req, 'ليست لديك صلاحية تعديل هذا القسم.')}</p>`));
  const v = await db.prepare('SELECT id,content FROM section_versions WHERE id=? AND section_id=?').get(Number(req.body.version), s.id);
  if (!v) return res.redirect(`/sections/${s.id}/history`);
  if (v.content !== (s.content || '')) {
    const pair = await bilingualText(v.content);
    await db.tx(async (tx) => {
      await tx.prepare('UPDATE sections SET content=?, content_ar=?, content_en=?, content_source_lang=?, updated_at=?, updated_by=? WHERE id=?')
        .run(v.content, pair.ar, pair.en, pair.sourceLang, nowIso(), req.user.id, s.id);
      await recordVersion(tx, s, v.content, req.user.id, { kind: 'restore', restoredFrom: v.id });
      if (s.owner_id && s.owner_id !== req.user.id) await notifyUser(tx, { userId: s.owner_id, actorId: req.user.id, type: 'restored', sectionId: s.id });
    });
  }
  res.redirect(`/sections/${s.id}?restored=1`);
});

// the people mentioned in a comment also get an email (after the comment is saved; a mail failure changes nothing)
function mailMentions(req, s, ids, body) {
  if (!ids.length || !M.mailReady()) return;
  (async () => {
    const project = await db.prepare('SELECT name FROM projects WHERE id=?').get(s.project_id);
    for (const id of ids) {
      const u = await db.prepare('SELECT name,email FROM users WHERE id=? AND active=1').get(id);
      if (u?.email) await M.sendMail(M.mentionMail(u.email, u.name, req.user.name, s.title, project?.name || '', body, s.id));
    }
  })().catch((error) => console.warn('mention mail failed:', error.message));
}

// ---------- legacy URLs (old bookmarks, old cached pages, queued offline drafts) ----------
router.get('/s/:id', needLogin, (req, res) => res.redirect(301, `/sections/${Number(req.params.id) || 0}`));
router.post('/s/:id/save', (req, res) => res.redirect(307, `/sections/${Number(req.params.id) || 0}/save`));
router.post('/s/:id/save-all', (req, res) => res.redirect(307, `/sections/${Number(req.params.id) || 0}/save-all`));
router.post('/c/:id/delete', (req, res) => res.redirect(307, `/comments/${Number(req.params.id) || 0}/delete`));

module.exports = router;

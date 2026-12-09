// Profiles: /profile is your own page (edit your name, speciality, a short bio and one link);
// /users/:id shows a teammate: who they are, their role in the team, and the tasks they own in the shared project.
const express = require('express');
const multer = require('multer');
const P = require('../photos');
const bcrypt = require('bcryptjs');
const AD = require('../accountdelete');
const { setCookie } = require('../auth');
const { needLogin, needCsrf } = require('../auth');
const { db } = require('../db');
const { STATUS, text, statusName, userName } = require('../i18n');
const { isAdmin } = require('../permissions');
const { invalidateUsers } = require('../repo');
const { SPECIALTIES } = require('../accounts');
const D = require('../deadlines');
const { esc, page, avatar, csrfField, pill, dueChip, fmt, unitLabel } = require('../views');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: P.MAX_PHOTO_BYTES, files: 1, parts: 4, fields: 2, fieldSize: 256 } });
const ROLE = { leader: 'قائد الفريق', member: 'عضو في الفريق', supervisor: 'مشرف المشروع' };
const MAX_BIO = 400;
const cleanLink = (value) => {
  const v = String(value || '').trim().slice(0, 300);
  if (!v) return '';
  try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) ? u.href : null; } catch { return null; }
};

// the teams this person is in, with the project of each (only the ones the viewer may see)
async function teamsOf(userId, viewer) {
  const rows = await db.prepare(`SELECT t.id team_id, t.name team_name, tm.role, p.id project_id, p.name project_name, p.unit_names FROM team_members tm
    JOIN teams t ON t.id=tm.team_id LEFT JOIN projects p ON p.team_id=t.id AND p.archived=0 WHERE tm.user_id=? ORDER BY t.id`).all(userId);
  if (!viewer || viewer.id === userId || isAdmin(viewer)) return rows;
  const mine = new Set((await db.prepare('SELECT team_id FROM team_members WHERE user_id=?').all(viewer.id)).map((r) => r.team_id));
  return rows.filter((r) => mine.has(r.team_id));
}

const CAM = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4ZM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>';
const ICON = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
// your own photo, as on social sites: tap it (it carries a camera badge) for a small menu: view, change, remove
function ownPhoto(req, u, name) {
  const has = P.photoUrl(u.id);
  const av = avatar(u.id, name).replace('class="av ', 'class="av profile-av ').replace(' data-zoom', '').replace(' tabindex="0" role="button"', '');
  return `<details class="photo-menu-wrap" id="photo"><summary class="profile-av-btn" aria-label="${text(req, 'الصورة الشخصية')}" title="${text(req, has ? 'تغيير الصورة' : 'إضافة صورة')}">${av}<span class="profile-cam">${CAM}</span></summary>
    <div class="photo-menu">
      ${has ? `<button type="button" class="photo-menu-item" data-photo-view="${has}" data-name="${esc(name)}">${ICON('M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z')}${text(req, 'عرض الصورة')}</button>` : ''}
      <label class="photo-menu-item photo-pick">${ICON('M12 16V4M7 9l5-5 5 5M4 16v4h16v-4')}${text(req, has ? 'تغيير الصورة' : 'إضافة صورة')}<input type="file" name="photo" id="photo-input" form="photo-form" accept="image/jpeg,image/png,image/webp"></label>
      ${has ? `<button type="submit" form="photo-delete" class="photo-menu-item danger">${ICON('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13')}${text(req, 'إزالة الصورة')}</button>` : ''}
      <p class="mut photo-menu-hint">${text(req, 'JPG أو PNG أو WebP. نصغّرها ونقصّها مربّعًا تلقائيًا.')}</p>
    </div></details>
    <form method="post" action="/profile/photo" enctype="multipart/form-data" id="photo-form" hidden><input type="hidden" name="_csrf" value="${esc(req.csrf)}"></form>
    ${has ? `<form method="post" action="/profile/photo/delete" id="photo-delete" hidden>${csrfField(req)}</form>` : ''}`;
}

async function profileBody(req, u, own) {
  const teams = await teamsOf(u.id, req.user);
  const name = userName(req, u);
  const spec = u.specialty && SPECIALTIES[u.specialty] ? text(req, SPECIALTIES[u.specialty]) : '';
  const link = u.link ? `<a href="${esc(u.link)}" target="_blank" rel="noopener noreferrer nofollow"><bdi dir="ltr">${esc(u.link.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</bdi></a>` : '';
  const head = `<section class="card profile-head"><div class="profile-av-wrap">${own ? ownPhoto(req, u, name) : avatar(u.id, name).replace('class="av ', 'class="av profile-av ')}</div><div class="profile-id"><h1>${esc(name)}</h1>
    <p class="mut">${[spec, ...teams.map((t) => `${text(req, ROLE[t.role] || 'عضو في الفريق')} · ${esc(t.team_name)}`)].filter(Boolean).join(' — ')}</p>
    ${u.bio ? `<p class="profile-bio">${esc(u.bio)}</p>` : own ? `<p class="mut">${text(req, 'لم تكتب نبذة عنك بعد.')}</p>` : ''}
    <p class="profile-contact">${u.email ? `<a href="mailto:${esc(u.email)}"><bdi dir="ltr">${esc(u.email)}</bdi></a>` : ''}${link ? ` · ${link}` : ''}</p>
    ${u.created_at ? `<p class="mut profile-since">${text(req, 'عضو منذ')} ${esc(fmt(u.created_at, req.lang))}</p>` : ''}</div></section>`;

  // tasks per project they share with the viewer
  const today = D.localDay();
  const projects = [];
  for (const t of teams.filter((x) => x.project_id && x.role !== 'supervisor')) {
    const tasks = await db.prepare('SELECT id,unit,pos,title,status,due_date FROM sections WHERE project_id=? AND archived=0 AND owner_id=? ORDER BY unit,pos').all(t.project_id, u.id);
    const done = tasks.filter((s) => s.status === 'done').length;
    const counts = Object.keys(STATUS).filter((k) => tasks.some((s) => s.status === k)).map((k) => `${statusName(req, k)} ${tasks.filter((s) => s.status === k).length}`).join(' · ');
    const late = tasks.filter((s) => D.dueState(s, today) === 'overdue').length;
    projects.push(`<section class="card"><h2>${text(req, 'المهام في')} ${esc(t.project_name)}</h2>
      ${tasks.length ? `<progress class="pg-main" max="100" value="${Math.round(done * 100 / tasks.length)}" aria-label="${text(req, 'نسبة الإنجاز')}"></progress>
      <p class="mut">${text(req, 'مكتملة')} ${done} ${text(req, 'من')} ${tasks.length}${counts ? ` — ${counts}` : ''}${late ? ` · <span class="pg-late">${text(req, 'متأخرة')} ${late}</span>` : ''}</p>
      <ul class="profile-tasks">${tasks.map((s) => `<li><a href="/sections/${s.id}"><span>${esc(text(req, s.title))}<small class="mut"> · ${text(req, 'الوحدة')} ${s.unit}: ${unitLabel(req, s.unit, t.unit_names)}</small></span><span class="top-tags">${dueChip(req, s, today)}${pill(s.status, req)}</span></a></li>`).join('')}</ul>`
      : `<p class="mut">${text(req, 'لا توجد مهام مسندة بعد.')}</p>`}</section>`);
  }
  return head + projects.join('');
}

const loadUser = (id) => db.prepare('SELECT id,username,name,email,specialty,bio,link,role,active,created_at FROM users WHERE id=?').get(id);

router.get('/profile', needLogin, async (req, res) => {
  const u = await loadUser(req.user.id);
  const msg = { ok: ['form-success', 'تم حفظ ملفك الشخصي.'], name: ['form-alert', 'اكتب اسمًا من حرفين إلى 60 حرفًا.'], link: ['form-alert', 'الرابط غير صالح. استخدم رابطًا يبدأ بـ https://'] }[req.query.m];
  const isSupervisorSomewhere = Boolean(await db.prepare("SELECT 1 AS ok FROM team_members WHERE user_id=? AND role='supervisor'").get(u.id));
  const pmsg = { ok: ['form-success', 'تم تحديث صورتك.'], removed: ['form-success', 'تمت إزالة صورتك.'], bad: ['form-alert', 'الصورة غير صالحة. استخدم JPG أو PNG أو WebP بحجم أقل من 1 MB.'] }[req.query.photo];
  const form = `<section class="card" id="edit"><h2>${text(req, 'تعديل ملفي')}</h2>${msg ? `<p class="${msg[0]}" role="status">${text(req, msg[1])}</p>` : ''}
    <form method="post" action="/profile" class="profile-form">${csrfField(req)}
      <label>${text(req, 'الاسم الظاهر')}<input name="name" value="${esc(u.name)}" minlength="2" maxlength="60" required></label>
      ${isSupervisorSomewhere && !u.specialty ? '' : `<label>${text(req, 'التخصص')}<select name="specialty"><option value="">—</option>${Object.entries(SPECIALTIES).map(([k, v]) => `<option value="${k}"${k === u.specialty ? ' selected' : ''}>${text(req, v)}</option>`).join('')}</select></label>`}
      <label>${text(req, 'نبذة قصيرة عنك')}<textarea name="bio" rows="3" maxlength="${MAX_BIO}" placeholder="${text(req, 'مثال: طالب هندسة برمجيات، أحب تصميم قواعد البيانات.')}">${esc(u.bio || '')}</textarea></label>
      <label>${text(req, 'رابط (GitHub أو LinkedIn أو معرض أعمالك)')}<input name="link" type="url" value="${esc(u.link || '')}" maxlength="300" placeholder="https://" dir="ltr"></label>
      <p class="mut">${text(req, 'البريد الإلكتروني')}: <bdi dir="ltr">${esc(u.email || '—')}</bdi></p>
      <button class="btn" type="submit">${text(req, 'حفظ')}</button></form></section>`;
  const pw = { ok: ['form-success', 'تم تغيير كلمة السر. خرجت أجهزتك الأخرى من الحساب.'], old: ['form-alert', 'كلمة المرور الحالية غير صحيحة.'], short: ['form-alert', 'كلمة المرور الجديدة يجب أن تتكون من 8 أحرف على الأقل.'], match: ['form-alert', 'كلمتا المرور الجديدتان غير متطابقتين.'] }[req.query.pw];
  const passField = (id, field, label, autocomplete, extra = '') => `<label>${text(req, label)}<span class="password-control"><input id="${id}" type="password" name="${field}" required autocomplete="${autocomplete}" ${extra}><button class="password-toggle" type="button" data-password-toggle="${id}" data-show-label="${text(req, 'أظهر كلمة المرور')}" data-hide-label="${text(req, 'أخفِ كلمة المرور')}" aria-label="${text(req, 'أظهر كلمة المرور')}">${text(req, 'أظهر كلمة المرور')}</button></span></label>`;
  const passwordCard = `<section class="card" id="password"><h2>${text(req, 'تغيير كلمة السر')}</h2>${pw ? `<p class="${pw[0]}" role="status">${text(req, pw[1])}</p>` : ''}
    <form method="post" action="/password" class="profile-form">${csrfField(req)}<input type="hidden" name="from" value="profile">
      ${passField('pw-old', 'old', 'الحالية', 'current-password')}${passField('pw-new', 'new', 'الجديدة', 'new-password', 'minlength="8"')}${passField('pw-confirm', 'confirm', 'تأكيد كلمة المرور الجديدة', 'new-password', 'data-match-password="new"')}
      <p class="mut">${text(req, '8 أحرف على الأقل. عند التغيير تخرج أجهزتك الأخرى من الحساب.')}</p><button class="btn" type="submit">${text(req, 'تغيير كلمة السر')}</button></form></section>`;
  res.send(page(req, 'ملفي الشخصي', `<div class="profile-page">${pmsg ? `<p class="${pmsg[0]}" role="status">${text(req, pmsg[1])}</p>` : ''}${await profileBody(req, u, true)}${form}${passwordCard}${await deleteCard(req, u)}</div><script src="/static/photo.js?v=2" defer></script>`));
});

router.post('/profile', needLogin, needCsrf, async (req, res) => {
  const name = String(req.body.name || '').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 60) return res.redirect('/profile?m=name#edit');
  const link = cleanLink(req.body.link);
  if (link === null) return res.redirect('/profile?m=link#edit');
  const bio = String(req.body.bio || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_BIO);
  const current = await loadUser(req.user.id);
  const specialty = Object.prototype.hasOwnProperty.call(req.body, 'specialty')
    ? (SPECIALTIES[req.body.specialty] ? req.body.specialty : '') : current.specialty;
  await db.prepare('UPDATE users SET name=?,specialty=?,bio=?,link=? WHERE id=?').run(name, specialty, bio, link, req.user.id);
  invalidateUsers();
  res.redirect('/profile?m=ok#edit');
});

// the photo: multipart, so the form token is checked after the body is parsed
router.post('/profile/photo', needLogin, (req, res, next) => upload.single('photo')(req, res, (err) => {
  if (err) return res.redirect('/profile?photo=bad#photo');
  next();
}), needCsrf, async (req, res) => {
  const mime = P.photoType(req.file?.buffer);
  if (!mime) return res.redirect('/profile?photo=bad#photo');
  await P.savePhoto(req.user.id, mime, req.file.buffer);
  res.redirect('/profile?photo=ok#photo');
});
// ---------- deleting my account ----------
async function deleteCard(req, u) {
  if (u.role === 'admin') return ''; // the site admin keeps their account (another admin can remove it)
  const e = { password: 'كلمة السر غير صحيحة.', confirm: 'ضع علامة على «أفهم أن الحذف نهائي» للمتابعة.' }[req.query.del];
  const effects = (await AD.deletionPlan(u.id)).map((t) => t.removed
    ? `<li>${text(req, 'سيُحذف فريق')} «${esc(t.name)}» ${text(req, 'ومشروعه وكل محتواه، لأنه لا يوجد فيه عضو غيرك.')}</li>`
    : `<li>${text(req, 'يبقى فريق')} «${esc(t.name)}» ${text(req, 'لزملائك، وتبقى مساهماتك فيه باسم «حساب محذوف».')}${t.newLeader ? ` ${text(req, 'تنتقل القيادة إلى')} ${esc(t.newLeader.name)}.` : ''}</li>`).join('');
  return `<section class="card danger-card" id="delete"><h2>${text(req, 'حذف حسابي')}</h2>
    <p class="mut">${text(req, 'يُحذف اسمك وبريدك وصورتك ونبذتك، وتخرج من كل أجهزتك. لا يمكن التراجع عن ذلك.')}</p>
    ${effects ? `<ul class="delete-effects">${effects}</ul>` : ''}${e ? `<p class="form-alert" role="alert">${text(req, e)}</p>` : ''}
    <form method="post" action="/profile/delete" class="profile-form" data-confirm="${text(req, 'حذف حسابك نهائيًا؟ لا يمكن التراجع عن ذلك.')}">${csrfField(req)}
      <label>${text(req, 'كلمة السر الحالية')}<input type="password" name="password" required autocomplete="current-password"></label>
      <label class="r"><input type="checkbox" name="confirm" value="1" required> ${text(req, 'أفهم أن الحذف نهائي')}</label>
      <button class="btn danger-btn" type="submit">${text(req, 'حذف حسابي نهائيًا')}</button></form></section>`;
}
router.post('/profile/delete', needLogin, needCsrf, async (req, res) => {
  const u = await db.prepare('SELECT id,role,pass_hash FROM users WHERE id=?').get(req.user.id);
  if (!u || u.role === 'admin') return res.redirect('/profile');
  if (req.body.confirm !== '1') return res.redirect('/profile?del=confirm#delete');
  if (!(await bcrypt.compare(String(req.body.password || ''), u.pass_hash))) return res.redirect('/profile?del=password#delete');
  await AD.deleteAccount(u.id);
  setCookie(res, '', 0);
  res.redirect('/login?deleted=1');
});

router.post('/profile/photo/delete', needLogin, needCsrf, async (req, res) => {
  await P.deletePhoto(req.user.id);
  res.redirect('/profile?photo=removed#photo');
});
router.get('/users/:id/photo', needLogin, async (req, res) => {
  const id = Number(req.params.id);
  const allowed = id === req.user.id || isAdmin(req.user) || await db.prepare('SELECT 1 AS ok FROM team_members a JOIN team_members b ON a.team_id=b.team_id WHERE a.user_id=? AND b.user_id=?').get(req.user.id, id);
  const row = Number.isInteger(id) && allowed ? await db.prepare('SELECT mime,data,updated_at FROM user_photos WHERE user_id=?').get(id) : null;
  if (!row) return res.status(404).end();
  res.set({ 'Content-Type': row.mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' });
  res.send(row.data);
});

router.get('/users/:id', needLogin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.redirect('/profile');
  const u = Number.isInteger(id) ? await loadUser(id) : null;
  const shares = u && (isAdmin(req.user) || await db.prepare('SELECT 1 AS ok FROM team_members a JOIN team_members b ON a.team_id=b.team_id WHERE a.user_id=? AND b.user_id=?').get(req.user.id, id));
  if (!u || !shares || (!u.active && !isAdmin(req.user))) return res.status(404).send(page(req, 'غير موجود', `<p class="card">${text(req, 'هذا الملف غير متاح.')}</p>`));
  res.send(page(req, userName(req, u), `<div class="profile-page">${await profileBody(req, u, false)}</div>`));
});

module.exports = router;

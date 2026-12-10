const { enText, text, unitName, statusName, userName } = require('./i18n');
const { isAdmin } = require('./permissions');
const { dueState, fmtDay, localDay } = require('./deadlines');
const { photoUrl } = require('./photos');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowIso = () => new Date().toISOString();
const fmt = (iso, lang = 'ar') => iso ? new Date(iso).toLocaleString(lang === 'en' ? 'en-GB' : 'ar-u-nu-latn', { timeZone: 'Asia/Jerusalem', dateStyle: 'medium', timeStyle: 'short' }) : '';
// a person's name with their photo (or coloured dot); link=true makes the name open their profile (not inside another link)
// a photo opens large in a round viewer (public/app.js)
const chip = (u, lang = 'ar', link = false) => u ? `<span class="who">${photoUrl(u.id) ? `<img class="who-ph" src="${photoUrl(u.id)}" alt="" width="20" height="20" loading="lazy" data-zoom data-name="${esc(lang === 'en' ? enText(u.name) : u.name)}">` : `<i class="c${u.id % 6}"></i>`}${link ? `<a class="who-link" href="/users/${u.id}">${esc(lang === 'en' ? enText(u.name) : u.name)}</a>` : esc(lang === 'en' ? enText(u.name) : u.name)}</span>` : `<span class="who"><i class="team"></i>${lang === 'en' ? 'Team' : 'الفريق'}</span>`;
function dependencyPresentation(req, section, dependencies = []) {
  if (section.status === 'done') return null;
  const pendingRequired = dependencies.filter((dep) => dep.dependency_type === 'mandatory' && dep.status !== 'done');
  const pendingHelpful = dependencies.filter((dep) => dep.dependency_type === 'helpful' && dep.status !== 'done');
  const ownerName = (dep) => dep.owner_name ? userName(req, { id: dep.owner_id, name: dep.owner_name }) : text(req, 'بدون مسؤول');
  let summary;
  if (pendingRequired.length === 1) {
    const dep = pendingRequired[0];
    summary = `${text(req, 'بعد:')} ${text(req, dep.title)} (${ownerName(dep)})`;
  } else if (pendingRequired.length > 1) {
    summary = `${text(req, 'ينتظر:')} ${pendingRequired.map((dep) => `${text(req, dep.title)} (${ownerName(dep)})`).join('، ')}`;
  } else if (pendingHelpful.length) summary = text(req, 'يمكن البدء بمسودة');
  else summary = text(req, 'جاهز للبدء');
  return { summary, dependencies: dependencies.map((dep) => ({
    title: text(req, dep.title), owner: ownerName(dep), status: statusName(req, dep.status),
    type: text(req, dep.dependency_type === 'mandatory' ? 'إلزامي' : 'مفيد'),
    note: req.lang === 'en' ? dep.note_en : dep.note_ar
  })) };
}
function dependencyNoteMarkup(req, presentation, detailed = false) {
  if (!presentation) return '';
  const list = detailed && presentation.dependencies.length ? `<div class="dependency-list"><strong>${text(req, 'أحتاج من:')}</strong><ul>${presentation.dependencies.map((dep) => `<li><span>${esc(dep.title)} · ${esc(dep.owner)} · ${esc(dep.status)} · ${esc(dep.type)}</span>${dep.note ? `<small>${text(req,'ملاحظة:')} ${esc(dep.note)}</small>` : ''}</li>`).join('')}</ul></div>` : '';
  return `<div class="dependency-note${detailed ? ' dependency-panel' : ''}"><span><strong>${text(req,'ملاحظة:')}</strong> ${esc(presentation.summary)}</span>${list}</div>`;
}
const SUN = '<svg class="ic-sun" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const MOON = '<svg class="ic-moon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
function page(req, title, body) {
  const lang = req.lang || 'ar';
  const ar = lang === 'ar';
  const path = req.path || '/';
  const on = (match) => (match(path) ? ' class="on" aria-current="page"' : '');
  const links = req.user && !req.user.mustChange ? `<nav class="mainnav" aria-label="${ar ? 'التنقل الرئيسي' : 'Main navigation'}">
      ${req.user.supervises ? `<a href="/supervise"${on((p) => p.startsWith('/supervise'))}>${text(req, 'لوحة الإشراف')}</a>` : ''}
      <a href="/"${on((p) => p === '/' || p === '/manage' || p.startsWith('/sections/'))}>${text(req, 'الأقسام')}</a>
      <a href="/flow"${on((p) => p === '/flow')}>${text(req, 'مسار العمل')}</a>
      <a href="/deadlines"${on((p) => p === '/deadlines')}>${text(req, 'المواعيد')}</a>
      <a href="/progress"${on((p) => p === '/progress')}>${text(req, 'التقدّم')}</a>
      <a href="/team"${on((p) => p.startsWith('/team'))}>${text(req, 'فريقي')}</a>
      ${isAdmin(req.user) ? `<a href="/admin"${on((p) => p.startsWith('/admin'))}>${text(req, 'لوحة الإدارة')}</a>` : ''}</nav>` : '';
  const bell = req.user && !req.user.mustChange ? `<a class="tool bell${path.startsWith('/notifications') ? ' on' : ''}" href="/notifications" aria-label="${text(req, 'الإشعارات')}" title="${text(req, 'الإشعارات')}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M10 19a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span class="bell-count" id="bell-count"${req.unread ? '' : ' hidden'}>${req.unread > 9 ? '9+' : req.unread}</span></a>` : '';
  const searchBtn = req.user && !req.user.mustChange ? `<a class="tool search-tool${path === '/search' ? ' on' : ''}" href="/search" aria-label="${text(req, 'بحث')}" title="${text(req, 'بحث')} ( / )"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m16 16 4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></a>` : '';
  const themeBtn = `<button class="tool theme-toggle" type="button" id="theme-toggle" data-icon="1" data-light-label="${ar ? 'الوضع الفاتح' : 'Light mode'}" data-dark-label="${ar ? 'الوضع الداكن' : 'Dark mode'}" aria-label="${ar ? 'الوضع الداكن' : 'Dark mode'}" title="${ar ? 'تبديل الوضع الفاتح/الداكن' : 'Switch light / dark'}">${MOON}${SUN}</button>`;
  const langLink = `<a class="tool lang-switch" href="/language/${ar ? 'en' : 'ar'}?returnTo=${encodeURIComponent(req.originalUrl || '/')}" hreflang="${ar ? 'en' : 'ar'}" lang="${ar ? 'en' : 'ar'}">${ar ? 'English' : 'العربية'}</a>`;
  const icon = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const roleLabel = isAdmin(req.user) ? text(req, 'مدير الموقع') : '';
  const userMenu = req.user ? `<details class="usermenu"><summary aria-label="${ar ? 'قائمة الحساب' : 'Account menu'}">${chip(req.user, lang)}<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
      <div class="menu"><div class="menu-head">${avatar(req.user.id, userName(req, req.user))}<span><a class="menu-name" href="/profile">${esc(userName(req, req.user))}</a>${req.user.email ? `<small><bdi dir="ltr">${esc(req.user.email)}</bdi></small>` : ''}${roleLabel ? `<small class="menu-role">${roleLabel}</small>` : ''}</span></div>
      <a href="/profile"${path === '/profile' ? ' aria-current="page"' : ''}>${icon('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0')}${text(req, 'ملفي الشخصي')}</a>
      ${isAdmin(req.user) ? `<a href="/admin">${icon('M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7Z')}${text(req, 'لوحة الإدارة')}</a>` : ''}
      <hr><form method="post" action="/logout"><input type="hidden" name="_csrf" value="${esc(req.csrf)}"><button type="submit" class="menu-out">${icon('M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10')}${text(req, 'خروج')}</button></form></div></details>` : '';
  const brandName = ar ? 'نواة' : 'Nawah';
  return `<!doctype html><html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(text(req, title))} — ${brandName}</title><script src="/static/theme-boot.js"></script><link rel="icon" href="/static/nawah-mark.png" type="image/png"><link rel="icon" href="/static/nawah-mark-dark.png" type="image/png" media="(prefers-color-scheme: dark)"><link rel="stylesheet" href="/static/style.css?v=43"><link rel="stylesheet" href="/theme.css"><script src="/static/app.js?v=24" defer></script></head><body>
<header class="topbar"><a class="brand" href="/" aria-label="${brandName}"><img class="brand-logo on-light" src="/static/nawah-mark.png" alt="" width="38" height="36"><img class="brand-logo on-dark" src="/static/nawah-mark-dark.png" alt="" width="38" height="36"><span>${brandName}</span></a>${links}<div class="tools">${searchBtn}${bell}${themeBtn}${langLink}${userMenu}</div></header><div id="network-status" class="network-status" role="status" aria-live="polite" hidden></div><main>${body}</main></body></html>`;
}
// a centred card for empty lists, missing pages and errors; icon is one of the names below or "404"
const EMPTY_ICONS = {
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9Z"/><path d="M10 19a2 2 0 0 0 4 0"/><path d="m14.5 4.5 1.5 1.5 3-3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  warn: '<path d="M12 3 2 20h20Z"/><path d="M12 10v4M12 17h.01"/>',
};
const emptyState = (icon, title, sub, action = '') => `<section class="card empty-state">${icon === '404'
  ? '<div class="empty-art big">404<i></i></div>'
  : `<div class="empty-art${icon === 'warn' ? ' warn' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${EMPTY_ICONS[icon]}</svg></div>`}<h1>${title}</h1><p class="mut">${sub}</p>${action}</section>`;
// initial in a coloured circle (same colour as the person's chip)
const avatar = (id, name) => photoUrl(id)
  ? `<img class="av ph" src="${photoUrl(id)}" alt="${esc(name || '')}" loading="lazy" data-zoom data-name="${esc(name || '')}" tabindex="0" role="button">`
  : `<span class="av ${id ? 'c' + (id % 6) : 'team'}" aria-hidden="true">${esc(String(name || '?').trim().charAt(0) || '?')}</span>`;
// the due date of a section, coloured by how close it is (nothing for complete sections)
function dueChip(req, s, today = localDay()) {
  if (!s.due_date) return '';
  const state = dueState(s, today);
  const label = state === 'overdue' ? `${text(req, 'متأخر')} · ` : state === 'today' ? `${text(req, 'اليوم')} · ` : '';
  return `<span class="due-chip ${state || 'done'}" title="${text(req, 'موعد التسليم')}">${label}${esc(fmtDay(s.due_date, req.lang))}</span>`;
}
// the supervisor's last decision on a section; "changed since" when someone saved it after the approval
function reviewBadge(req, s, reviewer, detailed = false) {
  if (!s.review_state) return '';
  const who = detailed && reviewer ? ` · ${esc(userName(req, reviewer))} · ${esc(fmt(s.reviewed_at, req.lang))}` : '';
  if (s.review_state === 'approved') {
    const changed = s.updated_at && s.reviewed_at && s.updated_at > s.reviewed_at;
    return `<span class="review-badge ok">✓ ${text(req, 'اعتمده المشرف')}${who}</span>${changed ? `<span class="review-badge warn">${text(req, 'عُدّل بعد الاعتماد')}</span>` : ''}`;
  }
  return `<span class="review-badge changes">↺ ${text(req, 'المشرف طلب تعديلات')}${who}</span>`;
}
const csrfField = (req) => `<input type="hidden" name="_csrf" value="${esc(req.csrf)}">`;
const pill = (st, req) => `<span class="pill ${st}">${statusName(req, st)}</span>`;
const contrastText = (hex) => {
  const rgb = hex.slice(1).match(/../g).map((v) => parseInt(v, 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.42 ? '#111111' : '#ffffff';
};

const unitLabel = (req, n, unitNames) => {
  let own = null;
  try { own = JSON.parse(unitNames || 'null'); } catch { /* fall back to the default names */ }
  return Array.isArray(own) && own[n - 1] ? esc(own[n - 1]) : unitName(req, n);
};

// project switcher (only when the person can see more than one project)
const projectTabs = (req, info, to = '') => info.all.length > 1
  ? `<div class="tabs project-tabs" aria-label="${req.lang === 'en' ? 'Projects' : 'المشاريع'}">${info.all.map((p) => `<a class="${p.id === info.id ? 'on' : ''}" href="/project/${p.id}${to ? '?to=' + to : ''}">${esc(p.name)}</a>`).join('')}</div>` : '';
const noProjectPage = (req) => page(req, 'الأقسام', `<section class="card"><h1>${text(req, 'لا يوجد مشروع بعد')}</h1><p class="mut">${text(req, 'لست عضوًا في أي فريق. اطلب من قائد فريقك أن يدعوك ببريدك المسجّل هنا.')}</p><p><a class="btn" href="/invitations">${text(req, 'الدعوات')}</a></p></section>`);

module.exports = { dueChip, reviewBadge, emptyState, avatar, unitLabel, projectTabs, noProjectPage, esc, nowIso, fmt, chip, pill, page, csrfField, contrastText, dependencyPresentation, dependencyNoteMarkup };

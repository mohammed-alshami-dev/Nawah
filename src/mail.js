// Outgoing email over an HTTPS API (no SMTP: many free hosts block SMTP ports, and no extra dependency).
// Configure ONE of: BREVO_API_KEY or RESEND_API_KEY, together with MAIL_FROM.
// For local development and tests set MAIL_DEV_OUTBOX=<folder>: messages are written to files and never sent.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FROM_NAME = 'Nawah';

function provider() {
  if (process.env.MAIL_DEV_OUTBOX) return 'outbox';
  if (!process.env.MAIL_FROM) return null;
  if (process.env.BREVO_API_KEY) return 'brevo';
  if (process.env.RESEND_API_KEY) return 'resend';
  return null;
}
const mailReady = () => provider() !== null;

// public address of the site, used in email links. Never taken from the request's Host header (it can be forged).
const appUrl = () => String(process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');

async function post(url, headers, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`mail provider answered ${res.status}`);
}

// returns true when the message was accepted. Message bodies contain codes and passwords: never log them.
async function sendMail({ to, subject, text }) {
  try {
    const kind = provider();
    if (kind === 'outbox') {
      fs.mkdirSync(process.env.MAIL_DEV_OUTBOX, { recursive: true });
      fs.writeFileSync(path.join(process.env.MAIL_DEV_OUTBOX, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`), JSON.stringify({ to, subject, text }, null, 2), { mode: 0o600 });
    } else if (kind === 'brevo') {
      await post('https://api.brevo.com/v3/smtp/email', { 'api-key': process.env.BREVO_API_KEY },
        { sender: { name: FROM_NAME, email: process.env.MAIL_FROM }, to: [{ email: to }], subject, textContent: text });
    } else if (kind === 'resend') {
      await post('https://api.resend.com/emails', { authorization: `Bearer ${process.env.RESEND_API_KEY}` },
        { from: `${FROM_NAME} <${process.env.MAIL_FROM}>`, to: [to], subject, text });
    } else return false;
    return true;
  } catch (error) {
    console.error('Email not sent:', error.message);
    return false;
  }
}

// ---------- messages (Arabic first, English below) ----------
const resetMail = (to, name, link) => ({ to, subject: 'إعادة تعيين كلمة السر في نواة',
  text: `أهلًا ${name}\n\nطُلب تعيين كلمة سر جديدة لحسابك في نواة. افتح هذا الرابط واختر كلمة سر جديدة:\n${link}\n\nالرابط صالح لمدة ساعة ويُستخدم مرة واحدة. إذا لم تطلب ذلك فتجاهل هذه الرسالة، وكلمة سرك الحالية تبقى كما هي.\n\n---\nSomeone asked to reset your Nawah password. Open this link to choose a new one:\n${link}\nIt works once, for one hour. If it was not you, ignore this message; your password stays the same.` });
const codeMail = (to, name, code) => ({ to, subject: 'رمز تأكيد حسابك في نواة',
  text: `أهلًا ${name}\n\nرمز تأكيد بريدك: ${code}\nصالح لمدة 15 دقيقة. إذا لم تطلب إنشاء حساب فتجاهل هذه الرسالة.\n\n---\nYour Nawah verification code: ${code}\nIt expires in 15 minutes. If you did not ask for an account, ignore this message.` });
const existsMail = (to) => ({ to, subject: 'لديك حساب في نواة',
  text: `طُلب إنشاء حساب بهذا البريد، لكن لديك حساب بالفعل. سجّل الدخول من هنا:\n${appUrl()}/login\nإذا لم تكن أنت من طلب ذلك فتجاهل هذه الرسالة.\n\n---\nSomeone tried to sign up with this address, but you already have an account. Sign in: ${appUrl()}/login` });
const inviteMail = (to, inviter, team, password, days) => ({ to, subject: 'دعوة للانضمام إلى فريقك في نواة',
  text: `دعوة من ${inviter} للانضمام إلى فريق «${team}» في نواة.\n\nرابط الدخول: ${appUrl()}/login\nالبريد: ${to}\nكلمة المرور المؤقتة: ${password}\n\nستُطلب منك كلمة مرور جديدة عند أول دخول. الكلمة المؤقتة صالحة لمدة ${days} أيام.\nلا تشارك هذه الرسالة مع أحد.\n\n---\n${inviter} invited you to the team "${team}" on Nawah.\nSign in: ${appUrl()}/login\nEmail: ${to}\nTemporary password: ${password}\nYou must choose a new password on first sign-in. The temporary password expires in ${days} days.` });
// the person already has an account: they choose whether to join
const joinMail = (to, inviter, team) => ({ to, subject: 'دعوة للانضمام إلى فريق في نواة',
  text: `يدعوك ${inviter} للانضمام إلى فريق «${team}» في نواة.\n\nادخل بحسابك المعتاد، ثم اقبل الدعوة أو ارفضها:\n${appUrl()}/invitations\n\nلن تنضم إلى الفريق قبل أن تقبل. إذا لم تكن تعرف المرسل فتجاهل هذه الرسالة.\n\n---\n${inviter} invited you to the team "${team}" on Nawah.\nSign in as usual, then accept or decline: ${appUrl()}/invitations\nYou join only if you accept. If you do not know the sender, ignore this message.` });

const supervisorInviteMail = (to, inviter, team, password, days) => ({ to, subject: 'دعوة للإشراف على مشروع تخرج في نواة',
  text: `دعاك ${inviter} للإشراف على مشروع فريق «${team}» في نواة.\nكمشرف تطّلع على كل أقسام المشروع وملفاته، وتعلّق عليها، وتعتمد الأقسام أو تطلب تعديلات، دون أن تعدّل شيئًا.\n\nرابط الدخول: ${appUrl()}/login\nالبريد: ${to}\nكلمة المرور المؤقتة: ${password}\n\nستُطلب منك كلمة مرور جديدة عند أول دخول. الكلمة المؤقتة صالحة لمدة ${days} أيام.\nلا تشارك هذه الرسالة مع أحد.\n\n---\n${inviter} invited you to supervise the project of the team "${team}" on Nawah. You can read every section and file, comment, and approve sections or ask for changes, without editing anything.\nSign in: ${appUrl()}/login\nEmail: ${to}\nTemporary password: ${password}\nYou must choose a new password on first sign-in. The temporary password expires in ${days} days.` });
const supervisorJoinMail = (to, inviter, team) => ({ to, subject: 'دعوة للإشراف على مشروع تخرج في نواة',
  text: `يدعوك ${inviter} للإشراف على مشروع فريق «${team}» في نواة.\n\nادخل بحسابك المعتاد، ثم اقبل الدعوة أو ارفضها:\n${appUrl()}/invitations\n\n---\n${inviter} invited you to supervise the project of the team "${team}" on Nawah.\nSign in as usual, then accept or decline: ${appUrl()}/invitations` });

// one email a day per person, listing every task that is due soon, due today or late
const dueMail = (to, name, items, dayAr, dayEn) => {
  const label = { soon: ['يقترب موعد تسليمه', 'due soon'], today: ['موعد تسليمه اليوم', 'due today'], overdue: ['تأخر عن موعد تسليمه', 'overdue'] };
  const late = items.some((i) => i.kind === 'overdue'), today = items.some((i) => i.kind === 'today');
  return { to, subject: late ? 'تذكير: مهام متأخرة في نواة' : today ? 'تذكير: مهام موعد تسليمها اليوم في نواة' : 'تذكير: يقترب موعد تسليم مهام في نواة',
    text: `أهلًا ${name}\n\n${items.map((i) => `• ${i.title} (${i.project}) — ${label[i.kind][0]}: ${dayAr(i.due)}\n  ${appUrl()}/sections/${i.id}`).join('\n')}\n\nكل المواعيد: ${appUrl()}/deadlines\n\n---\n${items.map((i) => `• ${i.title} (${i.project}) — ${label[i.kind][1]}: ${dayEn(i.due)}`).join('\n')}\nAll deadlines: ${appUrl()}/deadlines` };
};

// someone wrote @name in a comment
const mentionMail = (to, name, actor, section, project, body, sectionId) => {
  const excerpt = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return { to, subject: `${actor} أشار إليك في تعليق — نواة`,
    text: `أهلًا ${name}\n\nأشار إليك ${actor} في تعليق على قسم «${section}» (${project}):\n\n«${excerpt}»\n\nللرد: ${appUrl()}/sections/${sectionId}#comments-card\n\n---\n${actor} mentioned you in a comment on "${section}" (${project}):\n"${excerpt}"\nReply: ${appUrl()}/sections/${sectionId}#comments-card` };
};

module.exports = { resetMail, mentionMail, dueMail, mailReady, appUrl, sendMail, codeMail, existsMail, inviteMail, joinMail, supervisorInviteMail, supervisorJoinMail };

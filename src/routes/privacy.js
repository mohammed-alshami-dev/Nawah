// Privacy and terms of use: what Nawah keeps, who else handles it, and how to have it removed.
// CONTACT_EMAIL (optional) is shown as the address for questions and deletion requests.
const express = require('express');
const { page, esc } = require('../views');

const router = express.Router();
const UPDATED = { ar: 'آخر تحديث: ديسمبر 2026', en: 'Last updated: December 2026' };

const AR = (contact) => `
<p class="mut">${UPDATED.ar}</p>
<p>نواة منصة لفرق مشاريع التخرج الجامعية: تقييم الفكرة، وتوزيع المهام، والمتابعة مع المشرف. هذه الصفحة تشرح بوضوح ما نحفظه ولماذا.</p>
<h2>ما الذي نحفظه</h2>
<ul>
<li><b>حسابك:</b> اسمك، وبريدك الإلكتروني، وتخصصك، ونبذتك ورابطك إن كتبتهما، وصورتك إن رفعتها. كلمة السر لا تُحفظ إلا مشفّرة (bcrypt) ولا يستطيع أحد قراءتها.</li>
<li><b>عمل فريقك:</b> فكرة المشروع، والأقسام ونصوصها وسجلّ نسخها، والتعليقات، والملفات والروابط، والمواعيد والإشعارات.</li>
<li><b>ملفات تعريف الارتباط (الكوكيز):</b> نستخدم فقط ما يلزم لعمل الموقع: جلسة الدخول، واللغة، والمشروع الحالي، ورابط فكرتك قبل إنشاء الحساب. لا نستخدم كوكيز إعلانات ولا تتبّع.</li>
<li><b>سجلات تقنية:</b> عنوان IP يُحفظ مشفّرًا (hash) لمنع إساءة الاستخدام، وسجلات أخطاء مختصرة لإصلاح المشاكل.</li>
</ul>
<h2>من يطّلع على بياناتك</h2>
<ul>
<li><b>فريقك ومشرفك</b> فقط يرون عمل مشروعكم وملفاتكم الشخصية. الفرق الأخرى لا ترى شيئًا من ذلك.</li>
<li><b>الذكاء الاصطناعي:</b> عند تقييم الفكرة أو التخطيط أو مساعد الكتابة، يُرسل النص المطلوب فقط إلى خدمة خارجية (Google Gemini، وGroq احتياطيًا). في الخطط المجانية قد يراجع موظفو المزوّد هذه النصوص لتحسين خدماتهم، فلا تكتب فيها أسماء أشخاص أو بيانات شخصية أو أسرارًا.</li>
<li><b>خدمات التشغيل:</b> الاستضافة (Render)، وقاعدة البيانات (Neon)، وإرسال البريد (Brevo). تعالج هذه الخدمات البيانات لتشغيل المنصة فقط.</li>
<li>لا نبيع بياناتك ولا نشاركها مع معلنين.</li>
</ul>
<h2>حقوقك</h2>
<ul>
<li>تستطيع تعديل بيانات ملفك وصورتك وكلمة السر في أي وقت من «ملفي الشخصي».</li>
<li><b>حذف الحساب:</b> تحذف حسابك بنفسك فورًا من «ملفي الشخصي» ثم «حذف حسابي»: يُحذف اسمك وبريدك وصورتك ونبذتك، ويُحذف فريقك ومشروعه إن لم يكن فيه عضو غيرك. ما كتبته في مشروع مشترك يبقى لفريقك باسم «حساب محذوف».</li>
<li>إن تعذّر عليك ذلك، أو أردت نسخة من بياناتك أو حذف مساهماتك من مشروع مشترك${contact ? `، راسلنا على <a href="mailto:${esc(contact)}"><bdi dir="ltr">${esc(contact)}</bdi></a>` : '، تواصل مع مدير المنصة'}، وننفّذ الطلب خلال 30 يومًا.</li>
</ul>
<h2>شروط الاستخدام</h2>
<ul>
<li>ما تكتبه وترفعه ملك لك ولفريقك، ونحن نحفظه ونعرضه لكم فقط لتشغيل المنصة.</li>
<li>لا تستخدم المنصة لرفع محتوى مسيء أو مخالف للقانون أو منتهك لحقوق غيرك، أو لمحاولة الوصول إلى بيانات فرق أخرى.</li>
<li>اقتراحات الذكاء الاصطناعي مساعدة وليست بديلًا عن عملك وتقدير مشرفك؛ راجعها قبل الاعتماد عليها، والتزم بسياسة جامعتك في استخدامه.</li>
<li>المنصة في مرحلة تجريبية مجانية، وقد تتغير مزاياها. احتفظ بنسخة من عملك المهم (التصدير إلى Word وPDF متاح).</li>
</ul>
${contact ? `<h2>تواصل معنا</h2><p>لأي سؤال أو ملاحظة: <a href="mailto:${esc(contact)}"><bdi dir="ltr">${esc(contact)}</bdi></a></p>` : ''}`;

const EN = (contact) => `
<p class="mut">${UPDATED.en}</p>
<p>Nawah is a platform for university graduation-project teams: idea assessment, task planning, and follow-up with a supervisor. This page explains plainly what we keep and why.</p>
<h2>What we keep</h2>
<ul>
<li><b>Your account:</b> your name, email, speciality, the bio and link you choose to add, and your photo if you upload one. Your password is only stored hashed (bcrypt); nobody can read it.</li>
<li><b>Your team's work:</b> the project idea, sections and their text and version history, comments, files and links, deadlines and notifications.</li>
<li><b>Cookies:</b> only what the site needs to work: your sign-in session, language, current project, and your idea's pass before you sign up. No advertising or tracking cookies.</li>
<li><b>Technical logs:</b> IP addresses are stored hashed to prevent abuse, plus short error logs to fix problems.</li>
</ul>
<h2>Who sees your data</h2>
<ul>
<li><b>Your team and supervisor</b> only see your project's work and your profile. Other teams see none of it.</li>
<li><b>AI:</b> when you assess an idea, plan, or use the writing assistant, only the text needed is sent to an external service (Google Gemini, with Groq as a fallback). On free plans the provider's staff may review this text to improve their services, so do not include people's names, personal data or secrets.</li>
<li><b>Service providers:</b> hosting (Render), database (Neon) and email delivery (Brevo) process data only to run the platform.</li>
<li>We do not sell your data or share it with advertisers.</li>
</ul>
<h2>Your rights</h2>
<ul>
<li>You can change your profile, photo and password at any time from "My profile".</li>
<li><b>Deleting your account:</b> do it yourself, at once, from "My profile" then "Delete my account": your name, email, photo and bio are deleted, and your team and its project too if nobody else is in it. What you wrote in a shared project stays for your team under "Deleted account".</li>
<li>If you cannot, or you want a copy of your data or your contributions removed from a shared project${contact ? `, write to <a href="mailto:${esc(contact)}">${esc(contact)}</a>` : ', contact the platform administrator'}; we act on it within 30 days.</li>
</ul>
<h2>Terms of use</h2>
<ul>
<li>What you write and upload belongs to you and your team; we store and show it to you only to run the platform.</li>
<li>Do not use the platform for abusive or illegal content, content that infringes others' rights, or attempts to reach other teams' data.</li>
<li>AI suggestions are help, not a substitute for your own work and your supervisor's judgement; review them before relying on them and follow your university's AI policy.</li>
<li>The platform is in a free beta and its features may change. Keep a copy of important work (Word and PDF export are available).</li>
</ul>
${contact ? `<h2>Contact</h2><p>Questions or feedback: <a href="mailto:${esc(contact)}">${esc(contact)}</a></p>` : ''}`;

router.get('/privacy', (req, res) => {
  const contact = String(process.env.CONTACT_EMAIL || '').trim();
  const en = req.lang === 'en';
  res.set('Cache-Control', 'public, max-age=3600').send(page(req, en ? 'Privacy & terms' : 'الخصوصية وشروط الاستخدام',
    `<article class="card legal"><h1>${en ? 'Privacy & terms of use' : 'الخصوصية وشروط الاستخدام'}</h1>${en ? EN(contact) : AR(contact)}
    <p class="legal-back"><a href="/">${en ? '← Back to Nawah' : 'العودة إلى نواة ←'}</a></p></article>`));
});
router.get('/terms', (req, res) => res.redirect(301, '/privacy'));

module.exports = router;

"use strict";
(() => {
const T={
ar:{nav1:"كيف يعمل",nav2:"المزايا",cta1:"ابدأ الآن",cta2:"اقترح فكرتك",cta3:"شاهد الآلية",
eyebrow:"لمشاريع التخرج",h1:"من فكرة التخرج إلى <em>خطة عمل واضحة</em> لفريقك",
lead:"اقترح فكرتك، وسنتحقق من فريقك، نقيّم قابلية التنفيذ والوقت المطلوب بمساعدة الذكاء الاصطناعي، ثم نوزّع الأدوار والمهام ونرتّب الاعتماديات بينها.",
boardAl:"معاينة للوحة المهام",bTitle:"مشروع التخرج",bProg:"٦٠٪ منجز",sTodo:"لم تبدأ",sDoing:"قيد العمل",sDone:"منجزة",
t1:"بناء واجهة تسجيل الدخول",dep1:"تعتمد على: API",t2:"تصميم قاعدة البيانات",t3:"بناء الـ API",t4:"تحليل المتطلبات",own:"مهمتي",
wT:"شاهد مشروعك يتشكّل لحظة بلحظة",wS:"من الفكرة إلى المهام والاعتماديات، كل شيء يمرّ عبر مسار واحد واضح.",wAl:"مخطط حيّ لمسار العمل",
n1:"الفكرة",n1s:"POST /idea",n2:"التحقق",n2s:"verify team",n3:"تقييم AI",n3s:"feasibility",n4s:"orchestrate",n5:"الأدوار",n5s:"assign",n6:"المهام",n6s:"track",n7:"الاعتماديات",n7s:"link",
runT:"قيد التشغيل",doneT:"اكتمل",
logs:["فكرة جديدة استُلمت · مشروع تخرج","✓ تم التحقق من 4 أعضاء في الفريق","✓ الفكرة قابلة للتنفيذ · ~10 أسابيع","محرك نواة يبني مسار العمل","✓ وُزّعت الأدوار: واجهة · خلفية · بيانات · توثيق","✓ أُنشئت 18 مهمة · الحالة: لم تبدأ","✓ ربط الاعتماديات · الواجهة ← تنتظر API"],
howT:"أربع خطوات إلى خارطة الطريق",howS:"من لحظة طرح الفكرة حتى يعرف كل فرد ماذا يفعل أولاً.",
s1t:"اقترح الفكرة",s1p:"اكتب فكرة مشروع تخرجك وأضف فريقك ليتم التحقق من الجميع.",
s2t:"قيّم الجدوى",s2p:"يحلل الذكاء الاصطناعي قابلية التنفيذ والوقت المتوقع والمتطلبات.",
s3t:"وزّع الأدوار",s3p:"تُحدَّد التخصصات والأدوار، وتُقترح خطوات العمل الأولى والثانية.",
s4t:"نفّذ وتابع",s4p:"كل عضو يرى مهامه ويحدّث حالتها، والفريق يرى الصورة كاملة.",
fT:"كل ما يحتاجه الفريق ليتحرك",fS:"نسخة مصغّرة ومركّزة، بلا تعقيد أدوات الإدارة الكبيرة.",
f1t:"تقييم الفكرة بالذكاء الاصطناعي",f1p:"هل الفكرة قابلة للتنفيذ؟ وكم تحتاج من الوقت؟ تعرف ذلك قبل أن تبدأ.",
f2t:"مسار عمل واضح",f2p:"الخطوة الأولى ثم الثانية، بترتيب منطقي يناسب فريقك.",
f3t:"أدوار وتخصصات",f3p:"يُعرَف دور كل عضو وتخصصه، وتُسند له المهام المناسبة.",
f4t:"اعتماديات المهام",f4p:"اعرف إن كانت مهمتك تنتظر زميلاً آخر أو تسير باستقلال.",
f5t:"فريق موثَّق",f5p:"الانضمام مشروط والتحقق من الأعضاء قبل بدء العمل.",
f6t:"مهامي وصلاحياتي",f6p:"لكل عضو مهامه وصلاحية عليها، مع خيار إظهارها لبقية الفريق، وحالتها: لم تبدأ / قيد العمل / منجزة.",
bandT:"جاهز لتحويل فكرتك إلى خطة؟",bandP:"ابدأ بفكرة واحدة، ودع نواة يرتّب الطريق لك ولفريقك.",foot:"نسخة أولية"},
en:{nav1:"How it works",nav2:"Features",cta1:"Get started",cta2:"Propose your idea",cta3:"See how it works",
eyebrow:"For graduation projects",h1:"From graduation idea to a <em>clear workflow</em> for your team",
lead:"Propose your idea. We verify your team, assess feasibility and time with AI, then assign roles and tasks and map the dependencies between them.",
boardAl:"Task board preview",bTitle:"Graduation project",bProg:"60% done",sTodo:"Not started",sDoing:"In progress",sDone:"Done",
t1:"Build login screen",dep1:"Depends on: API",t2:"Design database",t3:"Build the API",t4:"Requirements analysis",own:"My task",
wT:"Watch your project take shape, live",wS:"From idea to tasks and dependencies — everything flows through one clear path.",wAl:"Live workflow diagram",
n1:"Idea",n1s:"POST /idea",n2:"Verify",n2s:"verify team",n3:"AI check",n3s:"feasibility",n4s:"orchestrate",n5:"Roles",n5s:"assign",n6:"Tasks",n6s:"track",n7:"Dependencies",n7s:"link",
runT:"running",doneT:"done",
logs:["new idea received · graduation project","✓ 4 team members verified","✓ feasible · ~10 weeks estimated","Nawah engine building the workflow","✓ roles assigned: frontend · backend · data · docs","✓ 18 tasks created · status: not started","✓ dependencies linked · UI waits on API"],
howT:"Four steps to your roadmap",howS:"From the moment you pitch the idea until everyone knows what to do first.",
s1t:"Propose the idea",s1p:"Describe your graduation project and add your team so everyone is verified.",
s2t:"Assess feasibility",s2p:"AI analyses feasibility, estimated time and requirements.",
s3t:"Assign roles",s3p:"Specialities and roles are set, with suggested first and second steps.",
s4t:"Execute & track",s4p:"Each member sees and updates their tasks; the team sees the full picture.",
fT:"Everything a team needs to move",fS:"A focused, lightweight version — without the complexity of big management tools.",
f1t:"AI idea assessment",f1p:"Is it feasible? How long will it take? Know before you start.",
f2t:"A clear workflow",f2p:"First step, second step — in a logical order that fits your team.",
f3t:"Roles & specialities",f3p:"Each member's role and speciality is known, with fitting tasks assigned.",
f4t:"Task dependencies",f4p:"See whether your task waits on a teammate or runs independently.",
f5t:"Verified team",f5p:"Joining is required and members are verified before work begins.",
f6t:"My tasks & permissions",f6p:"Each member owns their tasks and can share them with the team. Status: not started / in progress / done.",
bandT:"Ready to turn your idea into a plan?",bandP:"Start with one idea and let Nawah map the path for you and your team.",foot:"Early preview"}
};
const X={
ar:{nav3:"الأسئلة الشائعة",ph:"اكتب فكرة مشروع تخرجك…",phAl:"فكرة مشروع التخرج",tryBtn:"جرّب التقييم",hint:"تجربة توضيحية: النتيجة مثال ثابت وليست تحليلاً حقيقياً لفكرتك.",empty:"اكتب فكرتك أولاً.",ex1:"تطبيق لحجز مواعيد العيادة الجامعية",ex2:"نظام ذكي لإدارة مواقف السيارات",
demoTag:"مثال توضيحي",r1:"الجدوى والمدة",r1v:"قابلة للتنفيذ مبدئياً · نحو 10 أسابيع لفريق من 4",r2:"الأدوار المقترحة",r2v:"واجهة أمامية · خلفية · قاعدة بيانات · تحليل وتوثيق",r3:"أول خطوتين",r3v:"1) تحليل المتطلبات<br>2) تصميم قاعدة البيانات",
dT:"اعرف مَن ينتظر مَن",dS:"مرّر على أي مهمة أو اضغطها: الإطار المتصل المحايد لما تعتمد عليه، والأزرق المتقطّع لما ينتظرها.",dHint:"اختر مهمة لعرض اعتمادياتها.",need:"تنتظر",blocks:"ينتظرها",none:"لا شيء",
tasks:{req:["تحليل المتطلبات","التحليل"],db:["تصميم قاعدة البيانات","البيانات"],ux:["تصميم الواجهات","التصميم"],api:["بناء الـ API","الخلفية"],ui:["برمجة الواجهة","الأمامية"],test:["الاختبار والدمج","الفريق"],doc:["التوثيق","التوثيق"]},
rT:"كل دور يرى ما يخصّه",rS:"منصة واحدة، ومنظور مختلف لكل عضو.",
roles:[["قائد الفريق",["يرى تقدّم المشروع","يعرف المهام المتوقفة وسبب توقفها","يتابع انضمام الأعضاء"]],["المطوّر",["يرى مهامه وحالتها","يعرف إن كانت مهمته تنتظر زميلاً","يحدّث الحالة ويقرر إظهارها للفريق"]],["المصمم",["يرى مهام التصميم الخاصة به","يعرف من ينتظر تسليمه","يشارك تقدّمه مع الفريق"]]],
cT:"من فوضى المحادثات إلى صورة واضحة",cS:"مثال على ما يتغيّر حين يكون لكل مهمة صاحب وحالة.",before:"قبل: مجموعة المحادثة",after:"بعد: نواة",
msgs:["مين ماسك قاعدة البيانات؟","مش أنا، فكرتها معك","وقف شغلي، بستنى الـ API","أي API؟","التسليم بعد أسبوع!!"],
rows:[["قاعدة البيانات · أحمد","منجزة"],["بناء الـ API · محمد","قيد العمل"],["برمجة الواجهة · سارة","تنتظر API"],["التوثيق · ليان","لم تبدأ"]],
qT:"أسئلة شائعة",qa:[["لمن المنصة؟","للطلاب الذين يعملون على مشروع تخرج مع فريقهم."],["هل يلزم انضمام الفريق؟","نعم، ينضم الطالب مع فريقه ويتم التحقق منهم قبل بدء العمل."],["ماذا يقدّم الذكاء الاصطناعي؟","يساعد في تقدير قابلية التنفيذ والمدة ومسار العمل والمتطلبات. هي تقديرات تساعد الفريق على القرار."],["هل يرى الفريق مهامي؟","لكل عضو مهامه وصلاحيته عليها، مع إمكانية إظهارها لبقية الفريق."]]},
en:{nav3:"FAQ",ph:"Describe your graduation idea…",phAl:"Graduation project idea",tryBtn:"Try it",hint:"Demo only: the result is a fixed example, not a real analysis of your idea.",empty:"Type your idea first.",ex1:"University clinic booking app",ex2:"Smart parking management system",
demoTag:"Illustrative example",r1:"Feasibility & time",r1v:"Looks feasible · about 10 weeks for a team of 4",r2:"Suggested roles",r2v:"Frontend · Backend · Database · Analysis & docs",r3:"First two steps",r3v:"1) Requirements analysis<br>2) Database design",
dT:"Know who is waiting on whom",dS:"Hover or tap a task: a neutral solid border marks what it depends on, a blue dashed one what waits for it.",dHint:"Pick a task to see its dependencies.",need:"Waits on",blocks:"Blocks",none:"nothing",
tasks:{req:["Requirements","Analysis"],db:["Database design","Data"],ux:["UI design","Design"],api:["Build the API","Backend"],ui:["Build the UI","Frontend"],test:["Testing & integration","Team"],doc:["Documentation","Docs"]},
rT:"Each role sees what matters to it",rS:"One platform, a different view for every member.",
roles:[["Team lead",["Sees project progress","Knows which tasks are blocked and why","Tracks members joining"]],["Developer",["Sees own tasks and status","Knows if a task waits on a teammate","Updates status and chooses to share it"]],["Designer",["Sees own design tasks","Knows who is waiting for the handoff","Shares progress with the team"]]],
cT:"From chat chaos to a clear picture",cS:"An example of what changes when every task has an owner and a status.",before:"Before: group chat",after:"After: Nawah",
msgs:["Who has the database?","Not me, I thought you did","I'm stuck waiting for the API","What API?","Deadline is in a week!!"],
rows:[["Database · Ahmad","Done"],["API · Mohammad","In progress"],["UI · Sara","Waits on API"],["Docs · Layan","Not started"]],
qT:"Frequently asked questions",qa:[["Who is it for?","Students working on a graduation project with their team."],["Must the whole team join?","Yes, the student joins with the team, and members are verified before work starts."],["What does the AI do?","It helps estimate feasibility, time, workflow and requirements. These are estimates to support the team's decision."],["Can the team see my tasks?","Each member controls their own tasks and can show them to the rest of the team."]]}};
for(const k in X)Object.assign(T[k],X[k]);
Object.assign(T.ar,{brand:"نواة",signin:"دخول",bandBtn:"أنشئ حساب فريقك",rcta:"للحصول على خطة لفكرتك أنت، أنشئ حساب فريقك واستخدم مساعد التخطيط."});
Object.assign(T.ar,{cta1:"قيّم فكرتك",heroBtn:"قيّم فكرتك مجانًا",heroNote:"اكتب فكرتك واحصل على نسخة مصغّرة من خطتها خلال ثوانٍ.",bandBtn:"قيّم فكرتك الآن",
iT:"قيّم فكرة مشروعك الآن",iS:"أخبرنا عن مشروعك ونعرض لك نسخة مصغّرة من خطته. إن أعجبتك، اطلب فتح مسارك الكامل.",
fTitle:"اسم الفكرة",fDesc:"صف الفكرة: ما المشكلة، ومن المستخدمون، وما أهم الوظائف؟",fWeeks:"كم أسبوعًا لديكم حتى التسليم؟",fSize:"عدد أعضاء الفريق",fSpec:"تخصصات الفريق (اختر ما ينطبق)",fTech:"تقنيات تعرفونها أو ترغبون بها (اختياري)",
fNote:"إنشاء الحساب متاح فقط بعد تقييم فكرتك. يُرسل ما تكتبه إلى خدمة ذكاء اصطناعي خارجية. في الخطط المجانية قد يراجع موظفو المزوّد النصوص، فلا تكتب أسماء أو بيانات شخصية أو أسرارًا.",fConsent:"فهمت وأوافق",privacy:"الخصوصية والشروط",privacyRead:"(اقرأ سياسة الخصوصية)",fGo:"قيّم فكرتي",wait:"لحظة…",
pTag:"نسخة مصغّرة",pPhases:"مراحل المشروع",pFirst:"أولى المهام",weeks:"أسبوعًا",tasksWord:"المهام",days:"أيام",
feas:{feasible:"قابلة للتنفيذ",needs_scope:"تحتاج إلى تضييق النطاق",hard:"صعبة بالمدة والفريق الحاليين"},
lockedLine:"مهام أخرى عددها {n}، وارتباطات بين المهام عددها {l}، مع توزيع الأدوار، تظهر في مسارك الكامل:",
rT:"هل أعجبتك الخطة؟",rS:"أنشئ حسابك الآن: أضف أعضاء فريقك وتخصصاتهم، فتُبنى خطتك الكاملة عليهم لتراجعها وتعتمدها، وتصلهم الدعوات تلقائيًا.",rName:"اسمك",rEmail:"بريدك الإلكتروني",rSpec:"تخصصك",rPick:"اختر تخصصك",rPhone:"رقم واتساب (اختياري)",rUni:"الجامعة (اختياري)",
rConsent:"أوافق على أن تراجع الإدارة بياناتي وتراسلني على بريدي",rGo:"أنشئ حسابي وافتح الخطة كاملة",rDone:"وصلنا طلبك. سنراجعه ونرسل لك بريدًا فيه بيانات الدخول عند قبوله.",
specs:{frontend:"واجهات أمامية",backend:"خلفية",mobile:"تطبيقات جوال",database:"قواعد بيانات",design:"تصميم",analysis:"تحليل وتوثيق",ai:"ذكاء اصطناعي",other:"آخر"},
e_input:"راجع الحقول: الوصف 30 حرفًا على الأقل، ولا بد من الموافقة.",e_quota:"بلغ التقييم المجاني حدّه لهذا اليوم. حاول غدًا.",e_busy:"الخدمة مشغولة الآن. حاول بعد قليل.",e_closed:"التقييم غير متاح حاليًا.",captcha:"تحقق سريع: أكّد أنك لست برنامجًا آليًا، ثم اضغط «قيّم فكرتي» مرة أخرى.",saved:"حفظنا فكرتك ✓ التقييم الآلي مزدحم الآن، فستُبنى خطتك داخل حسابك. ننقلك لإنشاء الحساب…",e_net:"تعذّر الاتصال. تحقق من الإنترنت وحاول مجددًا."});
Object.assign(T.en,{cta1:"Assess your idea",heroBtn:"Assess your idea for free",heroNote:"Describe your idea and get a mini preview of its plan in seconds.",bandBtn:"Assess your idea now",
iT:"Assess your project idea now",iS:"Tell us about your project and we show a mini preview of its plan. If you like it, request your full workflow.",
fTitle:"Idea name",fDesc:"Describe it: what problem, which users, and the main features?",fWeeks:"How many weeks until the deadline?",fSize:"Team size",fSpec:"Team specialities (pick what applies)",fTech:"Technologies you know or want (optional)",
fNote:"You can create an account only after your idea is assessed. What you write is sent to an external AI service. On free plans the provider's staff may review the text, so do not include names, personal data or secrets.",fConsent:"I understand and agree",privacy:"Privacy & terms",privacyRead:"(read the privacy policy)",fGo:"Assess my idea",wait:"One moment…",
pTag:"Mini preview",pPhases:"Project phases",pFirst:"First tasks",weeks:"weeks",tasksWord:"Tasks",days:"days",
feas:{feasible:"Feasible",needs_scope:"Needs a narrower scope",hard:"Hard with this time and team"},
lockedLine:"Plus {n} more tasks and {l} links between them, with roles assigned, in your full workflow:",
rT:"Like the plan?",rS:"Create your account now: add your teammates and their specialities, the full plan is built on them for you to review and approve, and their invitations go out automatically.",rName:"Your name",rEmail:"Your email",rSpec:"Your speciality",rPick:"Choose your speciality",rPhone:"WhatsApp number (optional)",rUni:"University (optional)",
rConsent:"I agree that the team reviews my details and emails me",rGo:"Create my account and open the full plan",rDone:"We got your request. We will review it and email your sign-in details once it is approved.",
specs:{frontend:"Frontend",backend:"Backend",mobile:"Mobile apps",database:"Databases",design:"Design",analysis:"Analysis & docs",ai:"AI",other:"Other"},
e_input:"Check the fields: the description needs 30 characters and you must agree.",e_quota:"The free assessment limit for today has been reached. Try tomorrow.",e_busy:"The service is busy. Try again shortly.",e_closed:"Assessment is not available right now.",captcha:"Quick check: confirm you are not a bot, then press the button again.",saved:"Your idea is saved ✓ The AI assessment is busy right now, so your plan will be built inside your account. Taking you to sign up…",e_net:"Connection failed. Check your internet and try again."});
Object.assign(T.ar,{bHead:"معاينة للوحة المهام",w1:"سارة · واجهات",w2:"أحمد · بيانات",w3:"محمد · خلفية",w4:"ليان · تحليل",phTitle:"تطبيق لحجز مواعيد العيادة الجامعية",aiTag:"ذكاء اصطناعي",donut:"٨٢٪",donutAl:"مثال: درجة جدوى 82٪",roT:"كل دور يرى ما يخصّه",roS:"منصة واحدة، ومنظور مختلف لكل عضو.",n1s:"فكرة جديدة",n2s:"الفريق موثّق",n3s:"الجدوى والمدة",n4s:"المحرك",n5s:"حسب التخصص",n6s:"18 مهمة",n7s:"من ينتظر من",sample:{title:"تطبيق لحجز مواعيد العيادة الجامعية",feasibility:"feasible",weeks:10,phases:["التحليل","التصميم","التطوير","الاختبار"]},sampleLocked:"مهام أخرى وارتباطات بين المهام، مع توزيع الأدوار، تظهر في مسارك الكامل.",fNote:"إنشاء الحساب متاح فقط بعد تقييم فكرتك. يُرسل ما تكتبه إلى خدمة ذكاء اصطناعي خارجية، فلا تكتب أسماء أو بيانات شخصية أو أسرارًا."});
Object.assign(T.en,{bHead:"Task board preview",w1:"Sara · UI",w2:"Ahmad · Data",w3:"Mohammad · Backend",w4:"Layan · Analysis",phTitle:"University clinic booking app",aiTag:"AI",donut:"82%",donutAl:"Example: feasibility score 82%",roT:"Each role sees what matters to it",roS:"One platform, a different view for every member.",n1s:"new idea",n2s:"team verified",n3s:"feasibility & time",n4s:"the engine",n5s:"by speciality",n6s:"18 tasks",n7s:"who waits on whom",sample:{title:"University clinic booking app",feasibility:"feasible",weeks:10,phases:["Analysis","Design","Development","Testing"]},sampleLocked:"More tasks and the links between them, with roles assigned, appear in your full workflow.",fNote:"You can create an account only after your idea is assessed. What you write is sent to an external AI service, so do not include names, personal data or secrets."});
Object.assign(T.en,{brand:"Nawah",signin:"Sign in",bandBtn:"Create your team account",rcta:"For a plan based on your own idea, create your team account and use the planning assistant."});
let L="ar";
L=document.documentElement.lang==="en"?"en":"ar"; // the server sets it from the same cookie the platform uses
function apply(){
  const d=T[L];
  document.documentElement.lang=L;document.documentElement.dir=L==="ar"?"rtl":"ltr";
  document.querySelectorAll("[data-i]").forEach(n=>n.innerHTML=d[n.dataset.i]);
  document.querySelectorAll("[data-al]").forEach(n=>n.setAttribute("aria-label",d[n.dataset.al]));
  document.getElementById("lang").textContent=L==="ar"?"EN":"عربي";
  document.cookie="lang="+L+"; Path=/; Max-Age=31536000; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");
}
/* live workflow */
const order=["idea","ver","ai","hub","roles","tasks","deps"];
const edges={ver:["p-idea-ver"],ai:["p-ver-ai"],hub:["p-ver-hub"],roles:["p-hub-roles"],tasks:["p-hub-tasks"],deps:["p-hub-deps"]};
const logsEl=document.getElementById("logs"),runEl=document.getElementById("runlbl");
const reduce=matchMedia("(prefers-reduced-motion:reduce)").matches;
let step=0,shown=[];
const clk=()=>new Date().toLocaleTimeString("en-GB");
function render(){
  const msgs=T[L].logs;
  logsEl.innerHTML=shown.map(i=>`<div dir="auto" class="${msgs[i].startsWith("✓")?"ok":""}">${msgs[i].startsWith("✓")?"":"▸ "}${msgs[i]}</div>`).join("");
}
const logT={};
function tick(){
  const id=order[step];
  document.querySelectorAll(".node").forEach(n=>n.classList.toggle("on",n.id==="n-"+id));
  document.querySelectorAll("#canvas path").forEach(p=>p.classList.remove("hot"));
  (edges[id]||[]).forEach(e=>document.getElementById(e).classList.add("hot"));
  if(step===0){shown=[];}
  logT[step]=clk();shown.push(step);
  render();
  runEl.textContent=step===order.length-1?T[L].doneT:T[L].runT;
  step=(step+1)%order.length;
}
let timer;
function start(){clearInterval(timer);step=0;tick();if(!reduce)timer=setInterval(tick,1800);else{for(let i=1;i<order.length;i++)tick()}}
/* interactive parts */
const $=i=>document.getElementById(i);
const need={req:[],db:["req"],ux:["req"],api:["db"],ui:["ux","api"],test:["ui","api"],doc:["req"]};
let pick="api",role=0;
const names=a=>a.length?a.map(k=>T[L].tasks[k][0]).join(L==="ar"?"، ":", "):T[L].none;
function focusTask(id){
  pick=id;const g=$("dgrid");g.classList.toggle("focus",!!id);
  g.querySelectorAll(".dtask").forEach(b=>{const k=b.dataset.k;b.classList.toggle("sel",k===id);b.classList.toggle("pre",!!id&&need[id].includes(k));b.classList.toggle("post",!!id&&need[k].includes(id));b.setAttribute("aria-pressed",k===id)});
  $("dinfo").innerHTML=id?`<b>${T[L].tasks[id][0]}</b> · ${T[L].need}: ${names(need[id])} · ${T[L].blocks}: ${names(Object.keys(need).filter(k=>need[k].includes(id)))}`:T[L].dHint;
}
function showRole(i){
  role=i;
  $("tabs").querySelectorAll(".tab").forEach((b,j)=>b.setAttribute("aria-selected",j===i));
  $("panel").innerHTML=`<h3>${T[L].roles[i][0]}</h3><ul>${T[L].roles[i][1].map(x=>`<li>${x}</li>`).join("")}</ul>`;
}
function extras(){
  const d=T[L];
  document.querySelectorAll("[data-ph]").forEach(n=>n.placeholder=d[n.dataset.ph]);
  $("dgrid").innerHTML=["req","db","ux","api","ui","test","doc"].map(k=>`<button type="button" class="dtask" data-k="${k}">${d.tasks[k][0]}<small>${d.tasks[k][1]}</small></button>`).join("");
  $("dgrid").querySelectorAll(".dtask").forEach(b=>{b.onmouseenter=b.onfocus=b.onclick=()=>focusTask(b.dataset.k)});
  focusTask(pick);
  $("tabs").innerHTML=d.roles.map(r=>`<button type="button" role="tab" class="tab">${r[0]}</button>`).join("");
  $("tabs").querySelectorAll(".tab").forEach((b,i)=>b.onclick=()=>showRole(i));
  showRole(role);
  $("msgs").innerHTML=d.msgs.map(m=>`<div class="msg">${m}</div>`).join("");
  $("rows").innerHTML=d.rows.map((r,i)=>`<div class="row"><span>${r[0]}</span><span class="st ${["done","doing","wait","todo"][i]}">${r[1]}</span></div>`).join("");
  $("qa").innerHTML=d.qa.map((q,i)=>`<details${i<2?" open":""}><summary>${q[0]}</summary><p>${q[1]}</p></details>`).join("");
  buildSpecs();if(lastPreview)showPreview(lastPreview);else showSample();
}
const SPEC_KEYS=["frontend","backend","mobile","database","design","analysis","ai","other"];
let assessTitle="",lastPreview=null,sending=false;
const say=(id,t,good)=>{const n=$(id);n.textContent=t||"";n.classList.toggle("good",!!good)};
function buildSpecs(){
  const box=$("specs"),keep=new Set([...box.querySelectorAll("input:checked")].map(i=>i.value));
  box.textContent="";
  SPEC_KEYS.forEach(k=>{const l=document.createElement("label"),i=document.createElement("input"),s=document.createElement("span");
    l.className="chipcheck";i.type="checkbox";i.name="specialties";i.value=k;i.checked=keep.has(k);s.textContent=T[L].specs[k];l.append(i,s);box.append(l)});
}
function item(list,text,extra){const li=document.createElement("li");li.textContent=text;if(extra){const s=document.createElement("small");s.textContent=extra;li.append(s)}list.append(li)}
function showSample(){
  const d=T[L],s=d.sample;
  $("preview").classList.add("sample");
  $("pTitle").textContent=s.title;
  $("pFeas").textContent=d.feas[s.feasibility];$("pFeas").className="pill done";
  $("pWeeks").textContent=s.weeks+" "+(L==="ar"?"أسابيع":"weeks");
  $("pSummary").textContent="";$("pTasks").textContent="";$("pTasksHead").hidden=true;
  const ph=$("pPhaseList");ph.textContent="";s.phases.forEach(n=>item(ph,n));
  $("pLocked").textContent=d.sampleLocked;
  $("pGo").setAttribute("href","#assessForm");
}
function showPreview(p){
  lastPreview=p;const d=T[L];
  $("preview").classList.remove("sample");$("pTasksHead").hidden=false;$("pGo").setAttribute("href","/register");
  $("pTitle").textContent=assessTitle;
  $("pFeas").textContent=d.feas[p.feasibility]||"";$("pFeas").className="pill "+(p.feasibility==="feasible"?"done":"review");$("pWeeks").className="pill";
  $("pWeeks").textContent=p.weeks+" "+d.weeks;
  $("pCount").textContent=d.tasksWord+": "+p.total;
  $("pSummary").textContent=p.summary;
  const ph=$("pPhaseList"),tk=$("pTasks"),lk=$("pLocked");
  ph.textContent="";tk.textContent="";lk.textContent="";
  p.phases.forEach(n=>item(ph,n));
  p.tasks.forEach(t=>item(tk,t.title,t.days+" "+d.days));
  if(p.locked>0){
    const head=document.createElement("p");head.textContent=d.lockedLine.replace("{n}",p.locked).replace("{l}",p.links);lk.append(head);
    for(let i=0;i<Math.min(p.locked,3);i++){const bar=document.createElement("div");bar.className="lockbar";lk.append(bar)}
  }
}
async function post(url,form){
  const res=await fetch(url,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams(new FormData(form))});
  let data={};try{data=await res.json()}catch(e){}
  return {ok:res.ok,data};
}
// Cloudflare's human check, loaded only when the server asks for it (a busy network)
function human(form,sitekey){
  let box=form.querySelector(".cf-turnstile");
  if(box){if(window.turnstile)window.turnstile.reset(box);return}
  box=document.createElement("div");box.className="cf-turnstile";form.querySelector("[type=submit]").before(box);
  const draw=()=>window.turnstile.render(box,{sitekey,language:L});
  if(window.turnstile)return draw();
  const s=document.createElement("script");s.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";s.async=true;s.onload=draw;document.head.append(s);
}
async function submit(form,url,btnId,msgId,label,done){
  if(sending)return;
  if(!form.reportValidity())return;
  const btn=$(btnId);sending=true;btn.disabled=true;btn.textContent=T[L].wait;say(msgId,"");
  try{
    const {ok,data}=await post(url,form);
    if(ok)done(data);else if(data.error==="captcha"){human(form,data.sitekey);say(msgId,T[L].captcha)}else say(msgId,T[L]["e_"+(data.error||"net")]||T[L].e_net);
  }catch(e){say(msgId,T[L].e_net)}
  finally{sending=false;btn.disabled=false;btn.textContent=T[L][label]}
}
$("pGo").onclick=e=>{if($("preview").classList.contains("sample")){e.preventDefault();const t=$("assessForm").elements.title;t.focus();t.scrollIntoView({behavior:"smooth",block:"center"})}};
$("assessForm").onsubmit=e=>{e.preventDefault();const f=e.target;
  submit(f,"/api/assess","assessBtn","assessMsg","fGo",data=>{if(!data.preview){say("assessMsg",T[L].saved,true);setTimeout(()=>{location.href="/register"},2200);return}assessTitle=f.elements.title.value.trim();showPreview(data.preview);$("preview").scrollIntoView({behavior:"smooth",block:"start"})})};
document.getElementById("lang").onclick=()=>{L=L==="ar"?"en":"ar";apply();extras();render();runEl.textContent=T[L].runT};
const root=document.documentElement,themeBtn=document.getElementById("theme");
function setTheme(t){
  root.dataset.theme=t;
  const l=t==="dark"?"Light mode / الوضع الفاتح":"Dark mode / الوضع الداكن";
  themeBtn.setAttribute("aria-label",l);themeBtn.title=l;
  try{localStorage.setItem("tendro-theme",t)}catch(e){}
}
let saved="light";try{saved=localStorage.getItem("tendro-theme")||"light"}catch(e){}
setTheme(saved);
themeBtn.onclick=()=>setTheme(root.dataset.theme==="dark"?"light":"dark");
apply();extras();start();
})();

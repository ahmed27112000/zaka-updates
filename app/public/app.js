const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// بند 2.17.1: شارة الإصدار في الواجهة بتتحدّث من السيرفر نفسه
function paintVersion(st) {
  const el = document.getElementById('verBadge');
  if (!el) return;
  const v = (st && st.version) || '';
  if (v) el.textContent = 'v' + v;
}

function toast(msg, ms) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.style.display = 'block';
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => { t.classList.remove('show'); t.style.display = 'none'; }, ms || 3200);
}

// بند 2.17.4: أي رسالة غريبة (رموز أو stack) تتحول لرسالة عربية مفهومة
function humanError(msg) {
  const raw = String(msg == null ? '' : msg);
  if (/[\u0600-\u06FF]/.test(raw)) return raw;                 // عربي واضح
  if (/^[\x20-\x7E\r\n\t]*$/.test(raw) && raw.length < 120) return raw;  // إنجليزي قصير مفهوم
  return 'حصل خطأ غير متوقع — كود: ' + raw.slice(0, 60);
}

async function api(url, opts) {
  const r = await fetch(url, opts);
  let j = {};
  try { j = await r.json(); } catch (e) {}
  if (!r.ok) {
    const err = new Error(humanError(j.error || ('خطأ ' + r.status)));
    err.status = r.status;
    err.body = j;
    throw err;
  }
  return j;
}

// ---------- Tabs ----------
// بند 2.18: التنقل بين الأقسام من الشريط الجانبي من غير إعادة تحميل للصفحة.
// كل قسم بيعمل نفس التحميل اللي كان بيعمله قبل كده بالظبط.
const TABS = ['senders', 'data', 'images', 'order', 'qr', 'grading', 'assign', 'send', 'report', 'settings'];

function showTab(name) {
  if (TABS.indexOf(name) < 0) name = 'senders';
  const btn = document.querySelector('nav button[data-tab="' + name + '"]');
  const sec = $('tab-' + name);
  if (!btn || !sec) return;
  document.querySelectorAll('nav button').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('section').forEach(x => x.classList.remove('active'));
  btn.classList.add('active');
  sec.classList.add('active');
  // جوّه تبويب التصحيح نفسه مفيش داعي لزرار «افتح التصحيح»
  if ($('gbOpen')) $('gbOpen').style.display = (name === 'grading') ? 'none' : '';
  try { history.replaceState(null, '', location.pathname + (name === 'senders' ? '' : '?tab=' + name)); } catch (e) {}
  if (name === 'data') loadStudents();
  if (name === 'images') loadImages();
  if (name === 'order') loadGroups();
  if (name === 'qr') loadQrMeta();
  if (name === 'grading') loadGrading();
  if (name === 'assign') { refresh(); loadAssignOverview(); }
  if (name === 'send') { loadScopeMeta(); refresh(); }
  if (name === 'settings') { refresh(); paintThemeInfo(); loadClockInfo(); }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.querySelectorAll('nav button').forEach(b => {
  b.onclick = () => showTab(b.dataset.tab);
});

// أيقونة SVG خطية من السبرايت اللي في index.html
function icon(name, cls) {
  return '<svg class="' + (cls || 'ic') + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
}

// ---------- الثيم (فاتح/مظلم) — بيتحفظ في المتصفح ويرجع زي ما هو ----------
const THEME_KEY = 'zaka.theme';

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function paintThemeInfo() {
  const t = currentTheme();
  if ($('themeLabel')) $('themeLabel').textContent = t === 'dark' ? 'الوضع الفاتح' : 'الوضع المظلم';
  if ($('themeIc')) $('themeIc').innerHTML = t === 'dark' ? icon('sun') : icon('moon');
  if ($('themeInfo')) $('themeInfo').textContent = t === 'dark' ? 'الوضع المظلم شغال — ومحفوظ' : 'الوضع الفاتح شغال — ومحفوظ';
}

function setTheme(t) {
  t = (t === 'dark') ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
  paintThemeInfo();
}

function toggleTheme() {
  setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
}

// ---------- الشرح الطويل في «؟» ----------
const HELP = {
  grading: ['التصحيح — إزاي بيشتغل', '<p>الطريق كله أربع خطوات: <b>١)</b> ارفع نموذج الإجابة وحدّد عدد أسئلة كل نوع ودرجة كل سؤال. <b>٢)</b> ارفع ورق الطلبة (PDF أو صور) — البرنامج بيقرا الـQR على كل ورقة ويعرف صاحبها، وكل الصفحات اللي بعد الـQR بتتحسب على نفس الطالب لحد الـQR اللي بعده. <b>٣)</b> صدّر حزمة التصحيح وابعتها، ولما يرجعللك ملف الرجوع استورده. <b>٤)</b> الكشف النهائي: Excel وPDF، والدرجة تروح مع صور الامتحان لولي الأمر.</p>' +
    '<p>الموضوعي بيتصحح صح/غلط بس (مفيش أنصاف)، والمقالي بيتقيّم صفر أو نص أو كامل — أي كسر تاني بيترفض والسبب بيظهر بالعربي.</p>' +
    '<p>الصور اللي بتتبعت لولي الأمر هي نفس ورقة ابنه اللي اتجابت بالسكانر، والبرنامج بيرسم عليها العلامات (صح/غلط + درجة السؤال + سبب الغلط) — مفيش أي إعادة توليد للورقة.</p>'],
  grkey: ['نموذج الإجابة ودرجات الأسئلة', '<p>ارفع نموذج الإجابة (PDF أو صور) — بيتحفظ جوه الحزمة اللي بتتبعت للتصحيح، ومش شرط يكون نص.</p>' +
    '<p>بعد كده حدّد عدد أسئلة كل نوع ودرجة السؤال، واضغط «اعمل جدول الأسئلة». الجدول بيدي كل سؤال رقم ورا التاني، وتقدر تعدّل درجة أي سؤال لوحده أو تكتب إجابته الصحيحة.</p>' +
    '<p>الإجابة الصحيحة للموضوعي: اختيار من متعدد (أ/ب/ج/د أو 1/2/3/4)، صح/خطأ (✓ أو ✗)، كمّل (النص). لو للسؤال أكتر من إجابة مقبولة اكتبهم بعلامة | بينهم.</p>'],
  grpages: ['ورق الطلبة', '<p>ارفع ملف PDF واحد فيه كل الأوراق أو صور متعددة. البرنامج بيقرا كود الـQR اللي في الركن الأيمن العلوي (2.6×2.6 سم، حرفه الأيمن 1.8 سم من حد الورقة، وحرفه العلوي 3.5 سم من أعلى الورقة).</p>' +
    '<p>أول QR = طالب جديد، وكل الصفحات اللي بعده لحد الـQR التالي بتتحسب على نفس الطالب. الورقة اللي الـQR بتاعها مش مقروء بتظهر في «غير معروف» في تبويب أكواد QR، ومابتدخلش التصحيح.</p>' +
    '<p>لو الورق اتصور قبل كده في تبويب أكواد QR، مش محتاج ترفعه تاني — اضغط «حدّث عدد الأوراق».</p>'],
  grpack: ['حزمة التصحيح والرجوع', '<p>الحزمة فيها: صور أوراق الطلبة + بيان الطلبة والأسئلة ودرجاتها + نموذج الإجابة + نموذج ملف الرجوع. بتتقسم أجزاء كل جزء أقل من 18 ميجا عشان تتبعت في الشات عادي.</p>' +
    '<p>ملف الرجوع JSON فيه لكل طالب: إجاباته الموضوعية، وتقدير المقالي (zero/half/full)، ولكل سؤال مكان العلامة على الصفحة وسبب الغلط. البرنامج بيحسب الدرجات بنفسه من الملف ده.</p>' +
    '<p>شكل الملف مكتوب تحت بالحرف، وفيه نموذج فاضي بتنزّله لو حبيت.</p>'],
  grsheet: ['الكشف النهائي', '<p>بعد الاستيراد بتشوف درجة كل طالب ونسبتها، وتصدّر كشف Excel (كشف + تفصيل كل سؤال) أو PDF جاهز للطبع.</p>' +
    '<p>الإرسال بيبعت الصور المصححة (الورقة الأصلية وعليها العلامات) ومعاها سطر الدرجة: «شيت [الطالب] — امتحان [الامتحان] — الدرجة: [الدرجة] من [النهائية]».</p>'],

  intro: ['إزاي البرنامج بيشتغل', '<p>البرنامج بيمشي في ٤ خطوات بالترتيب: <b>الأرقام</b> (تربط رقم واتساب أو أكتر) ← <b>البيانات</b> (ترفع ملف الطلاب) ← <b>الصور</b> (ترفع شيت كل طالب) ← <b>الإرسال</b> (بيبعت لكل ولي أمر شيت ابنه مع رسالة).</p>' +
    '<p>الأقسام التانية مساعدة: <b>ترتيب مجموعة</b> لترتيب صور مجموعة واحدة بالترتيب، <b>أكواد QR</b> لقراءة ورق الإجابة والامتحانات المخصصة، <b>التوزيع</b> لتقسيم أولياء الأمور على الأرقام، <b>التقرير</b> لملف Excel بكل اللي اتبعت، و<b>الإعدادات</b> للمظهر وإرشادات التشغيل الآمن.</p>' +
    '<p>الشريط الجانبي بيفتح كل قسم من غير ما الصفحة تعيد التحميل، والوضع الفاتح/المظلم بيتحفظ ويرجع زي ما هو لما تفتح البرنامج تاني.</p>'],
  addnum: ['إضافة رقم وربطه بواتساب', '<p>اكتب رقم الموبايل بالشكل <b dir="ltr">01xxxxxxxxx</b> واسم الرقم (زي «مستر أحمد»)، وبعدين اضغط <b>ربط</b>.</p>' +
    '<p>هيطلعلك كود ٨ حروف: افتح واتساب على الموبايل ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز ← «الربط بكود» ← اكتب الكود.</p>' +
    '<p>الكارت بيعرض حالة الرقم، وعدد المثبتين عليه، وعدد الرسايل اللي اتبعتت النهاردة من حدّه اليومي.</p>'],
  proxy: ['بروكسي لكل رقم (اختياري)', '<p>لو عايز رقم معيّن يشتغل من شبكة تانية، اكتب جنبه بروكسي بالشكل <b dir="ltr">http://IP:PORT</b> أو <b dir="ltr">https://IP:PORT</b> أو <b dir="ltr">socks5://IP:PORT</b>، وبعدها دوس «اختبار اتصال» واتأكد إنه شغال قبل ما تربط الرقم. سيب الخانة فاضية = الرقم شغال مباشر زي الأول، والبرنامج مابيغيّرش أي حاجة لوحده.</p>' +
    '<p>⚠️ بصراحة: البروكسي المجاني أو VPN العادي بيزوّد الشك والحظر بدل ما يقلله، وبعض البروكسيات بتبطّأ الإرسال أو تفصل. الأفضل بروكسي ثابت (سكني/residential) ومخصص لكل رقم لوحده، مش بروكسي متغيّر بيتشارك فيه ناس كتير.</p>' +
    '<p>لو البروكسي غلط أو وقع، الرقم بيقف فورًا ويقولك السبب — مابيتعلّقش ومابيكمّلش اتصال مباشر من غير ما تعرف.</p>'],
  import: ['استيراد ملف الطلاب', '<p>الملف Excel أو CSV، والأعمدة: <b>كود الطالب | اسم الطالب | الصف | المجموعة | رقم ولي الأمر</b>.</p>' +
    '<p><b>إضافة/تحديث بس:</b> بيضيف الجديد ويحدّث الموجود، ومابيمسحش حد.</p>' +
    '<p><b>استبدال الكل:</b> بيمسح أي طالب مش موجود في الملف الجديد.</p>' +
    '<p>الإضافة اليدوية بتفضل موجودة لو عملت استيراد بعدها بوضع «إضافة/تحديث بس».</p>'],
  students: ['جدول الطلاب', '<p>العدادات فوق بعدد <b>أولياء الأمور</b> مش بعدد الطلاب — ولي الأمر اللي عنده أخين بيتحسب مرة واحدة. الجدول نفسه بيعرض سطر لكل طالب.</p>' +
    '<p>عمود «هيبعت من» بيقول الرقم اللي ولي الأمر ده متوزّع عليه، وعمود «رد؟» بيقول رد ولا لسه.</p>' +
    '<p>تقدر تضيف أو تعدّل طالب يدويًا، والبحث بيمشي بالاسم أو الكود أو رقم ولي الأمر.</p>'],
  images: ['رفع صور الشيتات', '<p>ارفع صور الشيتات (JPG/PNG/WEBP) أو ملف PDF. المطابقة بتحصل بالكود من اسم الملف — وده للصور القديمة اللي مش متسمّاة بكود الطالب.</p>' +
    '<p>لو عايز تتحكم في ترتيب صور مجموعة كاملة، استخدم قسم <b>ترتيب مجموعة</b>.</p>'],
  match: ['حالة المطابقة', '<p>هنا بتشوف: عدد الصور الموجودة، عدد الطلاب اللي عندهم صور، والأكواد الناقصة.</p>' +
    '<p>الأكواد الناقصة معناها إن الطالب مالوش صورة في المجلد — الإرسال لولي أمره هيبقى رسالة بديلة من غير شيت (لو «الرسالة البديلة» متظبّطة).</p>'],
  oldimg: ['صور قديمة', '<p>دي صور كانت في مجلد الصور ومالهاش طالب في ملف الطلاب الحالي. البرنامج نزّلها هنا لوحده بعد آخر استيراد عشان ما تتبعتش بالغلط لحد تاني.</p>' +
    '<p>لو رجّعتها لمجلد الصور، بترجع تتحسب في المطابقة تاني — استخدم الزرار وانت عارف إن فيه طالب مطابق ليها.</p>'],
  order: ['ترتيب صور مجموعة', '<p>اختار الصف والمجموعة، علّم الغائب بس (شيل العلامة من اسمه)، وبعدين اختار صور المجموعة بالترتيب أو PDF متعدد الصفحات.</p>' +
    '<p>البرنامج بيوزّع الصور على الحاضرين بالترتيب اللي انت رفعته بيه، والغياب مش بيلخبط الترتيب.</p>'],
  examscope: ['اختيار الصف والمجموعة', '<p>الاختيار ده بيحدد طلاب الامتحان المخصص اللي تحت: لو اخترت صف أو مجموعة، قايمة الطلاب اللي بتظهر في «امتحان مخصص لكل طالب» بتتصفّى على الاختيار ده، وعددهم بيتكتب تحت الفلاتر على طول.</p>' +
    '<p>سيب الاتنين «كل الصفوف / كل المجموعات» لو عايز الامتحان لكل الطلاب.</p>'],
  scan: ['قراءة ورق الإجابة', '<p>ارفع PDF واحد فيه كل الصفحات (من برنامج السكانر على الموبايل) أو صور. البرنامج بيمشي على الصفحات بالترتيب: أول صفحة فيها كود QR = طالب جديد، وأي صفحة بعدها من غير كود بتتحسب على نفس الطالب (ورقة إضافية).</p>' +
    '<p>اللي مش مقروء بيروح لقايمة «غير معروف» تحت: بتشوف صورة الصفحة، تكتب الكود، وتدوس Enter — والتركيز بينتقل للصفحة اللي بعدها لوحده.</p>' +
    '<p>البرنامج <b>مابيقراش الكود المكتوب بإيد</b> (مفيش قراءة يدوية أوتوماتيك)، لأن غلطة حرف واحد ممكن تودّي الشيت لولي أمر غلط. القراءة اليدوية من الصورة هي الطريقة الآمنة.</p>'],
  exam: ['امتحان مخصص لكل طالب', '<p>ارفع ملف الامتحان (PDF)، والبرنامج بيعمل نسخة لكل طالب في الصف/المجموعة المختارة، وبيحط بلوك صغير (الاسم + الكود + QR ٣٠ مم) في <b>مكان فاضي</b> في أول صفحة — من غير أي تغيير في ورقة الامتحان.</p>' +
    '<p><b>حد التحديد اليدوي:</b> أقصى ٣٠٠ طالب في المرة الواحدة (والملف الناتج أقصى ٦٠٠٠ صفحة). لو محتاج أكتر، قسّمهم على دفعات — أسهل وأسرع وأخف على الجهاز.</p>' +
    '<p>ملاحظات: مفيش رقم ولي أمر على الورقة · باقي الصفحات زي ما هي بالحرف · لو الصفحة مليانة خالص البرنامج بيقولك نسبة التغطية بالظبط وبيسمحلك تحدد المكان بنفسك من «حدّد مكان البلوك بنفسك».</p>'],
  assign: ['التوزيع', '<p>التوزيع بيثبّت كل ولي أمر على رقمه: لو ضفت طلاب جداد بيتوزعوا هما بس، والقدام مايتحركوش. «إعادة توزيع الكل» بتمسح التثبيت وترجع من الأول.</p>' +
    '<p>التوزيع بيحسب عدد الشيتات المتوقعة لكل رقم (شيت لكل طالب) مش عدد أولياء الأمور، عشان رقم واحد مايتكدسش عليه ولي أمر عنده ٤ طلاب.</p>' +
    '<p>ولو فيه ولي أمر مثبت على رقم اتشال، البرنامج ماينقلوش لوحده — بيسألك الأول ويقولك العدد والوجهة.</p>' +
    '<p>«توزيع حسب المجموعة» بيدي كل مجموعة/صف بلوك أرقام ثابت — يعني أولياء أمور أولى إعدادي مثلًا بيستقبلوا دايمًا من نفس الرقمين، وده بيحسّن سمعة كل رقم.</p>'],
  manualassign: ['تغيير رقم ولي أمر يدويًا', '<p>اكتب رقم ولي الأمر، اختار الرقم اللي عايزه يبعتله، واضغط حفظ. التثبيت اليدوي بيفضل زي ما هو حتى لو عملت توزيع تلقائي بعد كده.</p>'],
  rules: ['توزيع يدوي بالصفوف والمجموعات', '<p>حدّد لكل صف أو مجموعة الرقم اللي هيبعت منها.</p>' +
    '<p>الترتيب: تحديد ولي أمر بعينه (من فوق) ← تحديد المجموعة ← تحديد الصف ← التوزيع التلقائي.</p>'],
  sendcfg: ['إعدادات الإرسال', '<p><b>الفاصل:</b> الوقت العشوائي بين رسالة ورسالة على نفس الرقم (الأقل والأكبر بالثواني).</p>' +
    '<p><b>الفاصل بين صور نفس الرقم:</b> بين صفحات نفس الطالب وبين ابن وابن على نفس الرقم — سيبه صغير، والفاصل الكبير بين رقم ورقم زي ما هو.</p>' +
    '<p><b>الحد اليومي:</b> حماية للرقم من الحظر. لو رقم وصل حده، أولياء الأمور الباقيين بيتأجلوا لبكرة على نفس الرقم (مش بيتنقلوا لرقم تاني). خيار «تجاوز الحد اليومي» بيسمح بالتجاوز في الجولة الجاية مرة واحدة بس وبيرجع مقفول لوحده — استخدمه وانت عارف إنه خطر.</p>' +
    '<p><b>وضع تجريبي:</b> كل الرسائل تروح لرقم واحد، وبيتبعت ترحيب واحد بس في التشغيلة، وعدد أولياء الأمور اللي بيتجربوا محدود بالرقم اللي جنبه (١ = تجربة واحدة بس).</p>' +
    '<p><b>كود الطالب أسفل الصورة:</b> بيخلي كل صورة مختلفة عن التانية.</p>'],
  speed: ['وضع السرعة', '<p>عدد الأرقام اللي بتبعت مع بعض. ٣ أو ٤ أرقام = أسرع ٣–٤ مرات، وكل رقم لسه بيبعت نفس عدده الآمن في اليوم.</p>' +
    '<p>البرنامج بيفتح شغل متوازي: كل رقم واخد حصته، واللي خلص بيستنى الفاصل بتاعه.</p>' +
    '<p><b>تأخير البدء العشوائي:</b> كل رقم بيبدأ بعد تأخير عشوائي مختلف (من صفر لحد الرقم ده) — عشان الأرقام ماتبعتش أول رسالة في نفس اللحظة.</p>' +
    '<p>⚠️ التوازي العالي بيوفّر وقت، بس بيكبّر خطر الحظر — خصوصًا مع أرقام جديدة.</p>'],
  scope: ['نطاق الإرسال', '<p>اختار المجموعات اللي عايز تبعتلها في الجولة دي. لو سيبت الكل من غير تحديد = هيبعت لكل الطلاب.</p>' +
    '<p>«اجمع كل أبناء ولي الأمر في رسالة واحدة» بيجمع الشيتات في رسالة واحدة حتى لو الأبناء في صفوف/مجموعات مختلفة.</p>'],
  welcome: ['رسالة الترحيب والكابشن', '<p>حطّ أكتر من صياغة، والبرنامج بيختار واحدة عشوائيًا لكل ولي أمر، وبيوزّعهم بالتساوي — يعني مش كل الأرقام هياخدوا نفس الكلام.</p>' +
    '<p>متغيرات الترحيب: <b>{الطالب}</b> · <b>{الصف}</b> · <b>{المجموعة}</b> · <b>{الرقم}</b> (اسم الرقم زي «مستر أحمد») · <b>{رقم الموبايل}</b> (الرقم الفعلي) · <b>{العدد}</b>.</p>' +
    '<p>متغيرات الكابشن: <b>{الطالب}</b> · <b>{الصف}</b> · <b>{المجموعة}</b> · <b>{الكود}</b>.</p>' +
    '<p><b>ترحيب تاني مرة واحدة:</b> بيتبعت مرة واحدة بس لو مردش بعد عدد الأيام اللي تحدده — وبعدها ولي الأمر بيتعلّم «مردش» ويفضل آخر القايمة في الإرسال.</p>' +
    '<p><b>الرسالة البديلة:</b> بتتبعت لولي الأمر اللي مفيش له صورة في المجلد.</p>'],
  ignore: ['الاستبعاد التلقائي', '<p>أي ولي أمر ياخد ترحيبين وماردّش بيتعلّم «مردش» ومايتبعتلوش شيتات أوتوماتيك مع الباقي.</p>' +
    '<p>لو عايز تبعتلهم في الجولة دي، علّم «ابعت للمردوشين كمان» في كارت التشغيل. ولو مش عايز السلوك ده أصلاً، اقفل «ترحيب تاني مرة واحدة لو مردش» من كارت الترحيب.</p>'],
  run: ['التشغيل', '<p><b>ابدأ الإرسال:</b> بيبعت لكل أولياء الأمور في النطاق المحدد. <b>إعادة محاولة الفاشل:</b> بيعيد اللي فشل بس. <b>إعادة المش مؤكد:</b> للورق اللي النت فصل لحظة إرساله وممكن يكون وصل.</p>' +
    '<p><b>إيقاف مؤقت:</b> بيوقف بعد الرسالة اللي في إيده ويقدر يكمّل. <b>إيقاف تام:</b> بيوقف خالص.</p>' +
    '<p>شريط التقدم بيقول كام ولي أمر خلص من الإجمالي، ولو رقم وصل الحد اليومي بيتأجل لبكرة ومكتوب تحت الشريط.</p>' +
    '<p><b>إرسال الترحيب فقط:</b> بيبعت الترحيب لكل أولياء الأمور لوحده — من غير شيتات ومن غير رسائل بديلة، ومش بيغيّر حالة إرسال الشيتات.</p>'],
  report: ['تقرير Excel', '<p>بيعمل ملف Excel فيه كل الطلاب وحالة الإرسال والردود، وبيظهرلك زرار تحميل.</p>'],
  clearlog: ['تصفير السجل', '<p>مسح السجل بيمسح سجل الإرسال فقط (مش الصور ولا الطلاب) — استخدمه لو عايز تعيد نفس الحملة من الأول.</p>' +
    '<p>سطور «تجربة» بتتسجّل لوحدها ومش بتحسب «تم الإرسال» لأولياء الأمور، وبتتمسح لوحدها لما تقفل وضع التجربة — وفيه زرار بيمسحها لوحدها.</p>'],
  theme: ['المظهر', '<p>الوضع الفاتح والوضع المظلم بنفس التخطيط بالحرف. اختيارك بيتحفظ في المتصفح ويرجع زي ما هو لما تفتح البرنامج تاني، وكمان زرار الوضع في أسفل الشريط الجانبي بيعمل نفس الحاجة.</p>'],
  power: ['الجهاز والطاقة', '<p>البرنامج بيمنع الجهاز من السكون بس (الشاشة ممكن تنطفي عادي)، وأول ما تقفل البرنامج بيرجّع إعداد الطاقة الطبيعي.</p>'],
  jidmap: ['ذاكرة فحص الأرقام', '<p>لو ولي أمر كان مش على واتساب وسجّل بعدين، البرنامج بيمسك عليه «مش موجود» لمدة أسبوع — الزرار ده بيمسح الذاكرة فيعيد الفحص من الأول.</p>'],
  safety: ['إرشادات التشغيل الآمن', '<ul>' +
    '<li><b>تسخين الرقم:</b> أول أسبوع ماترفعش الحد. خلّيه <b>٥٠ رسالة/يوم</b> بالكتير، والفاصل <b>٤٠–٩٠ ثانية</b>، وزوّد بالتدريج — مش أكتر من ٤ رسايل كل يوم.</li>' +
    '<li><b>الأرقام الجديدة:</b> كل رقم جديد ياخد أسبوع تسخين لوحده قبل ما تدخّله في دفعة كبيرة.</li>' +
    '<li><b>التوزيع:</b> قسّم الأرقام على أكتر من جهاز أو شبكة (شريحة/راوتر مختلف). تجميع كل الأرقام على شبكة واحدة بيرجّع خطر الحظر تاني.</li>' +
    '<li><b>التوقف الفوري:</b> أي رقم ياخد بلوك أو تحذير — وقّفه فورًا من قسم الأرقام، وماترجّعهوش غير بعد ما تعرف السبب.</li>' +
    '<li><b>الصياغة:</b> سيب أكتر من صياغة للترحيب ونص الصورة، عشان مش كل الأولياء يستلموا نفس الكلام بالحرف.</li>' +
    '<li><b>بصراحة:</b> البرنامج بيقلل خطر الحظر، ومابيضمنوش. أي تغيير في السلوك (زي رفع الحد أو تشغيل ٥ أرقام مرة واحدة) بيرجّع الخطر من الأول.</li>' +
    '</ul>']
};

function openHelp(key) {
  const item = HELP[key] || HELP.intro;
  if ($('helpTitle')) $('helpTitle').textContent = item[0];
  if ($('helpBody')) $('helpBody').innerHTML = item[1];
  const m = $('helpModal');
  if (m) { m.classList.add('open'); m.setAttribute('aria-hidden', 'false'); }
}

function closeHelp() {
  const m = $('helpModal');
  if (m) { m.classList.remove('open'); m.setAttribute('aria-hidden', 'true'); }
}

document.addEventListener('click', (e) => {
  const b = e.target.closest ? e.target.closest('[data-help]') : null;
  if (b) { e.preventDefault(); openHelp(b.dataset.help); return; }
  if (e.target && e.target.id === 'helpModal') closeHelp();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeHelp(); });

// ---------- الهيدر (تحية + شيبس الإحصائيات + كارت الشريط الجانبي) ----------
function renderTop(s) {
  const c = (s && s.counts) || {};
  const senders = ((s && s.senders) || []).filter(x => x.active !== false);
  const per = (s && s.status && s.status.perSender) || {};
  const todayTotal = Object.keys(per).reduce((a, k) => a + (Number(per[k].today) || 0), 0);

  if ($('hdr')) $('hdr').textContent = c.students || 0;
  if ($('chipGuardians')) $('chipGuardians').textContent = c.guardians || 0;
  if ($('chipSentToday')) $('chipSentToday').textContent = todayTotal;
  if ($('chipReplied')) $('chipReplied').textContent = c.replied || 0;
  if ($('chipWaiting')) $('chipWaiting').textContent = c.notReplied || 0;
  if ($('chipMissing')) $('chipMissing').textContent = c.missingSender || 0;

  // شيبس الإحصائيات: اللي قيمته صفر مابيتعرضش، ولو كلهم أصفار الشريط كله بيختفي —
  // كان بيزحم الشاشة بأصفار ملهاش معنى (خصوصًا في التصحيح).
  const chipsBox = document.querySelector('.topbar .chips');
  if (chipsBox) {
    let shown = 0;
    chipsBox.querySelectorAll('.chipstat').forEach(el => {
      const b = el.querySelector('b');
      const v = Number(String(b ? b.textContent : '').replace(/[^\d.-]/g, '')) || 0;
      el.style.display = v === 0 ? 'none' : '';
      if (v !== 0) shown++;
    });
    chipsBox.style.display = shown ? '' : 'none';
  }

  const nm = String((senders[0] && senders[0].name) || '').trim();
  if ($('greetTitle')) $('greetTitle').textContent = nm ? ('أهلاً يا ' + nm) : 'أهلاً بيك';
  if ($('greetSub')) {
    let day = '';
    try { day = new Date().toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' }); } catch (e) {}
    $('greetSub').textContent = (day ? day + ' · ' : '') + 'دي نظرة سريعة على أرقام الإرسال وحالة الشيتات النهاردة';
  }
  if ($('sideStatus')) {
    const connected = senders.filter(x => x.live && x.live.status === 'connected').length;
    $('sideStatus').textContent = connected === 0 ? 'مفيش رقم متصل' :
      (connected === 1 ? 'رقم واحد متصل' : (connected === 2 ? 'رقمان متصلان' : connected + ' أرقام متصلة'));
  }
  if ($('sideToday')) $('sideToday').textContent = todayTotal + ' شيت أرسل اليوم';
}

// ---------- الحالة ----------
let STATE = null;

async function refresh(opts) {
  const quiet = !!(opts && opts.quiet);
  try {
    const s = await api('/api/state');
    STATE = s;
    paintVersion(s);
    showDataWarnings(s.dataWarnings);
    renderTop(s);
    renderSenders(s.senders);
    renderSettings(s.config);
    renderAssignStats(s.status);
    renderSendStatus(s.status);
    fillSenderSelect(s.senders);
  } catch (e) {
    if (!quiet) toast(e.message);
  }
}

function statusChip(live) {
  const st = live.status;
  if (st === 'connected') return `<span class="chip ok">${icon('check')} متصل ${esc(live.me || '')}</span>`;
  if (st === 'code') return `<span class="chip warn">مستني الكود</span>`;
  if (st === 'connecting') return `<span class="chip dim">جاري الاتصال…</span>`;
  if (st === 'loggedout') return `<span class="chip bad">اتفصل</span>`;
  return `<span class="chip dim">غير متصل</span>`;
}


const AVA_COLORS = ['#7456f0', '#35a9e6', '#f2646a', '#f0a83c', '#2fbf8f', '#9b6cf5', '#3b82f6', '#e0559b'];

function ringMarkup(today, cap, color) {
  const R = 26, C = 2 * Math.PI * R;
  const pct = cap ? Math.max(0, Math.min(100, today / cap)) : 0;
  const off = C * (1 - pct);
  return `<div class="sring">
      <svg width="62" height="62" viewBox="0 0 62 62" aria-hidden="true">
        <circle class="rbg" cx="31" cy="31" r="${R}" fill="none" stroke-width="7"></circle>
        <circle cx="31" cy="31" r="${R}" fill="none" stroke="${color}" stroke-width="7"
                stroke-linecap="round" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"
                transform="rotate(-90 31 31)"></circle>
      </svg>
      <div class="rtx"><b>${today}/${cap}</b><span>حد اليوم</span></div>
    </div>`;
}

// بند 2.19.1: قبل إعادة رسم كروت الأرقام بنحفظ حالتها — الخانة المفتوحة واللي مكتوب ومكان المؤشر —
// لأن الريفريش التلقائي كل 4 ثواني كان بيقفل «بروكسي الرقم وحد اليوم» ويمسح اللي مكتوب فيه.
function keepSenderCards(box) {
  const open = {};
  const vals = {};
  box.querySelectorAll('details.sproxy[open]').forEach(d => {
    const i = d.querySelector('input[id^="px-"]');
    if (i && i.id) open[i.id] = 1;
  });
  box.querySelectorAll('input[id^="px-"]').forEach(i => { vals[i.id] = i.value; });
  const ae = document.activeElement;
  let focus = null;
  if (ae && box.contains(ae) && ae.id) focus = { id: ae.id, a: ae.selectionStart, b: ae.selectionEnd };
  // «بيكتب» = المؤشر جوه خانة البروكسي أو خانة الحد اليومي (جوه الـdetails)
  const typing = !!(ae && ae.closest && box.contains(ae) && ae.closest('details.sproxy'));
  return { open: open, vals: vals, focus: focus, busy: typing };
}

function restoreSenderCards(box, keep) {
  Object.keys(keep.open).forEach(pid => {
    const i = document.getElementById(pid);
    const d = i && i.closest ? i.closest('details.sproxy') : null;
    if (d) d.open = true;
  });
  Object.keys(keep.vals).forEach(id => {
    const i = document.getElementById(id);
    if (i && !i.value) i.value = keep.vals[id];
  });
  if (keep.focus) {
    const f = document.getElementById(keep.focus.id);
    if (f && f.focus) {
      try {
        f.focus();
        if (keep.focus.a != null && f.setSelectionRange) f.setSelectionRange(keep.focus.a, keep.focus.b);
      } catch (e) { /* مش حرج */ }
    }
  }
}

function renderSenders(list) {
  const box = $('sendersList');
  if (!box) return;
  const summary = $('sendersSummary');
  if (summary) {
    if (!list || !list.length) summary.innerHTML = '';
    else {
      const on = list.filter(s => s.active !== false).length;
      const off = list.length - on;
      summary.innerHTML = 'أرقامك: <b>' + on + '</b> شغال · <b>' + off + '</b> معطّل' +
        (off ? ' — المعطّل بيفضل في القايمة وبيمنع رسايله بس، ومش بيتحسب محذوف' : '');
    }
  }
  if (!list || !list.length) {
    box.innerHTML = `<div class="card muted" style="margin:0">مفيش أرقام مضافة لسه. ضيف أول رقم من فوق 👆</div>`;
    return;
  }
  // كارت مفتوح أو المؤشر جواه = مفيش إعادة بناء دلوقتي (بترجع لوحدها أول ما يقفل/يخرج)
  const keep = keepSenderCards(box);
  if (keep.busy) return;
  const per = (STATE && STATE.status && STATE.status.perSender) || {};
  box.innerHTML = list.map((s, i) => {
    const c = AVA_COLORS[i % AVA_COLORS.length];
    const p = per[s.id] || {};
    const cap = Number(p.capToday) || Number(s.dailyCap) || 50;   // حد النهاردة (بالتسخين)
    const today = Number(p.today) || 0;
    const off = s.active === false;
    const on = !off && !!(s.live && s.live.status === 'connected');
    const letter = (String(s.name || '').trim() || String(s.number || '')).charAt(0) || '؟';
    return `
    <div class="scard${off ? ' off' : ''}" style="--c:${c}">
      <div class="sav-wrap">
        <div class="sav">${esc(letter)}</div>
        <span class="online${on ? '' : ' off'}"></span>
      </div>
      <div class="smeta">
        <div class="sname">${esc(s.name || 'بدون اسم')}</div>
        <div class="snum">${esc(s.number)}</div>
        <div class="schips">${off ? '<span class="chip off">معطّل — مش بياخد رسايل</span>' : ''}${statusChip(s.live)}</div>
      </div>
      <div class="spin">
        <b>${p.pinned || 0}</b><span>ولي أمر مثبت</span>
        <span style="display:block;margin-top:3px">البروكسي: ${s.proxy ? 'متظبّط' : 'مباشر'}</span>
      </div>
      ${ringMarkup(today, cap, c)}
      <div class="sacts">
        <button class="act" style="background:linear-gradient(135deg,${c},${c}cc);box-shadow:0 14px 26px -16px ${c}" onclick="connectSender('${s.id}')"${off ? ' disabled title="شغّل الرقم الأول"' : ''}>${icon('link')} ربط</button>
        <button class="ghost" onclick="testProxyBtn('${s.id}')">${icon('plug')} اختبار اتصال</button>
        <button class="ghost" onclick="logoutSender('${s.id}')">${icon('power')} فصل</button>
        <button class="ghost" onclick="toggleSender('${s.id}', ${off ? 'true' : 'false'})">${off ? icon('play') + ' تشغيل' : icon('pause') + ' تعطيل'}</button>
        <button class="danger" onclick="deleteSender('${s.id}')">${icon('trash')} حذف</button>
      </div>
      ${s.live && s.live.code ? `<div style="flex:1 1 100%"><span class="code">${esc(s.live.code)}</span><div class="muted" style="margin-top:6px">اكتب الكود ده في واتساب الموبايل (الأجهزة المرتبطة ← الربط بكود)</div></div>` : ''}
      ${s.live && s.live.error ? `<div class="muted" style="flex:1 1 100%;color:var(--bad)">${esc(s.live.error)}</div>` : ''}
      <details class="sproxy">
        <summary>بروكسي الرقم وحد اليوم</summary>
        <div class="prow">
          <input type="text" id="px-${s.id}" value="${esc(s.proxy || '')}" placeholder="http://IP:PORT" dir="ltr" style="width:230px">
          <button class="ghost" onclick="saveProxy('${s.id}')">${icon('save')} حفظ</button>
          <span class="muted" id="pxres-${s.id}">${s.proxy ? 'متظبّط على بروكسي' : 'مباشر (مفيش بروكسي)'}</span>
          <label class="capbox" style="margin-inline-start:auto">حد/يوم <input type="number" value="${cap}" onchange="setCap('${s.id}', this.value)"></label>
        </div>
      </details>
    </div>`;
  }).join('');
  restoreSenderCards(box, keep);
}

// بند 2.18: تحذير واضح لو ملف بيانات تلف (كان بيمسح الطلاب أو يلغي كلمة المرور بصمت)
function showDataWarnings(list) {
  const box = document.getElementById('dataWarnBox');
  if (!box) return;
  if (!list || !list.length) { box.innerHTML = ''; box.style.display = 'none'; return; }
  box.style.display = 'block';
  box.innerHTML = list.map(w => '<div style="margin:4px 0">⚠️ ' + esc(w.message || '') + '</div>').join('');
}

function renderSettings(c) {
  $('dMin').value = c.delays.min;
  $('dMax').value = c.delays.max;
  $('hoursOn').checked = c.hoursOn !== false;
  $('hourFrom').value = c.hourFrom; $('hourTo').value = c.hourTo;
  $('warmup').checked = c.warmup !== false;
  $('sendMissingText').checked = !!c.sendMissingText;
  if ($('restEvery')) $('restEvery').value = Number(c.restEvery) || 0;
  if ($('restMinutes')) $('restMinutes').value = Number(c.restMinutes) || 0;
  if ($('sameGap')) $('sameGap').value = (c.sameNumberGap === undefined ? 3 : c.sameNumberGap);
  if ($('parentMax')) $('parentMax').value = c.parentDayMax || 15;
  $('dCap').value = c.dailyCap;
  if ($('ignoreDailyCap')) $('ignoreDailyCap').checked = !!c.ignoreDailyCap;
  $('testMode').checked = !!c.testMode;
  $('testLimit').value = Number(c.testLimit) || 1;
  $('stampCode').checked = c.stampCode !== false;
  if (c.testNumber) $('testNumber').value = c.testNumber.replace(/^20/, '0');
  $('conc').value = c.concurrency || 1;
  if ($('startSpread')) $('startSpread').value = (c.startSpreadMin === undefined ? 2 : Number(c.startSpreadMin) || 0);
  showConcWarn(Number(c.concurrency) || 1);
  $('combineAll').checked = !!c.combineAll;
  const w = c.welcome || {};
  if ($('welcomeOn')) $('welcomeOn').checked = !!w.enabled;
  const rep = w.repeat || {};
  $('welcomeRepeat').checked = rep.enabled !== false;
  $('welcomeRepeatDays').value = Number(rep.days) || 4;
  const jn = (STATE && STATE.counts && STATE.counts.jidmap) || 0;
  if ($('jidInfo')) $('jidInfo').textContent = jn ? `ذاكرة فيها ${jn} رقم` : 'الذاكرة فاضية';
  // مانلمسش الخانات لو هو بيكتب فيها
  renderVariants('welcomeVariants', (Array.isArray(w.variants) && w.variants.length) ? w.variants : [w.text || '']);
  renderVariants('captionVariants', Array.isArray(c.captions) && c.captions.length ? c.captions : ['']);
  if (document.activeElement !== $('missingText')) $('missingText').value = c.missingImageText || '';
  // على نظام مش مدعوم (لينكس أو المتصفح) المربع بيتشال علامته ويتقفل —
  // قبل كده كان متعلّم صح والرسالة جنبه بتقول «مش مدعوم»
  const ka = (STATE && STATE.keepAwake) || {};
  const kaOk = ka.supported !== false;
  $('keepAwake').checked = kaOk && c.keepAwake !== false;
  $('keepAwake').disabled = !kaOk;
  $('keepAwakeInfo').textContent = ka.on ? 'شغال ✅' : (ka.note || (kaOk ? 'متوقف' : 'منع النوم مش مدعوم على النظام ده'));
}

// بند 2.13: حفظ/اختبار بروكسي الرقم
async function saveProxy(id) {
  const el = $('px-' + id);
  if (!el) return;
  try {
    const r = await api('/api/senders/' + id + '/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proxy: el.value.trim() })
    });
    const res = $('pxres-' + id);
    if (res) res.textContent = r.proxy ? 'متظبّط على بروكسي — اعمل «اختبار اتصال»' : 'مباشر (مفيش بروكسي)';
    toast(r.proxy ? 'تم حفظ البروكسي — جرّب «اختبار اتصال» واتأكد إنه شغال' : 'تم الحفظ — الرقم شغال مباشر');
    refresh();
  } catch (e) { toast(e.message, 6000); }
}

async function testProxyBtn(id) {
  const el = $('px-' + id);
  const res = $('pxres-' + id);
  if (!el || !res) return;
  const url = el.value.trim();
  if (!url) { res.textContent = 'اكتب البروكسي الأول (أو سيب الخانة فاضية للاتصال المباشر)'; return; }
  res.textContent = 'بختبر…';
  try {
    const r = await api('/api/proxy/test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url })
    });
    res.textContent = r.ok ? '✅ ' + (r.note || 'البروكسي شغال') : '❌ ' + (r.error || 'البروكسي مش شغال');
    if (!r.ok) toast(r.error || 'البروكسي مش شغال', 7000);
  } catch (e) {
    res.textContent = '❌ ' + e.message;
  }
}

async function startNow() {
  try {
    const r = await api('/api/send/start-now', { method: 'POST' });
    toast('تمام — بدأنا فورًا' + (r.skipped ? ' (لغينا ' + r.skipped + ' تأخير)' : ''));
    refresh();
  } catch (e) { toast(e.message); }
}

// ---------- بند 2.17: امتحان مخصص لكل طالب ----------
let EXAM_STUDENTS = [];
// سقف التحديد اليدوي — رقم ثابت ومعلوم للمستخدم، ومطبّق هنا وفي السيرفر
const EXAM_MANUAL_MAX = 300;      // أقصى عدد طلاب يتحددوا بالإيد في مرة واحدة
const EXAM_PAGES_MAX = 6000;      // أقصى عدد صفحات في الملف الناتج
let EXAM_PAGES = 0;               // عدد صفحات ملف الامتحان (بيتقري لما المستخدم يرفع الملف)

async function loadExamStudents() {
  const grade = ($('qrGrade') && $('qrGrade').value) || '';
  const group = ($('qrGroup') && $('qrGroup').value) || '';
  try {
    const r = await api('/api/exam/students?grade=' + encodeURIComponent(grade) + '&group=' + encodeURIComponent(group));
    EXAM_STUDENTS = r.students || [];
    if ($('examCount')) $('examCount').textContent = r.count ? `${r.count} طالب في الاختيار · الملف: ${r.fileName}` : 'مفيش طلاب في الاختيار ده';
    if ($('examList')) {
      $('examList').innerHTML = EXAM_STUDENTS.length
        ? '<div class="muted" style="margin-bottom:6px">شيل علامة أي طالب مش عايزه — أقصى ' + EXAM_MANUAL_MAX + ' طالب في المرة:</div>' +
          EXAM_STUDENTS.map((st, i) => `<label class="muted" style="display:inline-block;min-width:210px;margin:2px 0"><input type="checkbox" class="examPick" data-code="${esc(st.code)}" checked> ${i + 1}. ${esc(st.name)} <span class="tag">${esc(st.code)}</span></label>`).join('')
        : '';
      document.querySelectorAll('.examPick').forEach(cb => cb.addEventListener('change', onExamPickChange));
    }
    updateExamCount();
  } catch (e) { toast(e.message); }
}

function examPicked() {
  return Array.from(document.querySelectorAll('.examPick')).filter(c => c.checked).map(c => c.dataset.code);
}

// التحديد اليدوي بقى ليه سقف واضح: بنرفض العلامة الزيادة وبنقول السبب
function onExamPickChange(ev) {
  const picked = examPicked();
  if (ev && ev.target && ev.target.checked && picked.length > EXAM_MANUAL_MAX) {
    ev.target.checked = false;
    toast('التحديد اليدوي أقصى ' + EXAM_MANUAL_MAX + ' طالب في المرة — شيل علامة واحد قبل ما تختار تاني', 6000);
  }
  updateExamCount();
}

function updateExamCount() {
  const picked = examPicked();
  const total = EXAM_PAGES ? EXAM_PAGES * picked.length : 0;
  if ($('examCount') && EXAM_STUDENTS.length) {
    $('examCount').textContent = `${picked.length} من ${EXAM_STUDENTS.length} طالب مختار` +
      (EXAM_PAGES ? ` · ${EXAM_PAGES} صفحة للطالب = ${total} صفحة` : '');
  }
  if ($('examCap')) {
    let cap = `أقصى ${EXAM_MANUAL_MAX} طالب في التحديد اليدوي · أقصى ${EXAM_PAGES_MAX} صفحة في الملف`;
    if (total > EXAM_PAGES_MAX) {
      cap = `⚠️ الملف هيطلع ${total} صفحة — الحد ${EXAM_PAGES_MAX} صفحة. قلّل عدد الطلاب أو قسّمهم على دفعات.`;
      $('examCap').style.color = 'var(--bad)';
    } else {
      $('examCap').style.color = '';
    }
    $('examCap').textContent = '· ' + cap;
  }
}

// عدد صفحات الامتحان بيتقري أول ما الملف يتحدد — عشان العدّاد يبقى حقيقي قبل التوليد
if ($('examFile')) {
  $('examFile').onchange = async (ev) => {
    EXAM_PAGES = 0;
    updateExamCount();
    const f = ev.target.files && ev.target.files[0];
    // اسم الملف بيظهر بالعربي جانب زرار الرفع بدل «No file chosen»
    if ($('examFileName')) $('examFileName').textContent = f ? f.name : 'مفيش ملف مختار';
    if (!f) return;
    try {
      const fd = new FormData();
      fd.append('file', f);
      const r = await fetch('/api/exam/page-preview', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.pages) EXAM_PAGES = Number(j.pages) || 0;
    } catch (e) {}
    updateExamCount();
  };
}

// ---------- أداة تحديد مكان البلوك بالماوس (بند 2.17.3) ----------
// بترسم أول صفحة من الامتحان كإطار + مستطيلات الحبر اللي البرنامج قاراها،
// والبلوك بيتسحب بالموس أو بالإحداثيات (مم من الشمال / من تحت).
const MM2PT = 72 / 25.4;
let SPOT = null;            // {w,h,scanned,rects,blockW,blockH,x,y,scale}
let EXAM_PLACEMENTS = null;
let SPOT_PREVIEW_DONE = false; // {'*': {x,y}} بالنقاط

async function openSpotPicker(preflight) {
  const f = $('examFile') && $('examFile').files && $('examFile').files[0];
  if (!f) return toast('ارفع ملف الامتحان (PDF) الأول');
  const box = $('spotPicker');
  box.style.display = 'block';
  $('spotMsg').textContent = 'بجهّز المعاينة…';
  try {
    const fd = new FormData();
    fd.append('file', f);
    const r = await fetch('/api/exam/page-preview' + (preflight ? '?plan=1' : ''), { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({ error: 'مش عارف أقرا الصفحة' }));
    if (!r.ok) throw new Error(j.error || 'فشل');
    const maxW = 360;
    const scale = Math.min(maxW / j.w, 520 / j.h);
    const qrMm = 30, quiet = 3, textMm = 42;
    const blockWmm = (qrMm + 2 * quiet) + textMm + 4;
    const blockHmm = (qrMm + 2 * quiet) + 2;
    SPOT = {
      w: j.w, h: j.h, scale: scale, scanned: j.scanned, rects: j.rects || [],
      blockW: blockWmm * MM2PT, blockH: blockHmm * MM2PT,
      x: j.w - blockWmm * MM2PT - 10, y: j.h - blockHmm * MM2PT - 10,
      image: j.image && j.image.dataUrl ? j.image.dataUrl : null
    };
    if (j.plan && isFinite(j.plan.x)) {
      SPOT.x = j.plan.x;
      SPOT.y = j.plan.y;
      SPOT.blockW = (j.plan.blockMm ? j.plan.blockMm.w : blockWmm) * MM2PT;
      SPOT.blockH = (j.plan.blockMm ? j.plan.blockMm.h : blockHmm) * MM2PT;
    }
    $('spotHint').textContent = j.warning ||
      'اسحب البلوك بالموس أو اكتب الإحداثيات. المستطيلات الرمادية هي محتوى الصفحة.';
    drawSpot();
    if (j.plan && j.plan.warning) {
      $('spotMsg').textContent = '⚠️ ' + j.plan.warning + ' — راجع المكان، وبعدها دوس «كمّل التوليد».';
      $('spotMsg').style.color = 'var(--warn)';
    } else {
      $('spotMsg').textContent = j.scanned ? 'الصفحة صورة ممسوحة — راجع المعاينة قبل الطباعة.' : '';
      $('spotMsg').style.color = '';
    }
  } catch (e) {
    $('spotMsg').textContent = '❌ ' + e.message;
  }
}

function drawSpot() {
  if (!SPOT) return;
  const S = SPOT.scale;
  const W = SPOT.w * S, H = SPOT.h * S;
  const rects = SPOT.rects.map(r =>
    `<rect x="${r[0] * S}" y="${(SPOT.h - r[1] - r[3]) * S}" width="${Math.max(0.6, r[2] * S)}" height="${Math.max(0.6, r[3] * S)}" fill="#c9ced6"/>`).join('');
  const bx = SPOT.x * S, by = (SPOT.h - SPOT.y - SPOT.blockH) * S;
  const bw = SPOT.blockW * S, bh = SPOT.blockH * S;
  $('spotCanvas').style.width = W + 'px';
  $('spotCanvas').style.height = H + 'px';
  // صورة الصفحة كخلفية للكانفس (أضمن في الرسم من <image> جوه SVG)
  const cv = $('spotCanvas');
  if (SPOT.image) {
    cv.style.backgroundImage = 'url(' + SPOT.image + ')';
    cv.style.backgroundSize = '100% 100%';
    cv.style.backgroundRepeat = 'no-repeat';
  } else {
    cv.style.backgroundImage = '';
  }
  const pageBg = SPOT.image
    ? ''
    : `<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`;
  $('spotCanvas').innerHTML = `<svg width="${W}" height="${H}" style="display:block;touch-action:none">` +
    pageBg + rects +
    `<rect id="spotBlock" x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="rgba(56,139,253,0.35)" stroke="#1f6feb" stroke-width="1.5" style="cursor:move"/>` +
    `<text x="${bx + 4}" y="${by + 14}" font-size="11" fill="#0b1b33">بلوك الاسم والكود</text>` +
    `</svg>`;
  const svg = $('spotCanvas').querySelector('svg');
  let drag = null;
  const start = ev => {
    drag = { px: ev.clientX, py: ev.clientY, x: SPOT.x, y: SPOT.y };
    if (svg.setPointerCapture) { try { svg.setPointerCapture(ev.pointerId); } catch (e) {} }
    ev.preventDefault();
  };
  const move = ev => {
    if (!drag) return;
    const dxPt = (ev.clientX - drag.px) / S;
    const dyPt = (ev.clientY - drag.py) / S;
    SPOT.x = Math.min(Math.max(0, drag.x + dxPt), SPOT.w - SPOT.blockW);
    SPOT.y = Math.min(Math.max(0, drag.y - dyPt), SPOT.h - SPOT.blockH);
    syncSpotInputs();
    const el = $('spotCanvas').querySelector('#spotBlock');
    if (el) {
      el.setAttribute('x', SPOT.x * S);
      el.setAttribute('y', (SPOT.h - SPOT.y - SPOT.blockH) * S);
    }
  };
  const end = () => { drag = null; };
  svg.addEventListener('pointerdown', start);
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointerleave', end);
  syncSpotInputs();
}

function syncSpotInputs() {
  if (!SPOT) return;
  $('spotXmm').value = Math.round(SPOT.x / MM2PT);
  $('spotYmm').value = Math.round(SPOT.y / MM2PT);
}

function setSpotFromInputs() {
  if (!SPOT) return;
  const x = Number($('spotXmm').value || 0) * MM2PT;
  const y = Number($('spotYmm').value || 0) * MM2PT;
  SPOT.x = Math.min(Math.max(0, x), SPOT.w - SPOT.blockW);
  SPOT.y = Math.min(Math.max(0, y), SPOT.h - SPOT.blockH);
  const el = $('spotCanvas') && $('spotCanvas').querySelector('#spotBlock');
  if (el) {
    el.setAttribute('x', SPOT.x * SPOT.scale);
    el.setAttribute('y', (SPOT.h - SPOT.y - SPOT.blockH) * SPOT.scale);
  }
}

function closeSpotPicker() {
  $('spotPicker').style.display = 'none';
  SPOT = null;
}

async function usePickedSpot() {
  if (!SPOT) return;
  EXAM_PLACEMENTS = { '*': { x: Math.round(SPOT.x), y: Math.round(SPOT.y) } };
  SPOT_PREVIEW_DONE = true;
  $('spotMsg').textContent = 'بنولّد بالمكان اللي اخترته…';
  await buildExam(false);
}

async function buildExam(one) {
  const f = $('examFile') && $('examFile').files && $('examFile').files[0];
  if (!f) return toast('ارفع ملف الامتحان (PDF) الأول');
  const picked = examPicked();
  if (!picked.length) return toast('اختار طالب واحد على الأقل');
  if (picked.length > EXAM_MANUAL_MAX) {
    return toast('التحديد اليدوي أقصى ' + EXAM_MANUAL_MAX + ' طالب في المرة — شيل ' + (picked.length - EXAM_MANUAL_MAX) + ' طالب وجرّب تاني', 7000);
  }
  if (EXAM_PAGES && EXAM_PAGES * picked.length > EXAM_PAGES_MAX) {
    return toast('الملف هيطلع ' + (EXAM_PAGES * picked.length) + ' صفحة والحد ' + EXAM_PAGES_MAX + ' — قلّل عدد الطلاب', 7000);
  }
  // بند 2.17.4: معاينة إلزامية قبل «توليد الكل» — بتعرض مكان البلوك على أول صفحة
  if (!one && !SPOT_PREVIEW_DONE) {
    await openSpotPicker(true);
    if ($('examProgress')) $('examProgress').textContent = 'راجع مكان البلوك في المعاينة، وبعدها دوس «كمّل التوليد».';
    return;
  }
  SPOT_PREVIEW_DONE = false;
  const grade = ($('qrGrade') && $('qrGrade').value) || '';
  const group = ($('qrGroup') && $('qrGroup').value) || '';
  const q = '/api/exam/build?grade=' + encodeURIComponent(grade) + '&group=' + encodeURIComponent(group) +
    '&keep=' + encodeURIComponent(picked.join(',')) + (one ? '&one=1' : '') +
    (EXAM_PLACEMENTS ? '&placements=' + encodeURIComponent(JSON.stringify(EXAM_PLACEMENTS)) : '');
  if ($('examProgress')) $('examProgress').textContent = one ? 'بجهّز معاينة أول نسخة…' : `بجهّز ${picked.length} نسخة…`;
  // تقدّم حقيقي: بنسأل السيرفر كل نص ثانية «كام طالب خلص من الإجمالي»
  let examPoll = null;
  const stopExamPoll = () => { if (examPoll) { clearInterval(examPoll); examPoll = null; } };
  try {
    const fd = new FormData();
    fd.append('file', f);
    examPoll = setInterval(async () => {
      try {
        const pr = await fetch('/api/exam/progress');
        if (!pr.ok) return;
        const j = await pr.json();
        if (!$('examProgress') || !j || !j.active) return;
        if (j.phase === 'compose' && j.total) {
          const pct = Math.min(100, Math.round((j.done / j.total) * 100));
          $('examProgress').textContent = `بجهّز ${j.done} من ${j.total} طالب… ${pct}%`;
        }
      } catch (e2) {}
    }, 600);
    const res = await fetch(q, { method: 'POST', body: fd });
    stopExamPoll();
    if (!res.ok) {
      const j = await res.json().catch(() => ({ error: 'فشل التوليد' }));
      if ($('examProgress')) $('examProgress').textContent = '❌ ' + j.error;
      toast(j.error, 8000);
      return;
    }
    const blob = await res.blob();
    const students = res.headers.get('X-Exam-Students') || picked.length;
    const pages = res.headers.get('X-Exam-Pages') || '';
    const spot = decodeURIComponent(res.headers.get('X-Exam-Spot') || '');
    const url = URL.createObjectURL(blob);
    if (one) window.open(url, '_blank');
    else {
      const a = document.createElement('a');
      a.href = url;
      a.download = `امتحان-${picked.length}طالب.pdf`;
      document.body.appendChild(a); a.click(); a.remove();
    }
    const warnHdr = res.headers.get('X-Exam-Warning');
    if ($('examProgress')) $('examProgress').textContent = `✅ ${students} طالب · ${pages} صفحة · البلوك: ${spot || 'مكان فاضي'}` +
      (warnHdr ? ' ⚠️ ' + decodeURIComponent(warnHdr) : '');
    toast(one ? 'المعاينة اتفتحت' : 'الملف اتنزّل');
  } catch (e) {
    stopExamPoll();
    if ($('examProgress')) $('examProgress').textContent = '❌ ' + e.message;
    toast(humanError(e && e.message), 8000);
  }
}

function fillSenderSelect(senders) {
  $('mSender').innerHTML = senders.map(s => `<option value="${s.id}">${esc(s.name || s.number)}</option>`).join('');
}

function renderAssignStats(st) {
  const cfg = STATE ? STATE.config : { senders: [] };
  const box = $('assignStats');
  const rows = cfg.senders.map(s => {
    const p = (st.perSender && st.perSender[s.id]) || { total: 0, sent: 0, today: 0 };
    return `<div class="stat"><span>${esc(s.name || s.number)}</span><b>${p.total}</b>` +
      `<span class="tag">تم ${p.sent} · النهاردة ${p.today} رسالة (${p.todayGuardians || 0} ولي أمر)</span></div>`;
  });
  const saved = Number(st.assignSaved || 0);
  const total = Number(st.guardians || 0);
  const note = (!saved && total)
    ? `<div class="muted" style="margin-top:10px">مفيش توزيع محفوظ لسه — الأرقام اللي فوق <b>مقترحة للعرض بس</b> ومش متحفوظة. اضغط «توزيع تلقائي متوازن» أو «توزيع حسب الصف/المجموعة» عشان يتثبت.</div>`
    : (saved ? `<div class="muted" style="margin-top:10px">توزيع محفوظ: ${saved} من ${total} ولي أمر.</div>` : '');
  box.innerHTML = (rows.join('') || '<div class="muted">ضيف أرقام الأول</div>') + note;
}

function renderSendStatus(st) {
  if (!st) return;
  const total = st.guardians || 0;
  const done = st.sentGuardians || 0;
  const pct = total ? Math.round(done / total * 100) : 0;
  $('bar').style.width = pct + '%';
  const e = st.engine || {};
  const workers = e.workers || [];
  let line = `تم ${done} من ${total} ولي أمر (${pct}%) · فشل ${st.failed || 0} · الحالة: ${labelState(e.status)}`;
  if (st.repliedGuardians) line += ` · ردوا ${st.repliedGuardians}`;
  if (st.notReplied) line += ` · مردش ${st.notReplied}`;
  if (st.ignored) line += ` (${st.ignored} مستثنيين من الإرسال)`;
  if (st.welcomeDue) line += ` · ترحيب مستحق ${st.welcomeDue}`;
  if (st.textOnly) line += ` · رسالة بدون شيت ${st.textOnly}`;
  // بند 2.19.2: طالب اتوقف في نص صفحاته — باقي صفحاته هتكمل لما الإرسال يرجع
  if (st.incompleteCount) line += ` · ناقص محتاج إكمال ${st.incompleteCount}`;
  if (workers.length) {
    line += ` · شغالين دلوقتي: ` + workers.map(w => `${w.senderName} → ${w.phone}`).join(' | ');
  } else if (e.current) {
    line += ` · بيبعت الآن لـ ${e.current.phone}`;
  }
  if ($('unsureBtn')) { $('unsureBtn').style.display = e.unsureCount ? '' : 'none'; $('unsureN').textContent = e.unsureCount || 0; }
  if (e.unsureCount) line += ` · ${e.unsureCount} ولي أمر ورقهم مش مؤكد وصوله — واقف لحد ما تقرر`;
  if (e.noImageCount) line += ` · ${e.noImageCount} ولي أمر من غير صور — مش هيتبعتلهم`;
  if (e.optoutCount) line += ` · ${e.optoutCount} طلبوا وقف الرسايل`;
  if (e.heldCount) line += ` · ${e.heldCount} طالب مستني في التصحيح: رسم العلامات أو مراجعتك (افتح تبويب التصحيح)`;
  if ((e.status === 'waiting' || e.status === 'error') && e.waitReason) line += ` · (${e.waitReason})`;
  // بند 2.16-1: بدل الانتظار الصامت — عدّاد واضح + زرار «ابدأ فورًا»
  if ($('startBanner')) {
    const st2 = e.starting || [];
    if (st2.length) {
      const s0 = st2[0];
      $('startBanner').style.display = '';
      $('startBanner').innerHTML = '⏳ بدء متدرج لحماية الرقم — أقرب رقم هيبدأ بعد <b>' + s0.secondsLeft + '</b> ثانية' +
        (st2.length > 1 ? ' (و' + (st2.length - 1) + ' رقم كمان)' : '') +
        ' <button class="ghost" onclick="startNow()">ابدأ فورًا</button>';
    } else {
      $('startBanner').style.display = 'none';
    }
  }
  if (e.deferredCount) line += ` · ${e.deferredCount} ولي أمر اتأجلوا لبكرة`;
  if ($('deferWarn')) {
    if (e.deferredCount) {
      const one = (e.deferred || [])[0] || {};
      $('deferWarn').style.display = '';
      $('deferWarn').textContent = `${e.deferredCount} ولي أمر اتأجلوا لبكرة — السبب: ${one.reason && one.reason !== 'الحد اليومي' ? one.reason : `الحد اليومي (الرقم وصل ${one.count || ''}/${one.cap || ''})`}. هيفضلوا على نفس الرقم ومش هيتنقلوا لرقم تاني.`;
    } else {
      $('deferWarn').style.display = 'none';
    }
  }
  $('progTxt').textContent = line;
  if ($('ignoreWarn')) {
    const ig = st.ignored || 0;
    const rep = (STATE && STATE.config && STATE.config.welcome && STATE.config.welcome.repeat) || {};
    const on = rep.enabled !== false;
    $('ignoreWarn').style.display = (on && ig > 0) ? '' : 'none';
    if ($('ignoredCount')) $('ignoredCount').textContent = ig;
  }
  if ($('ignoredInfo')) {
    const ig = st.ignored || 0;
    const due = st.welcomeDue || 0;
    $('ignoredInfo').textContent = ig
      ? `${ig} ولي أمر أخدوا ترحيبين وماردّوش — مستثنيين`
      : (due ? `${due} ولي أمر مستحقين ترحيب` : 'مفيش حد مستثنى');
  }
  const sc = st.scope;
  if (sc) {
    $('scopeInfo').textContent = sc.keys && sc.keys.length
      ? `${sc.keys.length} مجموعة مختارة — الباقي ${sc.pending} ولي أمر من ${sc.guardians}`
      : `كل المجموعات — الباقي ${sc.pending} ولي أمر من ${sc.guardians}`;
  }
}

function labelState(s) {
  return ({ idle: 'متوقف', error: 'وقف بسبب خطأ', running: 'شغال', paused: 'متوقف مؤقتًا', done: 'خلص', waiting: 'مستني' })[s] || s || '—';
}

// ---------- الأرقام ----------
async function addSender() {
  const number = $('newNum').value.trim();
  const name = $('newName').value.trim();
  if (!number) return toast('اكتب الرقم');
  try {
    await api('/api/senders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number, name }) });
    $('newNum').value = ''; $('newName').value = '';
    toast('تمت الإضافة — اضغط «ربط»');
    refresh();
  } catch (e) { toast(e.message); }
}

async function connectSender(id) {
  toast('جاري الاتصال… لو ظهر كود اكتبه في واتساب');
  try { await api('/api/senders/' + id + '/connect', { method: 'POST' }); } catch (e) { toast(e.message); }
  setTimeout(refresh, 2500);
}

async function logoutSender(id) {
  if (!confirm('فصل الرقم ومسح الجلسة؟')) return;
  try { await api('/api/senders/' + id + '/logout', { method: 'POST' }); refresh(); } catch (e) { toast(e.message); }
}

// بند (تقرير أحمد): تعطيل/تشغيل الرقم — الرقم بيفضل في القايمة وبياناته زي ما هي،
// بس بيبطّل ياخد رسايل. التعطيل مش حذف: التوزيع اللي عليه بيفضل مكانه.
async function toggleSender(id, turnOn) {
  try {
    await api('/api/senders/' + id + '/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: !!turnOn })
    });
    toast(turnOn
      ? 'تم تشغيل الرقم — هيرجع ياخد رسايل على نفس التوزيع'
      : 'تم تعطيل الرقم — مش هياخد رسايل، وكارته فضل في القايمة', 5000);
    refresh();
  } catch (e) { toast(e.message, 6000); }
}

// الحذف نهائي — بنسأل الأول ونقول بالظبط إيه اللي هيحصل
async function deleteSender(id) {
  const s = ((STATE && STATE.senders) || []).find(x => x.id === id) || {};
  const nm = s.name || s.number || 'الرقم';
  const ok = confirm('تحذف الرقم «' + nm + '» نهائيًا؟\n\n' +
    '• الرقم هيتشال من البرنامج خالص.\n' +
    '• أولياء الأمور المربوطين عليه هيتحسبوا «من غير رقم» لحد ما توزّعهم من تبويب التوزيع.\n\n' +
    'لو عايز توقفه بس، استخدم «تعطيل» — بيوقف رسايله ومابيلمسش التوزيع.');
  if (!ok) return;
  try {
    await api('/api/senders/' + id + '/delete', { method: 'POST' });
    toast('الرقم اتحذف — راجع التوزيع لو كان عليه أولياء أمور');
    refresh();
  } catch (e) { toast(e.message, 6000); }
}

async function setCap(id, v) {
  try {
    await api('/api/senders/' + id + '/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dailyCap: v }) });
    toast('تم الحفظ');
  } catch (e) { toast(e.message); }
}

// ---------- البيانات ----------
let page = 1;
$('dataDrop').onclick = () => $('dataFile').click();
$('dataFile').onchange = async (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  const modeEl = document.querySelector('input[name="impMode"]:checked');
  const mode = modeEl ? modeEl.value : 'merge';
  $('importResult').textContent = 'جاري القراءة…';
  try {
    // بند 2.16-5: معاينة الأول — بنقول بالأرقام إيه اللي هيحصل قبل أي مسح
    const fd0 = new FormData();
    fd0.append('file', f);
    const pv = await api('/api/import?dry=1&mode=' + encodeURIComponent(mode), { method: 'POST', body: fd0 });
    const p = pv.preview || {};
    let ask;
    if (mode === 'replace') {
      ask = 'الملف فيه ' + p.inFile + ' طالب، وعندك دلوقتي ' + p.current + '.\n\n' +
        'استبدال الكل هيمسح ' + p.deleteIfReplace + ' طالب مش موجودين في الملف.\n' +
        'هيتحدّث ' + p.willUpdate + ' ويتضاف ' + p.willAdd + '.\n\n' +
        'متأكد من الاستبدال الكامل؟';
    } else {
      ask = 'الملف فيه ' + p.inFile + ' طالب، وعندك دلوقتي ' + p.current + '.\n\n' +
        'إضافة/تحديث بس: هيتحدّث ' + p.willUpdate + ' ويتضاف ' + p.willAdd + '، ومش هيتمسح أي طالب.\n\n' +
        'نكمّل؟';
    }
    if (!confirm(ask)) { $('importResult').textContent = 'اتلغى — مفيش أي تغيير في البيانات.'; return; }
    const fd = new FormData();
    fd.append('file', f);
    const r = await api('/api/import?mode=' + encodeURIComponent(mode), { method: 'POST', body: fd });
    const md = r.mode === 'replace' ? 'استبدال الكل' : 'إضافة/تحديث بس';
    let html = `<b style="color:var(--ok)">تم — ${md}</b> · الملف فيه ${(r.preview || {}).inFile || r.imported || 0} طالب` +
      ` · اتضاف ${(r.preview || {}).willAdd || 0} · اتحدّث ${(r.preview || {}).willUpdate || 0}` +
      (r.mode === 'replace' ? ` · اتمسح ${(r.preview || {}).deleted || 0}` : ' · مفيش أي طالب اتمسح') +
      `<div class="muted">إجمالي الطلاب دلوقتي: <b>${r.count}</b> — عدد أولياء الأمور (كرت واحد لكل رقم): <b>${r.guardians}</b></div>`;
    if (r.report && r.report.encoding) html += `<div class="muted">ترميز الملف: ${esc(r.report.encoding)}</div>`;
    if (r.skipped) {
      html += `<div style="color:var(--bad);margin-top:10px"><b>${r.skipped} صف اتشال</b> (رقم ناقص أو غلط) — الطلبة دول مش هيتبعتلهم:</div>`;
      html += `<div style="max-height:240px;overflow:auto;margin-top:6px;border:1px solid var(--line);border-radius:8px;padding:6px">` +
        (r.report.skippedRows || []).map(x => `<div class="muted">صف ${x.row}${x.name ? ' — ' + esc(x.name) : ''} — الرقم: ${esc(x.phone)} — ${esc(x.reason)}</div>`).join('') +
        '</div>';
    }
    if (r.kept && (r.kept.assign || r.kept.pinned || r.kept.groups)) {
      html += `<div class="muted" style="margin-top:10px">اتحفظ من الشغل القديم: ${r.kept.assign} توزيع يدوي · ${r.kept.pinned} تثبيت · ${r.kept.groups} مجموعة فيها غياب</div>`;
    }
    if (r.movedImages) {
      html += `<div style="color:var(--warn);margin-top:10px">${r.movedImages} صورة قديمة مالهاش طالب في الملف الجديد — اتنقلت لمجلد «قديم» جوه الصور (تقدر ترجّعها من تبويب الصور)</div>`;
    }
    if (r.report && r.report.warnings && r.report.warnings.length) {
      html += `<div style="color:var(--warn);margin-top:10px">` + r.report.warnings.map(esc).join('<br>') + '</div>';
    }
    $('importResult').innerHTML = html;
    page = 1;
    refresh(); loadStudents();
  } catch (e) {
    $('importResult').textContent = e.message;
  }
  ev.target.value = '';
};

async function loadStudents() {
  const q = encodeURIComponent($('q').value.trim());
  const g = encodeURIComponent($('fGrade').value);
  const gr = encodeURIComponent($('fGroup').value);
  const stt = encodeURIComponent(($('fStatus') && $('fStatus').value) || '');
  try {
    const r = await api(`/api/students?q=${q}&grade=${g}&group=${gr}&status=${stt}&page=${page}`);
    const sc = r.statusCounts || {};
    $('studentsCount').textContent = `الإجمالي: ${r.total}` + (sc.replied !== undefined
      ? ` · (بعدد أولياء الأمور) رد ${sc.replied} · مردش ${sc.ignored} · مستني رد ${sc.waiting} · لسه ما اتبعتلوش ${sc.notsent || 0}` : '')
      + (sc.incomplete ? ` · ناقص محتاج إكمال ${sc.incomplete}` : '');
    $('pageInfo').textContent = `صفحة ${r.page}`;
    $('studentsTable').querySelector('tbody').innerHTML = r.rows.map(x => {
      // بيانات الصف بتتحفظ في خريطة، والزرار بيشيل الكود في data-code بس.
      // قبل كده الكود والاسم كانوا بيتحطوا جوه onclick كـJSON، واسم فيه &quot;
      // كان بيكسر الزرار ويسمح بحقن JS.
      STU_ROWS.set(String(x.code), x);
      return `
      <tr><td>${esc(x.code)}${x.manual ? ' <span class="chip dim" title="مضاف يدويًا">يدوي</span>' : ''}${x.sheet === 'partial' ? ' <span class="chip bad" title="اتوقف في نص صفحاته — باقي الصفحات هتكمّل لما تشغّل الإرسال تاني">ناقص — محتاج إكمال</span>' : ''}</td><td>${esc(x.name)}</td><td>${esc(x.grade)}</td><td>${esc(x.group)}</td><td>${esc(x.phone)}</td>
      <td>${x.senderName ? esc(x.senderName) + (x.senderActive === false ? ' <span class="chip off">معطّل</span>' : '') : '<span class="muted">—</span>'}</td>
      <td>${x.replied ? '<span class="chip ok">رد ✓</span>' : (x.ignored ? '<span class="chip bad">مردش</span>' : (x.welcomed ? '<span class="chip dim">مستني رد</span>' : '<span class="muted">—</span>'))}</td>
      <td style="white-space:nowrap"><button class="ghost" style="padding:2px 8px" data-act="edit" data-code="${esc(x.code)}">تعديل</button>
      <button class="ghost" style="padding:2px 8px" data-act="del" data-code="${esc(x.code)}">حذف</button></td></tr>`;
    }).join('')
      || '<tr><td colspan="8" class="muted">مفيش بيانات</td></tr>';
    // قوايم الصفوف/المجموعات للفورم (تقدر تختار موجود أو تكتب جديد)
    if (r.grades) $('stuGrades').innerHTML = r.grades.map(g => `<option value="${esc(g)}">`).join('');
    if (r.groups) $('stuGroups').innerHTML = r.groups.map(g => `<option value="${esc(g)}">`).join('');
    if (r.grades && !$('fGrade').dataset.filled) {
      $('fGrade').innerHTML = '<option value="">كل الصفوف</option>' + r.grades.map(x => `<option>${esc(x)}</option>`).join('');
      $('fGrade').dataset.filled = '1';
    }
    if (r.groups) {
      $('fGroup').innerHTML = '<option value="">كل المجموعات</option>' + r.groups.map(x => `<option>${esc(x)}</option>`).join('');
    }
  } catch (e) { toast(e.message); }
}
// ---------- إضافة/تعديل/حذف طالب يدوي (بند 2.17.3) ----------
let stuEditCode = '';   // فاضي = إضافة جديدة
// بيانات صفوف جدول الطلاب — الزرار بيشيل الكود بس (data-code) وبنلاقي الصف من هنا
const STU_ROWS = new Map();

// رسالة الفورم: حمرا واضحة لو فيه غلط، رمادي عادي لو معلومة
function showStuMsg(text, bad) {
  const el = $('stuFormMsg');
  if (!el) return;
  el.textContent = text || '';
  el.className = bad ? 'formerr' : 'muted';
}

// نفس قواعد السيرفر: أرقام عربي-هندي/فارسي بتتحوّل لإنجليزي الأول، وبعدين 11 خانة تبدأ 01
function phoneProblem(raw) {
  let d = String(raw == null ? '' : raw).replace(/[\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g, ch => {
    const c = ch.codePointAt(0);
    if (c >= 0x0660 && c <= 0x0669) return String(c - 0x0660);
    if (c >= 0x06F0 && c <= 0x06F9) return String(c - 0x06F0);
    return String(c - 0xFF10);
  }).replace(/[^\d]/g, '');
  if (!d) return 'اكتب رقم ولي الأمر';
  if (d.indexOf('00') === 0) d = d.slice(2);
  if (d.indexOf('20') === 0) d = '0' + d.slice(2);
  if (!/^01[0125]\d{8}$/.test(d)) return 'رقم ولي الأمر مش مظبوط — 11 خانة تبدأ بـ 010 أو 011 أو 012 أو 015';
  return '';
}

// أزرار الجدول بتتفوّض هنا مرة واحدة: مفيش onclick مبني من البيانات، فمفيش حقن JS
(function () {
  const tbl = $('studentsTable');
  if (!tbl) return;
  tbl.addEventListener('click', ev => {
    const b = ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
    if (!b) return;
    const code = String(b.dataset.code == null ? '' : b.dataset.code);
    if (b.dataset.act === 'edit') { const rec = STU_ROWS.get(code); if (rec) openStudentForm(rec); }
    else if (b.dataset.act === 'del') delStudent(code);
  });
})();

function openStudentForm(rec) {
  stuEditCode = rec ? String(rec.code) : '';
  $('stuFormTitle').textContent = rec ? ('تعديل الطالب ' + rec.code) : 'إضافة طالب جديد';
  $('stuCode').value = rec ? rec.code : '';
  $('stuName').value = rec ? rec.name : '';
  $('stuGrade').value = rec ? rec.grade : '';
  $('stuGroup').value = rec ? rec.group : '';
  $('stuPhone').value = rec ? rec.phone : '';
  $('stuFormMsg').textContent = rec ? 'لو غيّرت الكود: صور الطالب بتتنقل مع الكود الجديد لوحده.' : '';
  $('stuForm').style.display = 'block';
  $('stuCode').focus();
}

function closeStudentForm() {
  stuEditCode = '';
  $('stuForm').style.display = 'none';
  $('stuFormMsg').textContent = '';
}

async function saveStudent() {
  const body = {
    code: $('stuCode').value.trim(),
    name: $('stuName').value.trim(),
    grade: $('stuGrade').value.trim(),
    group: $('stuGroup').value.trim(),
    phone: $('stuPhone').value.trim()
  };
  const msg = $('stuFormMsg');
  // تحقق مبدئي في المتصفح قبل ما نكلم السيرفر
  if (!body.code) { showStuMsg('اكتب كود الطالب', true); return; }
  if (!body.name) { showStuMsg('اكتب اسم الطالب', true); return; }
  const badPhone = phoneProblem(body.phone);
  if (badPhone) { showStuMsg(badPhone, true); $('stuPhone').focus(); return; }
  showStuMsg('بيتحفظ…', false);
  const post = (b) => api(
    stuEditCode ? '/api/students/update' : '/api/students/add',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }
  );
  try {
    let r;
    if (stuEditCode) {
      body.code = stuEditCode;
      body.newCode = $('stuCode').value.trim();
    }
    try {
      r = await post(body);
    } catch (e) {
      // الكود الجديد عنده صور بالفعل — بنسأل قبل ما ننقل حاجة (بند 2.18.1)
      if (e.status === 409 && e.body && e.body.imageConflict) {
        if (!confirm(e.message + '\n\nتحب تكمّل؟')) { showStuMsg('اتلغى — الكود زي ما هو.', false); return; }
        body.forceImages = true;
        r = await post(body);
      } else { throw e; }
    }
    const warn = (r.warnings || []).join(' ');
    toast('تم الحفظ' + (warn ? ' — ' + warn : ''), 6000);
    closeStudentForm();
    loadStudents(); refresh(); loadImages();
  } catch (e) {
    showStuMsg(e.message, true);
  }
}

async function delStudent(code) {
  if (!confirm('تحذف الطالب ' + code + ' من القايمة؟\n\nصوره هتتنقل لمجلد الأرشيف «_قديم» (مش هتتمسح)، وتقدر ترجّعها من تبويب الصور.')) return;
  try {
    const r = await api('/api/students/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code, images: 'archive' }) });
    const im = (r && r.images) || {};
    const extra = im.archived ? ' — ' + im.archived + ' صورة اتنقلت للأرشيف' : ' — مفيش صور ليه';
    toast('الطالب ' + code + ' اتحذف' + extra, 6000);
    loadStudents(); refresh(); loadImages();
  } catch (e) { toast(e.message); }
}

function pageNext() { page++; loadStudents(); }
function pagePrev() { page = Math.max(1, page - 1); loadStudents(); }

// ---------- الصور ----------
$('imgDrop').onclick = () => $('imgFile').click();
$('imgFile').onchange = async (ev) => {
  const files = ev.target.files;
  if (!files || !files.length) return;
  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  $('imgResult').textContent = `جاري الرفع (${files.length} ملف)… ممكن ياخد وقت`;
  try {
    const r = await api('/api/images/upload', { method: 'POST', body: fd });
    $('imgResult').innerHTML = `<b style="color:var(--ok)">تم إضافة ${r.added} صورة</b>${r.pdfs ? ` (من ${r.pdfs} ملف PDF)` : ''}${r.replaced ? `<div class="muted">${r.replaced} صورة قديمة لنفس الطلاب اتنقلت للأرشيف</div>` : ''}` +
      (r.problems && r.problems.length ? `<div style="color:var(--warn)">ملفات اترفضت${r.rejected ? ' (' + r.rejected + ')' : ''}: ${esc(r.problems.join(' | '))}</div>` : '');
    loadImages(); refresh();
  } catch (e) { $('imgResult').textContent = e.message; }
  ev.target.value = '';
};

async function loadImages() {
  try {
    const r = await api('/api/images');
    $('imgStats').innerHTML = `
      <div class="stat"><span>صور موجودة</span><b>${r.files}</b></div>
      <div class="stat"><span>طلاب مطابقين</span><b style="color:var(--ok)">${r.matched}</b></div>
      <div class="stat"><span>ناقص</span><b style="color:${r.missingCount ? 'var(--bad)' : 'var(--ok)'}">${r.missingCount}</b></div>`;
    $('missingBox').innerHTML = r.missingCount
      ? `<div class="muted">أول ${r.missing.length} كود ناقص صور:</div><div style="max-height:200px;overflow:auto;margin-top:6px">` +
        r.missing.map(m => `<span class="chip bad" style="margin:3px">${esc(m.code)} · ${esc(m.name)}</span>`).join('') + '</div>'
      : '<div class="chip ok">' + icon('check') + ' كل الطلاب عندهم صور</div>';
    const amb = r.ambiguous || [];
    if ($('ambCard')) {
      $('ambCard').style.display = amb.length ? '' : 'none';
      $('ambBox').innerHTML = amb.map(a =>
        `<div style="padding:6px 0;border-bottom:1px dashed var(--line)">
           <b dir="ltr">${esc(a.file)}</b>
           <div class="muted" style="margin-top:3px">${esc(a.message)}</div>
         </div>`).join('');
    }
    const oldN = r.old || 0;
    $('oldImgCard').style.display = oldN ? '' : 'none';
    $('oldImgInfo').textContent = oldN ? `فيه ${oldN} صورة في مجلد «قديم»` : '—';
  } catch (e) { toast(e.message); }
}

// ---------- ترتيب مجموعة ----------
async function loadGroups() {
  try {
    const r = await api('/api/groups');
    const fill = (id, first, key) => {
      const old = $(id).value;
      const list = Array.from(new Set(r.groups.map(g => g[key]).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar', { numeric: true }));
      $(id).innerHTML = '<option value="">' + first + '</option>' + list.map(x => `<option>${esc(x)}</option>`).join('');
      if (list.includes(old)) $(id).value = old;
    };
    fill('ordGrade', 'اختر الصف', 'grade');
    fill('ordGroup', 'اختر المجموعة', 'group');
    $('ordInfo').textContent = `عدد المجموعات: ${r.groups.length}`;
    loadGroupStudents();
  } catch (e) { toast(e.message); }
}

async function loadGroupStudents() {
  const grade = $('ordGrade').value, group = $('ordGroup').value;
  if (!grade) { $('ordList').innerHTML = ''; return; }
  try {
    const r = await api(`/api/group-students?grade=${encodeURIComponent(grade)}&group=${encodeURIComponent(group)}`);
    $('ordList').innerHTML = r.students.map(s => `
      <label><input type="checkbox" data-code="${esc(s.code)}" ${s.absent ? '' : 'checked'}> ${esc(s.code)} — ${esc(s.name)}</label>`).join('')
      || '<div class="muted">مفيش طلاب في المجموعة دي</div>';
    $('ordInfo').textContent = `${r.students.length} طالب — علّم الغائب بس (شيل العلامة)`;
  } catch (e) { toast(e.message); }
}

function markAll(v) {
  document.querySelectorAll('#ordList input[type=checkbox]').forEach(c => { c.checked = v; });
}

$('ordDrop').onclick = () => $('ordFile').click();
$('ordFile').onchange = async (ev) => {
  const files = ev.target.files;
  if (!files || !files.length) return;
  const grade = $('ordGrade').value, group = $('ordGroup').value;
  if (!grade) return toast('اختار الصف الأول');
  const absent = [];
  document.querySelectorAll('#ordList input[type=checkbox]').forEach(c => { if (!c.checked) absent.push(c.dataset.code); });
  const fd = new FormData();
  fd.append('grade', grade); fd.append('group', group); fd.append('absent', absent.join(','));
  for (const f of files) fd.append('files', f);
  $('ordResult').textContent = 'جاري الترتيب…';
  try {
    const r = await api('/api/order/assign', { method: 'POST', body: fd });
    $('ordResult').innerHTML = `<b style="color:var(--ok)">تم ترتيب ${r.assigned} صورة على ${r.assigned} طالب</b>`;
    loadImages(); refresh();
  } catch (e) { $('ordResult').textContent = e.message; }
  ev.target.value = '';
};

// ---------- أكواد QR ----------
let QR_GROUPS = [];

async function loadQrMeta() {
  try {
    const r = await api('/api/groups');
    QR_GROUPS = r.groups || [];
    const grades = Array.from(new Set(QR_GROUPS.map(g => g.grade).filter(Boolean)));
    const cur = $('qrGrade').value;
    $('qrGrade').innerHTML = '<option value="">كل الصفوف</option>' +
      grades.map(g => `<option value="${esc(g)}" ${g === cur ? 'selected' : ''}>${esc(g)}</option>`).join('');
    qrFillGroups();
  } catch (e) { toast(e.message); }
}

function qrFillGroups() {
  const g = $('qrGrade').value;
  const groups = Array.from(new Set(QR_GROUPS.filter(x => !g || x.grade === g).map(x => x.group).filter(Boolean)));
  const cur = $('qrGroup').value;
  $('qrGroup').innerHTML = '<option value="">كل المجموعات</option>' +
    groups.map(x => `<option value="${esc(x)}" ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const n = QR_GROUPS.filter(x => (!g || x.grade === g) && (!$('qrGroup').value || x.group === $('qrGroup').value))
    .reduce((a, x) => a + (x.count || 0), 0);
  $('qrInfo').textContent = n ? `عدد الطلاب في الاختيار: ${n} — دول اللي بيتحدد منهم طلاب الامتحان المخصص تحت` : 'مفيش طلاب في الاختيار ده';
}

$('qrDrop').onclick = () => $('qrScanFile').click();
$('qrScanFile').onchange = async (ev) => {
  const input = ev.target;
  // بند 2.17.8 (عطل أحمد: التبويب واقف ومش بيرجع يقرا نفس الملف):
  // 1) بنفضّي الخانة فورًا — المتصفح مابيبعتش change لو نفس الملف اتحط تاني في نفس الخانة.
  // 2) بناخد نسخة من الملفات في مصفوفة قبل أي شغل.
  const files = Array.from(input.files || []);
  try { input.value = ''; } catch (e) { /* ignore */ }

  const box = $('qrScanResult');
  if (!files.length) { box.textContent = 'مفيش ملف اتختار.'; return; }

  const dry = !!($('qrDry') && $('qrDry').checked);
  const names = files.map(f => f.name).join(' · ');
  const groups = [], unknowns = [], problems = [];
  $('qrTable').querySelector('tbody').innerHTML = '';
  $('qrUnknownBox').innerHTML = '';

  // حالة القراءة: اسم الملف + شريط تقدم حقيقي + زرار إلغاء
  let secs = 0, timer = null, poll = null, ctrl = null, cancelled = false;
  box.innerHTML = '<div><b>بقرأ: ' + esc(names) + '…</b> <span class="muted" id="qrScanSecs">(0 ثانية)</span></div>' +
    '<div style="margin-top:8px;background:var(--line);border-radius:6px;height:10px;overflow:hidden"><div id="qrScanBar" style="height:100%;width:0%;background:var(--ok);transition:width .25s"></div></div>' +
    '<div id="qrScanStep" class="muted" style="margin-top:6px">بجهّز الصفحات…</div>' +
    '<div id="qrScanSlow" style="color:var(--warn);margin-top:6px;display:none">لسه شغال… الملف كبير شوية. تقدر تستنى أو تلغي وترجع تاني.</div>' +
    '<div style="margin-top:8px"><button class="ghost" id="qrCancelBtn">إلغاء القراءة</button></div>';
  const secsEl = document.getElementById('qrScanSecs');
  const slowEl = document.getElementById('qrScanSlow');
  const cancelBtn = document.getElementById('qrCancelBtn');
  // بند 2.19.11: المسح ليه هوية من أول لحظة، فالإلغاء بيروح للمسح الصح
  const myScanId = 'ui' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  if (cancelBtn) cancelBtn.onclick = async () => {
    cancelled = true;
    if (cancelBtn) { cancelBtn.disabled = true; cancelBtn.textContent = 'بوقف…'; }
    let info = null;
    try {
      const rr = await fetch('/api/qr/scan/cancel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scanId: myScanId })
      });
      info = await rr.json();
    } catch (e) { /* ignore */ }
    // لو السيرفر لسه بيرفع، مفيش أي حاجة اتلمست — نقدر نقفل الطلب بأمان
    // ولو بقى بيقرا أو بيحفظ، بنسيبه يرد بالرسالة الحقيقية
    if (info && info.phase === 'upload') { if (ctrl) { try { ctrl.abort(); } catch (e) { /* ignore */ } } }
  };
  timer = setInterval(() => {
    secs += 1;
    if (secsEl) secsEl.textContent = '(' + secs + ' ثانية)';
    if (secs >= 90 && slowEl) slowEl.style.display = 'block';
  }, 1000);
  const stopTimer = () => {
    if (timer) { clearInterval(timer); timer = null; }
    if (poll) { clearInterval(poll); poll = null; }
  };
  // شريط التقدم: بنسأل السيرفر عن عدد الصفحات اللي خلصت من الإجمالي
  poll = setInterval(async () => {
    try {
      // بند 2.19.13: بنسأل على شريط المسح بتاعنا بالهوية، مش أي شريط
      const pr = await fetch('/api/qr/scan/progress?scanId=' + encodeURIComponent(myScanId));
      if (!pr.ok) return;
      const j = await pr.json();
      if (!j || !j.active) return;
      const bar = document.getElementById('qrScanBar');
      const step = document.getElementById('qrScanStep');
      // بند 2.19.9: التحميل ليه عدّاد لوحده — الشريط مايروحش 100% ويرجع صفر
      const isLoad = j.phase === 'load' && j.loadTotal;
      const d = isLoad ? (j.loaded || 0) : (j.done || 0);
      const t = isLoad ? j.loadTotal : (j.total || 0);
      if (!t) return;
      const pct = Math.min(100, Math.round((d / t) * 100));
      if (bar) bar.style.width = pct + '%';
      const label = isLoad ? 'بجهّز الصفحات' : (j.phase === 'save' ? 'بحفظ الصفحات' : 'بقرأ الأكواد');
      if (step) step.textContent = label + ' — ' + d + ' من ' + t + ' (' + pct + '%)';
    } catch (e) { /* ignore */ }
  }, 500);

  try {
    const post = async (replace) => {
      const fd = new FormData();
      for (const f of files) fd.append('files', f);
      if (dry) fd.append('dry', '1');
      if (replace) fd.append('replace', '1');
      ctrl = new AbortController();
      return api('/api/qr/scan', { method: 'POST', body: fd, signal: ctrl.signal, headers: { 'X-Scan-Id': myScanId } });
    };

    let r = await post(false);
    // بند 2.19.11: بنقول اللي حصل فعلًا (اتحفظ كام قبل الإلغاء) بدل «مفيش حاجة اتغيرت»
    if (r && r.cancelled) {
      stopTimer();
      box.innerHTML = '<span style="color:var(--warn)">' + esc(r.error || 'القراءة اتلغت') + '</span>';
      if (!dry) { loadImages(); refresh(); }
      return;
    }
    const need = (r.groups || []).filter(g => g.needsConfirm);
    if (need.length && !dry) {
      const msg = need.map(g => (g.code + ' — ' + (g.name || '') + ': عنده ' + g.existing + ' صورة محفوظة')).join('\n');
      if (confirm('فيه ' + need.length + ' طالب عندهم صور محفوظة هتتستبدل بالجديد:\n' + msg + '\n\nتستبدل؟')) {
        // من غير رفع ولا مسح تاني: بنكمّل من نتيجة المسح الأول (لو الجلسة لسه موجودة)
        let confirmed = null;
        if (r.scanId) {
          try {
            confirmed = await api('/api/qr/scan/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scanId: r.scanId }) });
          } catch (e) {
            if (e.status !== 410) throw e;
            confirmed = null;
          }
        }
        r = confirmed || await post(true);
      }
    }
    stopTimer();
    groups.push(...(r.groups || []));
    unknowns.push(...(r.unknowns || []));
    problems.push(...(r.problems || []));
    renderScan(groups, unknowns, problems, r.stats || {}, dry);
    if (!dry) { loadImages(); refresh(); }
  } catch (e) {
    stopTimer();
    const aborted = cancelled || (e && (e.name === 'AbortError' || /abort/i.test(String(e.message || ''))));
    if (aborted) {
      box.innerHTML = '<span style="color:var(--warn)">القراءة اتلغت — مفيش أي حاجة اتغيرت. اختار الملف تاني عادي.</span>';
    } else {
      box.innerHTML = '<span style="color:var(--bad)">فشل: ' + esc((e && e.message) || String(e)) + '</span>';
    }
  }
};

function renderScan(groups, unknowns, problems, stats, dry) {
  const rows = groups.map(g => '<tr><td>' + esc(g.code) + '</td><td>' + esc(g.name || '—') + '</td>' +
      '<td>' + esc(g.grade || '') + (g.group ? ' / ' + esc(g.group) : '') + '</td>' +
      '<td>' + g.pages + '</td>' +
      '<td>' + (g.replacement
        ? '<span style="color:var(--warn)">بديل (متحفظش)</span> <button class="ghost" onclick="replaceOne(\'' + esc(g.code) + '\')">استبدل</button>'
        : (g.needsConfirm
          ? '<span style="color:var(--warn)">محتاج تأكيد (' + g.existing + ' صورة محفوظة)</span>'
          : (g.saved ? '<span style="color:var(--ok)">اتحفظ</span>' : '<span class="muted">فحص فقط</span>'))) + '</td></tr>').join('');
  $('qrTable').querySelector('tbody').innerHTML = rows || '<tr><td colspan="5" class="muted">مفيش نتايج</td></tr>';

  // بند 2.15: قايمة «غير معروف» سريعة: صورة الصفحة + خانة كود + Enter، والتركيز بينتقل لوحده
  const uCards = unknowns.map(u => '<div class="unk" id="unk_' + esc(u.id) + '" style="display:flex;gap:12px;align-items:flex-start;border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:10px">' +
      (u.img ? '<img src="' + esc(u.img) + '" alt="صفحة ' + u.page + '" onclick="window.open(this.src, \'_blank\')" title="اضغط للتكبير" style="width:300px;max-height:430px;object-fit:contain;background:#fff;border-radius:8px;cursor:zoom-in;flex:0 0 auto">' : '<div class="muted" style="width:300px">مفيش صورة</div>') +
      '<div style="flex:1 1 auto">' +
      '<div style="margin-bottom:4px"><b>صفحة ' + u.page + ':</b> ' + esc(u.reason || '') +
        ((u.count || 1) > 1
          ? ' <span class="chip" style="background:#1e3a5f;color:#cbd5e1">الحزمة فيها ' + u.count + ' صفحات: ' + (u.pages || []).join('، ') + ' — هيتحفظوا كلهم للطالب</span>'
          : '') +
      '</div>' +
      ((u.extraImgs && u.extraImgs.length)
        ? '<div class="muted" style="margin-bottom:6px;font-size:12.5px">الصفحات اللي بعدها (من غير كود) بتتحسب على نفس الحزمة: ' +
          u.extraImgs.map((src, i) => '<img src="' + esc(src) + '" alt="صفحة إضافية" onclick="window.open(this.src, \'_blank\')" title="اضغط للتكبير" style="width:80px;height:110px;object-fit:contain;background:#fff;border:1px solid var(--line);border-radius:6px;margin-inline-start:6px;cursor:zoom-in">').join('') +
          '</div>'
        : '') +
      (u.hint ? '<div class="muted" style="margin-bottom:8px;font-size:12.5px">' + esc(u.hint) + '</div>' : '') +
      (u.id
        ? '<input class="unkcode" id="asg_' + esc(u.id) + '" placeholder="كود الطالب" autocomplete="off" spellcheck="false" onkeydown="unkKey(event, \'' + esc(u.id) + '\')" style="width:150px;font-size:18px;padding:8px"> ' +
          '<button class="act" onclick="assignUnknown(\'' + esc(u.id) + '\')">اربط (Enter)</button>' +
          '<div class="muted" style="margin-top:8px">اكتب الكود من الصورة (الكود مطبوع بحجم مقروء) واضغط Enter — التركيز بينتقل للصفحة اللي بعدها لوحدها.</div>'
        : '<span class="muted">—</span>') +
      '</div></div>').join('');
  $('qrUnknownBox').innerHTML = unknowns.length
    ? '<h3 style="margin:0 0 8px">غير معروف (' + unknowns.length + ')</h3>' +
      '<p class="muted" style="margin:0 0 10px">البرنامج مابيقراش الكود المكتوب بإيد (مفيش قراءة يدوية أوتوماتيك — غلطة حرف واحد بتروح الشيت لولي أمر غلط). بص على الصورة واكتب الكود بنفسك.</p>' +
      uCards
    : '';
  focusNextUnknown();

  const zeroNote = groups.length ? '' : '<div style="margin-top:8px;color:var(--bad)"><b>مفيش أي كود QR اتقرأ في الملف ده.</b> ' +
    'يا إما الورق مش مطبوع من البرنامج (مفيش كود)، يا إما الصور مش واضحة، يا إما صيغة الـPDF مش مدعومة — التفاصيل في السطور تحت.</div>';
  $('qrScanResult').innerHTML = zeroNote + '<b style="color:var(--ok)">' + (stats.students || 0) + ' طالب</b> · ' +
    (stats.pagesMatched || 0) + ' ورقة مرتبطة' +
    (stats.replacements ? ' · <span style="color:var(--warn)">' + stats.replacements + ' بديل</span>' : '') +
    (unknowns.length ? ' · <span style="color:var(--warn)">' + unknowns.length + ' غير معروف</span>' : '') +
    (dry ? ' <span class="chip warn">فحص فقط — مفيش حفظ</span>' : '') +
    (problems.length ? '<div class="muted" style="margin-top:6px">' + problems.slice(0, 6).map(esc).join('<br>') + '</div>' : '');
}

async function replaceOne(code) {
  if (!confirm('استبدال صور الطالب ' + code + ' بالملف الجديد؟')) return;
  try {
    const r = await api('/api/qr/replace', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code }) });
    toast('تم الاستبدال — ' + r.files + ' ملف');
    loadImages(); refresh();
  } catch (e) { toast(e.message); }
}

// بند 2.15: التركيز بينتقل لخانة الصفحة اللي بعدها بعد كل ربط
function focusNextUnknown() {
  const inputs = Array.from(document.querySelectorAll('#qrUnknownBox input.unkcode'));
  const next = inputs.find(i => !i.disabled);
  if (next) { try { next.focus(); } catch (e) {} }
}

function unkKey(ev, id) {
  if (ev && (ev.key === 'Enter' || ev.keyCode === 13)) { ev.preventDefault(); assignUnknown(id); }
}

// بند 2.17.9 (تقرير معاينة أحمد): نقر مزدوج على «اربط» أو Enter مرتين كان بيبعت
// الطلب مرتين → صفحة مكررة في شيت الطالب. الحراسة على 3 مستويات: الخانة والزر
// بيتقفلوا فورًا، والطلب المتكرر لنفس الصفحة مابيتبعتش، والبرنامج نفسه بيرفض
// تكرار نفس الصفحة (سجل ربط + بصمة الصورة).
const assignBusy = new Set();

async function assignUnknown(id) {
  if (assignBusy.has(id)) return;
  const el = document.getElementById('asg_' + id);
  const code = el ? el.value.trim() : '';
  if (!code) { toast('اكتب كود الطالب'); if (el) el.focus(); return; }
  const btn = el && el.parentElement ? el.parentElement.querySelector('button') : null;
  assignBusy.add(id);
  if (btn) btn.disabled = true;
  if (el) el.disabled = true;
  try {
    const r = await api('/api/qr/assign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, code: code }) });
    toast(r && r.already
      ? 'الصفحة دي كانت اتربطت خلاص بالطالب ' + (r.code || code) + ' — مفيش حاجة اتضافت'
      : 'اتربطت بالطالب ' + (r && r.code ? r.code : code) + ((r && r.pages > 1) ? ' (' + r.pages + ' صفحات)' : ''));
    // بنشيل الكارت من القايمة وننقل التركيز للي بعده — من غير ما نلف بين شاشات
    const card = document.getElementById('unk_' + id);
    if (card) card.remove();
    const box = $('qrUnknownBox');
    if (box && !box.querySelector('input.unkcode')) {
      box.innerHTML = '<div class="muted">خلصت — كل الصفحات «غير معروف» اتربطت ✅</div>';
    }
    focusNextUnknown();
    loadImages();
  } catch (e) {
    if (btn) btn.disabled = false;
    if (el) el.disabled = false;
    toast(e.message, 6000);
    if (el) el.focus();
  } finally {
    assignBusy.delete(id);
  }
}

// ---------- التوزيع ----------
// المثبتين على رقم اتشال: البرنامج ماينقلهمش لوحده، بيسأل الأول ويقول العدد والوجهة
async function askMoveMissing(r, endpoint) {
  if (!r || !r.missing) return '';
  const parts = Object.keys(r.targets || {}).map(k => `${k} ← ${r.targets[k]} ولي أمر`).join('\n');
  const msg = `فيه ${r.missing} ولي أمر مثبتين على رقم اتشال من الأرقام.\n` +
    `سيبتهم على الرقم القديم زي ما هما، مابنقلهمش لوحدي.\n\n` +
    (parts ? `لو وافقت على نقلهم هيتوزعوا كده:\n${parts}\n\n` : '') +
    `تنقلهم دلوقتي؟`;
  if (!confirm(msg)) return ` · ${r.missing} مثبتين على رقم اتشال سايبهم زي ما هما`;
  try {
    const r2 = await api(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ moveMissing: true }) });
    return ` · ${r2.movedMissing || r.missing} اتنقلوا لرقم تاني`;
  } catch (e) { return ` · النقل فشل: ${e.message}`; }
}

async function autoAssign() {
  try {
    const r = await api('/api/assign/auto', { method: 'POST' });
    const extra = await askMoveMissing(r, '/api/assign/auto');
    toast(`تم — ${r.added} ولي أمر جديد اتوزّع${r.replanned ? `، ${r.replanned} اتعاد ترتيبهم` : ''}، ${r.kept} فضلوا زي ما هما${extra}`);
    refresh(); loadAssignOverview();
  } catch (e) { toast(e.message); }
}

async function manualAssign() {
  const phone = $('mPhone').value.trim();
  const senderId = $('mSender').value;
  if (!phone) return toast('اكتب رقم ولي الأمر');
  try {
    const r = await api('/api/assign/manual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, senderId }) });
    toast('تم — ' + (r.phone || ''));
  } catch (e) { toast(e.message); }
}

async function byGroupAssign() {
  try {
    const r = await api('/api/assign/by-group', { method: 'POST' });
    const extra = await askMoveMissing(r, '/api/assign/by-group');
    toast(`تم — ${r.added} ولي أمر جديد على ${r.sendersUsed} رقم (بلوك لكل صف/مجموعة)${r.replanned ? `، ${r.replanned} اتعاد ترتيبهم` : ''}${extra}`);
    refresh(); loadAssignOverview();
  } catch (e) { toast(e.message); }
}

async function resetAssign() {
  if (!confirm('ده هيمسح التثبيت اليدوي وتثبيت كل أولياء الأمور، والتوزيع هيبدأ من الأول. تحديد الصفوف والمجموعات بيفضل. نكمل؟')) return;
  try {
    const r = await api('/api/assign/reset', { method: 'POST' });
    toast(`تم — اتمسح تثبيت ${r.cleared} ولي أمر`);
    refresh(); loadAssignOverview();
  } catch (e) { toast(e.message); }
}

// ---------- توزيع يدوي بالصفوف والمجموعات ----------
async function loadAssignOverview() {
  const box = $('assignRules');
  if (!box) return;
  try {
    const r = await api('/api/assign/overview');
    if (!r.senders.length) { box.innerHTML = '<div class="muted">ضيف أرقام الأول من تبويب الأرقام.</div>'; return; }
    if (!r.grades.length) { box.innerHTML = '<div class="muted">ارفع ملف الطلاب الأول من تبويب البيانات.</div>'; return; }

    // الجدول بيقول اللي جواه فعلاً: العمود الأول صف دراسي (ومجموعة)، مش اسم طالب.
    // والأعمدة الرقمية بقت عمودين منفصلين برقم واحد في كل خانة عشان تتحاذى تحت هيدرها.
    const table = (rows, type, title, hint) => `
      <div style="margin-bottom:18px">
        <div class="muted" style="font-weight:700;margin-bottom:2px">${title}</div>
        <div class="muted" style="margin-bottom:8px;font-size:12px">${hint}</div>
        <div class="tblwrap"><table class="rules"><thead><tr>
          <th>${type === 'group' ? 'الصف / المجموعة' : 'الصف'}</th>
          <th class="num">عدد الطلاب</th>
          <th class="num">عدد أولياء الأمور</th>
          <th>الرقم اللي بيبعت منه</th>
          <th>الوضع الحالي</th>
        </tr></thead><tbody>
        ${rows.map(x => {
          const parts = String(x.key || '').split('||');
          const name = type === 'group'
            ? `<b>${esc(parts[0] || 'بدون صف')}</b><span class="sub">مجموعة: ${esc(parts[1] || 'بدون مجموعة')}</span>`
            : `<b>${esc(parts[0] || 'بدون صف')}</b>`;
          const now = x.rule
            ? `${esc(x.ruleName || '')} <span class="chip ok">محدد من الجدول</span>`
            : (x.mainSenderName ? `${esc(x.mainSenderName)}${x.mixed ? ' <span class="chip warn">مختلط</span>' : ''}` : '—');
          return `<tr>
          <td>${name}</td>
          <td class="num">${x.students}</td>
          <td class="num">${x.guardians}</td>
          <td><select data-type="${type}" data-key="${esc(x.key)}" title="الرقم اللي بيبعت منه">
            <option value="">تلقائي (من التوزيع)</option>
            ${r.senders.map(s => `<option value="${s.id}" ${s.id === x.rule ? 'selected' : ''}>${esc(s.name || s.number)}</option>`).join('')}
          </select></td>
          <td>${now}</td>
        </tr>`;
        }).join('')}
        </tbody></table></div>
      </div>`;

    box.innerHTML = table(r.groups, 'group', 'المجموعات (صف / مجموعة)',
        'كل سطر ده صف دراسي ومجموعة — مش اسم طالب. اسم الصف فوق، واسم المجموعة تحته.')
      + table(r.grades, 'grade', 'الصفوف',
        'كل سطر ده صف دراسي كامل (كل مجموعاته).')
      + `<div class="muted" style="font-size:12px;line-height:1.9">«مختلط» يعني أولياء أمور الصف موزّعين على أكتر من رقم. لو حددت رقم من الجدول، الصف كله هيتبعت من الرقم ده.</div>`
      + `<div class="muted" style="margin-top:8px">تحديد فردي: ${r.manualCount} ولي أمر · متثبتين: ${r.pinnedCount || 0} · الوضع العام: ${r.assignMode === 'group' ? 'بلوك لكل مجموعة' : 'متوازن'}</div>`;

    box.querySelectorAll('select[data-key]').forEach(sel => {
      sel.onchange = () => setRule(sel.dataset.type, sel.dataset.key, sel.value);
    });
  } catch (e) { box.innerHTML = '<div class="muted">' + esc(e.message) + '</div>'; }
}

async function setRule(type, key, senderId) {
  try {
    await api('/api/assign/rule', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, key, senderId })
    });
    toast(senderId ? 'تم تحديد الرقم' : 'تم الرجوع للتلقائي');
    loadAssignOverview(); refresh();
  } catch (e) { toast(e.message); loadAssignOverview(); }
}

// ---------- النطاق والسرعة ----------
async function loadScopeMeta() {
  try {
    if (!STATE) await refresh();
    const r = await api('/api/groups');
    const cfg = (STATE && STATE.config) || {};
    const sel = new Set((cfg.scope && cfg.scope.keys) || []);
    const box = $('scopeList');
    if (!r.groups.length) { box.innerHTML = '<div class="muted">ارفع ملف الطلاب الأول من تبويب البيانات</div>'; return; }
    box.innerHTML = r.groups.map(g => `
      <label><input type="checkbox" data-key="${esc(g.key)}" ${sel.has(g.key) ? 'checked' : ''}>
        ${esc(g.grade || '—')} / ${esc(g.group || 'بدون مجموعة')}
        <span class="tag">(${g.guardians} ولي أمر · ${g.count} طالب)</span></label>`).join('');
    $('combineAll').checked = !!cfg.combineAll;
  } catch (e) { toast(e.message); }
}

function scopeAll(v) {
  document.querySelectorAll('#scopeList input[type=checkbox]').forEach(c => { c.checked = v; });
}

async function saveScope() {
  const keys = Array.from(document.querySelectorAll('#scopeList input[type=checkbox]')).filter(c => c.checked).map(c => c.dataset.key);
  try {
    await api('/api/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: { keys }, combineAll: $('combineAll').checked })
    });
    toast(keys.length ? `تم تحديد ${keys.length} مجموعة` : 'النطاق: كل المجموعات');
    refresh(); loadScopeMeta();
  } catch (e) { toast(e.message); }
}

function showConcWarn(n) {
  const box = $('concWarn');
  if (!box) return;
  if (n > 4) { box.style.display = 'block'; $('concWarnN').textContent = n; }
  else box.style.display = 'none';
}

async function saveStartSpread() {
  const v = Math.min(15, Math.max(0, Number($('startSpread').value) || 0));
  try {
    await api('/api/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startSpreadMin: v })
    });
    $('startSpread').value = v;
    toast(v ? `تم الحفظ — كل رقم هيبدأ بعد تأخير عشوائي لحد ${v} دقيقة` : 'تم الحفظ — كل الأرقام هتبدأ مع بعض');
    refresh();
  } catch (e) { toast(e.message); }
}

async function saveConc() {
  const v = Math.min(10, Math.max(1, Number($('conc').value) || 1));
  try {
    await api('/api/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ concurrency: v })
    });
    $('conc').value = v;
    toast(`وضع السرعة: ${v} رقم في نفس الوقت`);
    refresh();
  } catch (e) { toast(e.message); }
}

// ---------- الإرسال ----------
async function saveSettings() {
  const body = {
    delays: { min: Number($('dMin').value), max: Number($('dMax').value) },
    sameNumberGap: $('sameGap') ? Number($('sameGap').value) : 3,
    parentDayMax: $('parentMax') ? Number($('parentMax').value) : 15,
    hoursOn: $('hoursOn').checked, hourFrom: Number($('hourFrom').value), hourTo: Number($('hourTo').value),
    warmup: $('warmup').checked, sendMissingText: $('sendMissingText').checked,
    restEvery: Number($('restEvery').value) || 0,
    restMinutes: Number($('restMinutes').value) || 0,
    dailyCap: Number($('dCap').value),
    testMode: $('testMode').checked,
    testNumber: $('testNumber').value,
    testLimit: Number($('testLimit').value) || 1,
    stampCode: $('stampCode').checked,
    ignoreDailyCap: $('ignoreDailyCap') ? $('ignoreDailyCap').checked : false
  };
  try {
    const r = await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.warning) toast(r.warning, 5200);
    else toast(r.clearedTest ? `تم الحفظ — اتمسح ${r.clearedTest} سطر تجربة من السجل` : 'تم الحفظ');
    refresh();
  }
  catch (e) { toast(e.message); }
}

// بند 2.12-1: صياغات الترحيب ونص الصورة — إضافة/حذف/تعديل
function variantValues(containerId) {
  return Array.from(document.querySelectorAll('#' + containerId + ' textarea')).map(t => t.value);
}
function updateVariantCount(containerId) {
  const el = $(containerId === 'welcomeVariants' ? 'welcomeVariantCount' : 'captionVariantCount');
  if (el) {
    const n = variantValues(containerId).filter(x => x.trim()).length;
    el.textContent = n ? `${n} صياغة` : 'مفيش صياغة';
  }
}
function renderVariants(containerId, list) {
  const box = $(containerId);
  if (!box) return;
  if (box.querySelector('textarea:focus')) return; // بيكتب — مانلمسش
  const items = (Array.isArray(list) && list.length ? list : ['']);
  box.innerHTML = items.map((t, i) => `
    <div style="display:flex;gap:6px;align-items:flex-start;margin-bottom:6px">
      <textarea data-vi="${i}" rows="4" class="varea" oninput="updateVariantCount('${containerId}')">${esc(t || '')}</textarea>
      <button class="ghost" title="امسح الصياغة" onclick="removeVariant('${containerId}',${i})">🗑</button>
    </div>`).join('');
  updateVariantCount(containerId);
}
function addVariant(containerId) {
  const list = variantValues(containerId);
  list.push('');
  renderVariants(containerId, list);
  const box = $(containerId);
  const tas = box ? box.querySelectorAll('textarea') : [];
  if (tas.length) tas[tas.length - 1].focus();
}
function removeVariant(containerId, idx) {
  const list = variantValues(containerId);
  if (list.filter(x => x.trim()).length <= 1) { toast('لازم تفضل صياغة واحدة على الأقل'); return; }
  list.splice(idx, 1);
  renderVariants(containerId, list.length ? list : ['']);
}

async function saveWelcome() {
  const wv = variantValues('welcomeVariants').map(x => x.trim()).filter(Boolean);
  const caps = variantValues('captionVariants').map(x => x.trim()).filter(Boolean);
  const body = {
    welcome: { enabled: $('welcomeOn') ? $('welcomeOn').checked : true, text: wv[0] || '', variants: wv },
    captions: caps,
    welcomeRepeat: { enabled: $('welcomeRepeat').checked, days: Number($('welcomeRepeatDays').value) || 4 },
    missingImageText: $('missingText').value
  };
  try {
    await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    toast('تم حفظ رسالة الترحيب');
    pollSend(); refresh();
  } catch (e) { toast(e.message); }
}

async function resetWelcome(scope) {
  const all = scope === 'all';
  const msg = all
    ? 'هيترجع الترحيب من الأول لكل الأرقام، حتى اللي ردوا — متأكد؟'
    : 'هيتبعت ترحيب تاني للمردوشين بس (اللي استلموا ترحيبين وماردّوش). اللي رد مايتلمسش — متأكد؟';
  if (!confirm(msg)) return;
  try {
    const r = await api('/api/welcome/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: all ? 'all' : 'ignored' }) });
    toast(all ? `تم — ${r.cleared} رقم رجعوا من الأول` : `تم — ${r.cleared} ولي أمر مردوش (اللي ردوا مالمستهمش)`);
    pollSend();
  } catch (e) { toast(e.message); }
}

function retryUnsure() {
  if (!confirm('الورق ده طلع والنت فصل قبل ما واتساب يأكد، فممكن يكون وصل فعلًا.\n\nاسأل أولياء الأمور الأول. تبعته تاني؟')) return;
  startSend(false, true);
}
async function startSend(retry, unsure) {
  try {
    const includeIgnored = !!($('includeIgnored') && $('includeIgnored').checked);
    const r = await api('/api/send/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retryFailed: retry, retryUnsure: !!unsure, includeIgnored, concurrency: Math.min(10, Math.max(1, Number($('conc').value) || 1)) }) });
    if (r.held) toast(`بدأ الإرسال — ${r.held} طالب مستنيين رسم العلامات أو مراجعتك في تبويب التصحيح`, 6000);
    else toast('بدأ الإرسال — ' + labelState(r.engine.status));
    pollSend();
  } catch (e) { toast(e.message); }
}
async function sendWelcomeOnly() {
  if (!confirm('إرسال رسالة الترحيب لكل أولياء الأمور من غير شيتات؟')) return;
  try {
    const r = await api('/api/send/welcome-only', { method: 'POST' });
    toast('بدأ إرسال الترحيب فقط');
    pollSend();
  } catch (e) { toast(e.message); }
}

function renderOptout(list) {
  const box = $('optoutList');
  if (!box) return;
  box.innerHTML = (list || []).length
    ? list.map(x => `<div class="row" style="margin-top:6px"><b dir="ltr">${esc(x.phone)}</b><span class="muted">${esc(x.text)}</span><button class="ghost" data-back="${esc(x.phone)}">رجّعه للإرسال</button></div>`).join('')
    : '<span class="muted">مفيش حد طلب وقف الرسايل.</span>';
  box.querySelectorAll('[data-back]').forEach(b => { b.onclick = () => setOptout(b.dataset.back, false); });
}
async function setOptout(phone, on) {
  if (!on && !confirm('ولي الأمر ده طلب وقف الرسايل. ترجّعه للإرسال؟ اعمل كده بس لو هو اللي طلب.')) return;
  try {
    await api('/api/optout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, on }) });
    if ($('optoutPhone')) $('optoutPhone').value = '';
    pollSend();
  } catch (e) { toast(e.message); }
}

async function clearJidmap() {
  if (!confirm('مسح ذاكرة فحص الأرقام؟ البرنامج هيسأل واتساب عن كل رقم من الأول.')) return;
  try {
    await api('/api/jidmap/clear', { method: 'POST' });
    toast('اتمسحت — هيتم فحص الأرقام من جديد');
    refresh();
  } catch (e) { toast(e.message); }
}

async function clearImages() {
  if (!confirm('مسح كل الصور (بما فيها الصور القديمة)؟ الطلاب والتوزيع والسجل هيفضلوا زي ما هم.')) return;
  try {
    const r = await api('/api/images/clear', { method: 'POST' });
    const parts = [`اتمسح ${r.deleted} صورة`];
    if (r.oldDeleted) parts.push(`${r.oldDeleted} قديمة`);
    if (r.preparedDeleted) parts.push(`${r.preparedDeleted} مجهزة`);
    if (r.skipped) parts.push(`اتخطى ${r.skipped} مجلد`);
    if (r.errors && r.errors.length) parts.push(`${r.errors.length} ملف مش قادر يتمسح`);
    $('imgClearInfo').textContent = parts.join(' · ');
    toast(parts.join(' · '), 5000);
    loadImages(); refresh();
  } catch (e) { toast(e.message); }
}

async function pruneReplies() {
  try {
    const r = await api('/api/replies/prune', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    toast(r.removed ? `اتشال ${r.removed} رقم مش ولي أمر — فاضل ${r.kept}` : 'مفيش أرقام غريبة في الردود');
    pollSend(); refresh();
  } catch (e) { toast(e.message); }
}

async function pauseSend() { try { await api('/api/send/pause', { method: 'POST' }); pollSend(); } catch (e) { toast(e.message); } }
async function stopSend() { try { await api('/api/send/stop', { method: 'POST' }); pollSend(); } catch (e) { toast(e.message); } }

const LOG_STATES = {
  sent: { c: 'var(--ok)', t: 'تم' },
  partial: { c: 'var(--warn)', t: 'تم ناقص' },
  failed: { c: 'var(--bad)', t: 'فشل' },
  test: { c: 'var(--acc)', t: 'تجربة' },
  textonly: { c: 'var(--warn)', t: 'رسالة بدون شيت' },
  welcome: { c: 'var(--acc)', t: 'ترحيب فقط' }
};

async function pollSend() {
  try {
    const r = await api('/api/send/status');
    renderSendStatus(r.status);
    renderOptout(r.optout);
    const replies = r.replies || {};
    $('sendLog').innerHTML = r.log.map(l => {
      const d = new Date(l.ts).toLocaleTimeString('ar-EG');
      const st = LOG_STATES[l.status] || { c: '#9aa4c0', t: l.status };
      let line = `<span style="color:${st.c};font-weight:700">${st.t}</span> ${d} — ${esc(l.phone)}`;
      if (l.senderName) line += ` <span class="tag">من: ${esc(l.senderName)}</span>`;
      if (l.status === 'test') line += ` → رقمك ${esc(l.testTo || '')} (${l.messages} رسالة)`;
      else if (l.status === 'welcome') line += ' (ترحيب)';
      else if (l.status === 'sent' || l.status === 'partial' || l.status === 'textonly') line += ` (${l.messages} رسالة)`;
      if (l.welcome) line += ` <span class="chip dim">مع ترحيب</span>`;
      if (l.replied) line += ` <span class="chip ok">رد ✓</span>`;
      if (l.error) line += ' — ' + esc(l.error);
      return `<div>${line}</div>`;
    }).join('') || '<div class="muted">مفيش سجل لسه</div>';
    const w = r.welcome || {};
    $('welcomeInfo').textContent = w.enabled
      ? `الترحيب شغال — اتبعت لـ ${w.sent || 0} ولي أمر`
      : 'رسالة الترحيب متوقفة';
  } catch (e) {}
}

// ---------- التقرير ----------
async function makeReport() {
  try {
    const r = await api('/api/report', { method: 'POST' });
    $('reportBox').innerHTML = `<a class="act" style="display:inline-block;text-decoration:none" href="/download/${encodeURIComponent(r.file)}">⬇️ تحميل ${esc(r.file)}</a>`;
  } catch (e) { toast(e.message); }
}

// بند 2.19.21: تقرير PDF — نفس بيانات Excel، بأرقام صفحات وعربي RTL
async function makeReportPdf() {
  const box = $('reportBox');
  const nameEl = $('examName');
  const name = nameEl ? String(nameEl.value || '').trim() : '';
  try {
    box.innerHTML = '<span class="muted">بجهّز ملف PDF…</span>';
    const r = await api('/api/report/pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name }) });
    box.innerHTML = `<a class="act" style="display:inline-block;text-decoration:none" href="/download/${encodeURIComponent(r.file)}">⬇️ تحميل ${esc(r.file)}</a>` +
      `<div class="muted" style="margin-top:6px">${esc(String(r.pages || ''))} صفحة — ${esc(String(Math.round((r.bytes || 0) / 1024)))} كيلو</div>`;
  } catch (e) {
    box.innerHTML = '';
    toast(e.message);
  }
}

async function newExam() {
  if (!confirm('بداية امتحان جديد؟\n\n- كل صور الورق الحالية هتتنقل للأرشيف (30 يوم)\n- سجل الإرسال هيبدأ من الأول\n- درجات الامتحان القديم مش هتتبعت\n\nالطلاب والأرقام والتوزيع زي ما هم، والحد اليومي مش هيتصفّر.')) return;
  try { const r = await api('/api/cycle/new', { method: 'POST' }); toast(`تمام — ${r.moved} صورة اتأرشفت. ارفع ورق الامتحان الجديد.`, 6000); pollSend(); refresh(); } catch (e) { toast(e.message, 6000); }
}

async function clearLog() {
  if (!confirm('مسح سجل الإرسال بالكامل؟ الصور هتفضل مكانها وهتتبعت تاني لكل الناس لو بدأت الإرسال.\nلو داخل على امتحان جديد استخدم زر «امتحان جديد».')) return;
  try { await api('/api/send/clear-log', { method: 'POST' }); toast('تم المسح'); pollSend(); refresh(); } catch (e) { toast(e.message); }
}

async function clearTestLog() {
  try {
    const r = await api('/api/send/clear-test', { method: 'POST' });
    toast(r.cleared ? `اتمسح ${r.cleared} سطر تجربة` : 'مفيش سطور تجربة في السجل');
    pollSend(); refresh();
  } catch (e) { toast(e.message); }
}

// ---------- بدء ----------
paintThemeInfo();
refresh();
loadScopeMeta();
// رابط مباشر لقسم معيّن: index.html?tab=send
(function () {
  try {
    const m = String(location.search).match(/[?&]tab=([a-z]+)/);
    if (m && TABS.indexOf(m[1]) >= 0 && m[1] !== 'senders') showTab(m[1]);
  } catch (e) {}
})();
setInterval(() => {
  if ($('tab-senders').classList.contains('active') || $('tab-assign').classList.contains('active')) refresh({ quiet: true });
  if ($('tab-send').classList.contains('active')) pollSend();
}, 4000);

// ---------- ساعة البرنامج ----------
// لو ساعة الجهاز سبقت لقدام بالغلط (2028 مثلًا) العدّاد اليومي بيتجمّد، فالزر ده
// بيصفّر الساعة المحفوظة ويرجّع «النهاردة» لساعة الجهاز من جديد.
async function resetClockFloor() {
  if (!confirm('هيتم تصفير ساعة البرنامج المحفوظة، والنهاردة تبدأ من ساعة الجهاز.\n\nاعملها بس لو ساعة الويندوز كانت غلط ورجّعتها. نكمّل؟')) return;
  try {
    const r = await api('/api/clock/reset', { method: 'POST' });
    toast('ساعة البرنامج اتصفّرت — النهاردة: ' + ((r.clock && r.clock.day) || ''), 6000);
    if ($('clockInfo')) $('clockInfo').textContent = 'النهاردة: ' + ((r.clock && r.clock.day) || '—');
    refresh();
  } catch (e) { toast(e.message); }
}

async function loadClockInfo() {
  try {
    const r = await api('/api/clock');
    const c = (r && r.clock) || {};
    const ahead = Number(c.aheadMs) || 0;
    if ($('clockInfo')) {
      $('clockInfo').textContent = 'النهاردة: ' + (c.day || '—') + (ahead > 60000 ? ' — الساعة المحفوظة سابقة ساعة الجهاز بـ' + Math.round(ahead / 3600000) + ' ساعة' : '');
    }
  } catch (e) {}
}

// ---------- منع النوم ----------
async function saveKeepAwake() {
  try {
    const r = await api('/api/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keepAwake: $('keepAwake').checked })
    });
    toast(r.config && r.config.keepAwake ? 'منع النوم اتفعّل' : 'منع النوم اتوقف');
    refresh();
  } catch (e) { toast(e.message); }
}

// ---------- الصور القديمة ----------
async function restoreOldImages() {
  try {
    const r = await api('/api/images/restore-old', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    toast('رجّعت ' + r.restored + ' صورة لمجلد الصور');
    loadImages(); refresh();
  } catch (e) { toast(e.message); }
}

window.addEventListener('error', (ev) => { try { toast(humanError(ev && ev.message), 8000); } catch (e) {} });

// ---------- التصحيح ----------
// ربط حدث لو العنصر موجود — عشان لو المتصفح عنده صفحة قديمة متخزنة البرنامج مايقعش
function grOn(id, fn) { const el = $(id); if (el) el.onclick = fn; }

// تبويب التصحيح: امتحان ← نموذج الإجابة ودرجات الأسئلة ← ورق الطلبة ← حزمة التصحيح
// والرجوع ← الكشف النهائي. والرسم (العلامات على الورق) بيتعمل هنا على canvas عشان
// العربي يتشكّل صح، زي ما الملصقات بتتعمل في المتصفح.
const GR = { list: [], id: '', session: null, students: [], job: null, poll: null, busy: false, scanId: '' };

function grBar(state, msg, done, total) {
  const bar = $('gradeBar');
  if (!bar) return;
  bar.setAttribute('data-state', state || 'idle');
  if ($('gbMsg')) $('gbMsg').textContent = msg || '';
  const d = Number(done) || 0, t = Number(total) || 0;
  if ($('gbFill')) $('gbFill').style.width = (t ? Math.min(100, Math.round((d / t) * 100)) : 0) + '%';
  if ($('gbCount')) $('gbCount').textContent = t ? (d + ' من ' + t) : '';
}

function grBarFromJob(job, summary) {
  if (!job) {
    if (summary && summary.imported) {
      grBar('done', 'تم التصحيح — ' + summary.imported + ' طالب' + (summary.warnings ? ' (' + summary.warnings + ' محتاجين مراجعة)' : ''), summary.imported, summary.students);
    } else {
      grBar('idle', 'جاهز — مفيش تصحيح شغال', 0, 0);
    }
    return;
  }
  if (job.phase === 'error') { grBar('error', 'مشكلة: ' + (job.error || 'حصل خطأ'), job.done, job.total); return; }
  if (job.phase === 'done') {
    const t = job.kind === 'package' ? 'الحزمة جاهزة' : 'تم التصحيح';
    const extra = job.message && job.message.indexOf(t) === -1 ? ' — ' + job.message : '';
    grBar('done', t + extra, job.total, job.total);
    return;
  }
  if (job.kind === 'render') { grBar('correcting', job.message || ('جاري التصحيح ' + job.done + ' من ' + job.total), job.done, job.total); return; }
  if (job.kind === 'package') { grBar('reading', job.message || 'جاري تجهيز الحزمة', job.done, job.total); return; }
  grBar('reading', job.message || 'شغال…', job.done, job.total);
}

async function loadGrading() {
  try {
    const r = await api('/api/grading/list');
    GR.list = r.sessions || [];
    if (!GR.id) GR.id = r.activeId || (GR.list[0] && GR.list[0].id) || '';
    grRenderList(r.activeId);
    if (GR.id) await grOpen(GR.id);
    else {
      $('grWork').style.display = 'none';
      grBar('idle', 'اعمل امتحان جديد عشان تبدأ التصحيح', 0, 0);
    }
    grStartPoll();
  } catch (e) { toast(e.message); }
}

function grRenderList(activeId) {
  const box = $('grList');
  if (!box) return;
  if (!GR.list.length) { box.innerHTML = '<p class="muted">مفيش امتحانات تصحيح لسه.</p>'; return; }
  box.innerHTML = GR.list.map(s => {
    const on = s.id === GR.id;
    return '<div class="grcard' + (on ? ' on' : '') + '">' +
      '<div class="gr-main">' +
        '<div class="gr-title">' + esc(s.title) + (s.id === activeId ? ' <span class="chip ok">بيتبعت في الإرسال</span>' : '') + '</div>' +
        '<div class="muted">' + esc(s.id) + (s.grade ? ' · ' + esc(s.grade) : '') + (s.group ? ' / ' + esc(s.group) : '') +
          ' · ' + (s.questions || 0) + ' سؤال · النهائية ' + (s.max || 0) +
          ' · ' + (s.students || 0) + ' طالب · اتصحح ' + (s.imported || 0) + '</div>' +
      '</div>' +
      '<div class="gr-acts">' +
        '<button class="ghost" onclick="grOpen(\'' + esc(s.id) + '\')">افتح</button>' +
        (s.id === activeId ? '<button class="ghost" onclick="grDeactivate()">وقّف استخدامه</button>' : '<button class="ghost" onclick="grActivate(\'' + esc(s.id) + '\')">استخدم في الإرسال</button>') +
        '<button class="danger" onclick="grDelete(\'' + esc(s.id) + '\')">' + icon('trash') + '</button>' +
      '</div>' +
    '</div>';
  }).join('');
}

async function grCreate() {
  const title = ($('grTitle').value || '').trim();
  if (!title) return toast('اكتب اسم الامتحان الأول');
  try {
    const r = await api('/api/grading/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, grade: ($('grGrade').value || '').trim(), group: ($('grGroup').value || '').trim() })
    });
    GR.id = r.session.id;
    $('grTitle').value = ''; $('grGrade').value = ''; $('grGroup').value = '';
    await loadGrading();
    toast('اتعمل الامتحان — ارفع نموذج الإجابة وحدّد درجات الأسئلة');
  } catch (e) { toast(e.message); }
}

async function grActivate(id) {
  try { await api('/api/grading/activate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); await loadGrading(); toast('الامتحان ده هو اللي بيتبعت في الإرسال'); }
  catch (e) { toast(e.message); }
}

async function grDeactivate() {
  try { await api('/api/grading/deactivate', { method: 'POST' }); await loadGrading(); toast('مفيش امتحان متصحح بيتبعت دلوقتي'); }
  catch (e) { toast(e.message); }
}

async function grDelete(id) {
  if (!confirm('تمسح امتحان التصحيح ده وكل درجاته؟')) return;
  try {
    await api('/api/grading/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    if (GR.id === id) GR.id = '';
    await loadGrading();
  } catch (e) { toast(e.message); }
}

async function grOpen(id) {
  try {
    GR.id = id;
    const r = await api('/api/grading/session?id=' + encodeURIComponent(id));
    GR.session = r.session;
    GR.students = r.students || [];
    GR.job = r.job || null;
    $('grWork').style.display = 'block';
    grRenderSections();
    grRenderKey();
    grRenderQuestions();
    grRenderStudents();
    grRenderParts();
    grRenderSheet();
    grRenderSchema();
    grBarFromJob(GR.job, r.summary);
    const i = GR.list.findIndex(x => x.id === id);
    if (i >= 0) { GR.list[i] = Object.assign(GR.list[i], { students: r.summary.students, imported: r.summary.imported, max: r.summary.max, questions: r.summary.questions }); }
    grRenderList((GR.list.find(x => x.active) || {}).id || '');
  } catch (e) { toast(e.message); }
}

// الأقسام: نوع + عدد + درجة
const GR_SEC_DEFAULT = [
  { type: 'mcq', label: 'اختيار من متعدد', count: 0, mark: 1 },
  { type: 'tf', label: 'صح/خطأ', count: 0, mark: 1 },
  { type: 'fill', label: 'أكمل', count: 0, mark: 1 },
  { type: 'essay', label: 'مقالي', count: 0, mark: 5 }
];

function grRenderSections() {
  const box = $('grSections');
  if (!box) return;
  const saved = new Map(((GR.session && GR.session.sections) || []).map(x => [x.type, x]));
  box.innerHTML = GR_SEC_DEFAULT.map(d => {
    const cur = saved.get(d.type) || d;
    return '<div class="grsec-row">' +
      '<span class="grsec-name">' + esc(d.label) + '</span>' +
      '<label class="muted">عدد</label><input id="grc_' + d.type + '" type="number" min="0" max="200" value="' + (cur.count || 0) + '" style="width:76px">' +
      '<label class="muted">درجة السؤال</label><input id="grm_' + d.type + '" type="number" min="0" step="0.5" value="' + (cur.mark || d.mark) + '" style="width:86px">' +
    '</div>';
  }).join('');
}

async function grBuildQuestions() {
  try {
    const sections = GR_SEC_DEFAULT.map(d => ({
      type: d.type,
      count: Number(($('grc_' + d.type) || {}).value) || 0,
      mark: Number(($('grm_' + d.type) || {}).value) || 0
    })).filter(x => x.count > 0);
    if (!sections.length) return toast('حدّد عدد أسئلة في نوع واحد على الأقل');
    const r = await api('/api/grading/sections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id, sections }) });
    GR.session.sections = r.session.sections;
    GR.session.questions = r.session.questions;
    grRenderQuestions();
    if (r.dropped) toast('اتعمل الجدول — ' + r.dropped + ' نتيجة قديمة اتشالت لأن الأسئلة اتغيرت');
  } catch (e) { toast(e.message); }
}

function grRenderQuestions() {
  const body = document.querySelector('#grQTable tbody');
  if (!body) return;
  const qs = (GR.session && GR.session.questions) || [];
  if (!qs.length) {
    body.innerHTML = '<tr><td colspan="4" class="muted">لسه مفيش أسئلة — حدّد الأعداد والدرجات فوق واضغط «اعمل جدول الأسئلة»</td></tr>';
    $('grMaxInfo').textContent = '—';
    return;
  }
  const labels = { mcq: 'اختيار من متعدد', tf: 'صح/خطأ', fill: 'أكمل', essay: 'مقالي' };
  body.innerHTML = qs.map(q => '<tr>' +
    '<td><b>' + q.no + '</b></td>' +
    '<td>' + esc(labels[q.type] || q.type) + '</td>' +
    '<td><input type="number" min="0" step="0.5" value="' + q.mark + '" style="width:80px" onchange="grSetQ(' + q.no + ',{mark:this.value})"></td>' +
    '<td>' + (q.type === 'essay'
      ? '<span class="muted">—</span>'
      : '<input value="' + esc(q.correct || '') + '" placeholder="' + (q.type === 'tf' ? '✓ أو ✗' : (q.type === 'mcq' ? 'أ / ب / ج / د' : 'النص')) + '" style="width:190px" onchange="grSetQ(' + q.no + ',{correct:this.value})">') +
    '</td></tr>').join('');
  const max = qs.reduce((a, q) => a + (Number(q.mark) || 0), 0);
  $('grMaxInfo').textContent = 'عدد الأسئلة: ' + qs.length + ' — الدرجة النهائية: ' + (Math.round(max * 100) / 100);
}

async function grSetQ(no, patch) {
  try {
    const r = await api('/api/grading/question', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ id: GR.id, no }, patch)) });
    GR.session.questions = r.questions;
    grRenderQuestions();
    if (r.regraded) {
      toast('الدرجات اتحسبت من جديد — ' + r.regraded + ' طالب');
      await grOpen(GR.id); await grRenderMarks(); await grOpen(GR.id);
    }
  } catch (e) { toast(e.message); }
}

// اسم الملف: الاسم والامتداد كل واحد معزول لوحده، عشان العربي والأرقام
// و«.pdf» ميتلخبطوش في العرض من اليمين للشمال.
function fileNameHtml(name) {
  // الاسم بيتعرض كامل جوه عزل اتجاه واحد (bdi) — المتصفح بيرتّب العربي والأرقام
  // والامتداد صح لوحده. الحروف الملخبطة نفسها بتتصلح في السيرفر قبل العرض.
  return '<bdi dir="auto">' + esc(String(name || '')) + '</bdi>';
}

function grRenderKey() {
  const box = $('grKeyList');
  if (!box) return;
  const files = (GR.session && GR.session.keyFiles) || [];
  if (!files.length) { box.innerHTML = 'مفيش نموذج إجابة مرفوع'; return; }
  box.innerHTML = 'نموذج الإجابة: ' + files.map(f =>
    '<a href="/api/grading/key?id=' + encodeURIComponent(GR.id) + '&name=' + encodeURIComponent(f.name) + '" target="_blank">' + fileNameHtml(f.original || f.name) + '</a>' +
    ' <button class="ghost" onclick="grDelKey(\'' + esc(f.name) + '\')">' + icon('trash') + '</button>'
  ).join(' · ');
}

async function grDelKey(name) {
  try {
    const r = await api('/api/grading/key/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id, name }) });
    GR.session.keyFiles = r.keyFiles;
    grRenderKey();
  } catch (e) { toast(e.message); }
}

grOn('grKeyDrop', () => $('grKeyFile').click());
if ($('grKeyFile')) $('grKeyFile').onchange = async (ev) => {
  const files = Array.from(ev.target.files || []);
  try { ev.target.value = ''; } catch (e) {}
  if (!files.length) return;
  if (!GR.id) return toast('اعمل امتحان الأول');
  try {
    for (const f of files) {
      const fd = new FormData();
      fd.append('id', GR.id);
      fd.append('file', f);
      const r = await api('/api/grading/key', { method: 'POST', body: fd });
      GR.session.keyFiles = r.keyFiles;
    }
    grRenderKey();
    toast('اترفع نموذج الإجابة');
  } catch (e) { toast(e.message); }
};

// ---------- ورق الطلبة ----------
grOn('grDrop', () => $('grFiles').click());
if ($('grFiles')) $('grFiles').onchange = async (ev) => {
  const files = Array.from(ev.target.files || []);
  try { ev.target.value = ''; } catch (e) {}
  if (!files.length) return;
  if (!GR.id) return toast('اعمل امتحان الأول');
  await grScanPapers(files);
};

async function grScanPapers(files) {
  const box = $('grScanMsg');
  const scanId = 'gr' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  GR.scanId = scanId;
  box.innerHTML = '<b>بقرأ ' + files.length + ' ملف…</b>';
  grBar('reading', 'جاري قراءة الملفات', 0, files.length);
  const poll = setInterval(async () => {
    try {
      const pr = await fetch('/api/qr/scan/progress?scanId=' + encodeURIComponent(scanId));
      if (!pr.ok) return;
      const j = await pr.json();
      if (!j || !j.active) return;
      const isLoad = j.phase === 'load' && j.loadTotal;
      const d = isLoad ? (j.loaded || 0) : (j.done || 0);
      const t = isLoad ? j.loadTotal : (j.total || 0);
      const label = isLoad ? 'جاري قراءة الملفات' : (j.phase === 'save' ? 'جاري حفظ الأوراق' : 'جاري قراءة الأكواد');
      grBar('reading', label, d, t);
      box.innerHTML = '<b>' + label + ' — ' + d + ' من ' + t + '</b>';
    } catch (e) { /* ignore */ }
  }, 500);
  try {
    const post = async (replace, sid) => {
      const fd = new FormData();
      for (const f of files) fd.append('files', f);
      if (replace) fd.append('replace', '1');
      return api('/api/qr/scan', { method: 'POST', body: fd, headers: { 'X-Scan-Id': sid } });
    };
    let r = await post(false, scanId);
    if (r && r.cancelled) { box.textContent = r.error || 'القراءة اتلغت'; grBar('error', r.error || 'القراءة اتلغت', 0, 0); return; }
    const need = (r.groups || []).filter(g => g.needsConfirm);
    if (need.length) {
      const msg = need.map(g => (g.code + ' — ' + (g.name || '') + ': عنده ' + g.existing + ' ورقة محفوظة')).join('\n');
      if (confirm('فيه ' + need.length + ' طالب عندهم ورق محفوظ هيتستبدل:\n' + msg + '\n\nتستبدل؟')) {
        let confirmed = null;
        if (r.scanId) { try { confirmed = await api('/api/qr/scan/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scanId: r.scanId }) }); } catch (e) { confirmed = null; } }
        r = confirmed || await post(true, scanId + 'b');
      }
    }
    const saved = (r.groups || []).filter(g => g.saved && !g.replacement);
    const codes = saved.map(g => g.code);
    let added = { added: 0, skipped: 0, students: 0 };
    if (codes.length) {
      added = await api('/api/grading/add-students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id, codes }) });
    }
    const unknowns = (r.unknowns || []).length;
    const problems = (r.problems || []);
    let html = '<b>اتقرأ ' + (r.pages || 0) + ' صفحة — ' + saved.length + ' طالب</b>';
    if (added.added) html += ' (اتضافوا للامتحان: ' + added.added + ')';
    if (unknowns) html += '<div style="color:var(--warn);margin-top:6px">' + unknowns + ' ورقة الـQR بتاعها مش مقروء — راجع تبويب «أكواد QR» أو صوّرها تاني.</div>';
    if (problems.length) html += '<div style="color:var(--warn);margin-top:6px">' + problems.slice(0, 4).map(esc).join('<br>') + '</div>';
    box.innerHTML = html;
    // حدّث عدد الأوراق تلقائيًا بعد الرفع — التصدير يشتغل على طول من غير زرار التحديث
    try { await api('/api/grading/refresh-pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id }) }); } catch (e) {}
    await grOpen(GR.id);
  } catch (e) {
    box.innerHTML = '<span style="color:var(--bad)">' + esc(e.message) + '</span>';
    grBar('error', 'مشكلة: ' + e.message, 0, 0);
  } finally {
    clearInterval(poll);
    GR.scanId = '';
  }
}

async function grApprove() {
  if (!GR.id) return toast('اختار امتحان الأول');
  if (!confirm('راجعت الطلاب اللي عليهم تحذير واللي من غير نتيجة؟\nاللي عليه تحذير هتتبعت درجته زي ما هي، واللي من غير نتيجة هتتبعت ورقته من غير درجة.')) return;
  try {
    const r = await api('/api/grading/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id }) });
    toast('اتعتمد ' + r.approved + ' طالب');
    await grOpen(GR.id);
  } catch (e) { toast(e.message); }
}

async function grRefreshPages() {
  try {
    const r = await api('/api/grading/refresh-pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id }) });
    await grOpen(GR.id);
    toast('الأوراق اتحدّثت — ' + r.withPages + ' طالب عندهم ورق');
  } catch (e) { toast(e.message); }
}

function grRenderStudents() {
  const body = document.querySelector('#grStudents tbody');
  if (!body) return;
  const list = GR.students || [];
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted">مفيش ورق لسه — ارفع ورق الطلبة فوق</td></tr>';
    $('grStudentsInfo').textContent = '—';
    return;
  }
  const color = s => (s === 'مصحح' ? 'var(--ok)' : (/مراجعة|مشكلة/.test(s) ? 'var(--warn)' : 'var(--dim)'));
  body.innerHTML = list.map(s => '<tr>' +
    '<td>' + esc(s.code) + '</td>' +
    '<td>' + esc(s.name || '—') + '</td>' +
    '<td>' + (s.pages || 0) + '</td>' +
    '<td><span style="color:' + color(s.state) + '">' + esc(s.state) + '</span>' + (s.error ? '<div class="muted" style="font-size:11px">' + esc(String(s.error).slice(0, 80)) + '</div>' : '') + '</td>' +
    '<td>' + (s.total === '' ? '—' : (s.total + ' / ' + s.max)) + '</td>' +
    '<td>' + (s.graded ? (s.graded + ' من ' + s.pages) : '—') + '</td>' +
  '</tr>').join('');
  const withPages = list.filter(s => s.pages).length;
  $('grStudentsInfo').textContent = list.length + ' طالب في الامتحان — ' + withPages + ' عندهم ورق';
}
// ---------- حزمة التصحيح ----------
async function grBuildPackage() {
  if (!GR.id) return toast('اعمل امتحان الأول');
  try {
    await api('/api/grading/package', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id }) });
    $('grPkgInfo').textContent = 'بجهّز الحزمة…';
    grBar('reading', 'جاري تجهيز حزمة التصحيح', 0, 0);
    await grWaitJob('package');
    await grOpen(GR.id);
  } catch (e) {
    $('grPkgInfo').textContent = '';
    grBar('error', 'مشكلة: ' + e.message, 0, 0);
    toast(e.message);
  }
}

function grWaitJob(kind) {
  return new Promise(resolve => {
    const t = setInterval(async () => {
      try {
        const r = await api('/api/grading/status?id=' + encodeURIComponent(GR.id));
        GR.job = r.job || null;
        grBarFromJob(GR.job, r.summary);
        if (!GR.job || GR.job.phase !== 'work') { clearInterval(t); resolve(GR.job); }
      } catch (e) { clearInterval(t); resolve(null); }
    }, 700);
  });
}

function grRenderParts() {
  const box = $('grParts');
  if (!box) return;
  const s = GR.session || {};
  const parts = (s.package && s.package.parts) || [];
  if (!parts.length) {
    $('grPkgInfo').textContent = 'لسه مفيش حزمة';
    box.innerHTML = '';
    return;
  }
  const when = s.package.at ? new Date(s.package.at).toLocaleString('ar-EG') : '';
  $('grPkgInfo').textContent = parts.length + ' ملف — ' + Math.round(parts.reduce((a, p) => a + (p.size || 0), 0) / 1048576 * 10) / 10 + ' ميجا · ' + when;
  box.innerHTML = parts.map(p => '<div class="grpart">' +
    '<a href="/api/grading/download?id=' + encodeURIComponent(GR.id) + '&name=' + encodeURIComponent(p.name) + '">' + icon('download') + ' ' + esc(p.name) + '</a>' +
    '<span class="muted">' + (p.students || 0) + ' طالب · ' + (p.pages || 0) + ' صفحة · ' + Math.round((p.size || 0) / 1048576 * 10) / 10 + ' ميجا</span>' +
  '</div>').join('');
}

function grRenderSchema() {
  const el = $('grSchema');
  if (!el) return;
  el.textContent = [
    '{',
    '  "schema": "bostagy-grading-v1",',
    '  "session": "' + (GR.id || 'GR-0001') + '",',
    '  "key": { "1": "ب", "2": "أ" },',
    '  "students": [',
    '    {',
    '      "code": "S0001",',
    '      "answers": { "1": "ب", "2": "ج" },',
    '      "essays": { "8": "half", "9": "full" },',
    '      "marks": [',
    '        { "q": 1, "page": 1, "box": { "x": 0.12, "y": 0.34, "w": 0.05, "h": 0.03 },',
    '          "verdict": "wrong", "score": 0, "reason": "الصحيح: ب" }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '',
    '• answers: إجابة الطالب في الموضوعي زي ما هي مكتوبة.',
    '• essays: صفر = "zero" · نص = "half" · كامل = "full" (مفيش أي كسر تاني).',
    '• marks: مكان كل علامة على الصفحة. box إحداثيات نسبية من عرض وطول الصورة (0 إلى 1).',
    '• verdict: correct | wrong للموضوعي، و full | half | zero للمقالي.',
    '• score: اختياري — لو مش موجود، بتتكتب درجة السؤال المحسوبة.',
    '• reason: سبب قصير بالعربي بيتكتب جنب العلامة على الورقة (للغلط).',
    '• key: اختياري — الإجابات الصحيحة، لو رجعت بنستخدمها في الحساب.'
  ].join('\n');
}

function grDownloadTemplate() {
  if (!GR.id) return;
  window.open('/api/grading/template?id=' + encodeURIComponent(GR.id), '_blank');
}

// ---------- استيراد الرجوع + رسم العلامات ----------
grOn('grImportDrop', () => $('grImportFile').click());
if ($('grImportFile')) $('grImportFile').onchange = async (ev) => {
  const files = Array.from(ev.target.files || []);
  try { ev.target.value = ''; } catch (e) {}
  if (!files.length) return;
  await grImport(files);
};

async function grImport(files) {
  const box = $('grImportMsg');
  box.innerHTML = '<b>بستورد ملف الرجوع…</b>';
  try {
    const fd = new FormData();
    fd.append('id', GR.id);
    for (const f of files) fd.append('files', f);
    const r = await api('/api/grading/import', { method: 'POST', body: fd });
    let html = '<b>اتصحح ' + r.applied + ' طالب</b> — إجمالي اللي اتصحح: ' + r.imported + ' من ' + r.students;
    if (r.keyApplied) html += ' · اتقرأ ' + r.keyApplied + ' إجابة صحيحة من الملف';
    if (r.missing) html += '<div style="color:var(--warn);margin-top:4px">' + r.missing + ' طالب لسه مالهمش نتيجة في الملف.</div>';
    if (r.unknownCodes) html += '<div style="color:var(--warn)">' + r.unknownCodes + ' كود في الملف مش في الامتحان — اتجاهل.</div>';
    if (r.warnings) html += '<div style="color:var(--warn)">' + r.warnings + ' طالب محتاج مراجعة (شوف السبب جانب الاسم).</div>';
    if (r.problems && r.problems.length) html += '<div style="color:var(--bad);margin-top:4px">' + r.problems.map(esc).join('<br>') + '</div>';
    box.innerHTML = html;
    // حدّث عدد الأوراق تلقائيًا بعد الرفع — التصدير يشتغل على طول من غير زرار التحديث
    try { await api('/api/grading/refresh-pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id }) }); } catch (e) {}
    await grOpen(GR.id);
    await grRenderMarks();
    await grOpen(GR.id);
  } catch (e) {
    box.innerHTML = '<span style="color:var(--bad)">' + esc(e.message) + '</span>';
    grBar('error', 'مشكلة: ' + e.message, 0, 0);
  }
}

function grScoreText(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return String(v);
}

function grRound(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------- مكان العلامة: هامش الورقة، مش فوق الكلام ----------
// بنلاقي أول عمود فيه محتوى على الصفحة (أول حبر من الشمال)، ونتجاهل خط الإطار
// لأنه خط طويل على طول الصفحة. العلامة بتتحط في الهامش برّه المحتوى.
function grInkEdge(ctx, W, H, fromRight) {
  try {
    const bandW = Math.round(W * 0.22);
    const x0 = fromRight ? Math.max(0, W - bandW) : 0;
    const img = ctx.getImageData(x0, 0, bandW, H).data;
    const y0 = Math.round(H * 0.08), y1 = Math.round(H * 0.92), step = 3;
    const samples = Math.floor((y1 - y0) / step) || 1;
    const cols = fromRight ? [...Array(bandW).keys()].reverse() : [...Array(bandW).keys()];
    for (const c of cols) {
      let dark = 0;
      for (let y = y0; y < y1; y += step) {
        const i = (y * bandW + c) * 4;
        if (img[i] + img[i + 1] + img[i + 2] < 520) dark++;
      }
      // خط الإطار = حبر على طول الصفحة تقريبًا → نتجاهله
      if (dark >= 2 && dark < samples * 0.45) return x0 + c;
    }
  } catch (e) { /* لو مقدرناش نقرا البكسلات، بنرجع لتقدير */ }
  return Math.round(W * (fromRight ? 0.92 : 0.08));
}

// تخطيط العلامة: سطر العلامة والدرجة، وتحته سطر سبب قصير (لو فيه مساحة)
function grStampLayout(ctx, m, scale, k, withReason, maxW) {
  const correct = m.verdict === 'correct' || m.verdict === 'full';
  const half = m.verdict === 'half';
  const glyph = correct ? '✓' : (half ? '½' : '✗');
  const fs1 = Math.max(9, Math.round(26 * scale * k));
  const fs2 = Math.max(8, Math.round(16 * scale * k));
  const pad = Math.max(3, Math.round(7 * scale * k));
  ctx.font = '700 ' + fs1 + 'px Cairo, sans-serif';
  const gw = ctx.measureText(glyph).width;
  const scoreTxt = grScoreText(m.score);
  const sw = ctx.measureText(scoreTxt).width;
  const topW = gw + Math.round(6 * scale * k) + sw;
  let lines = [];
  let reasonBelow = '';
  const reason = String(m.reason || '').trim();
  if (withReason && reason) {
    ctx.font = '400 ' + fs2 + 'px Cairo, sans-serif';
    const limit = Math.max(40, (maxW || topW + pad * 2) - pad * 2);
    // النص جوه العلامة يظهر كامل أو مايتكتبش خالص — مفيش «…» جوّه الشارة.
    // اللي مش بيدخل بيتكتب تحت العلامة في مساحة أوسع (أو يتشال لو مش دخل برضه).
    if (ctx.measureText(reason).width <= limit) lines = [reason];
    else reasonBelow = reason;
  }
  const reasonW = lines.length ? (ctx.font = '400 ' + fs2 + 'px Cairo, sans-serif', ctx.measureText(lines[0]).width) : 0;
  const lineH = Math.round(fs2 * 1.45);
  const boxW = Math.max(topW, reasonW) + pad * 2;
  const boxH = fs1 + pad * 1.2 + (lines.length ? lineH + pad * 0.5 : 0);
  return { fs1, fs2, pad, gw, sw, scoreTxt, glyph, lines, reasonBelow, lineH, boxW, boxH, color: correct ? '#0f9d6b' : (half ? '#a86400' : '#c53030') };
}

function grStampDraw(ctx, px, py, L, scale) {
  grRound(ctx, px, py, L.boxW, L.boxH, Math.round(5 * scale));
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = Math.max(1.2, 1.8 * scale);
  ctx.strokeStyle = L.color;
  ctx.stroke();
  ctx.fillStyle = L.color;
  ctx.font = '700 ' + L.fs1 + 'px Cairo, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const top = py + Math.round(L.pad * 0.6);
  ctx.fillText(L.glyph, px + L.pad, top);
  ctx.fillText(L.scoreTxt, px + L.pad + L.gw + Math.max(0, L.boxW - 2 * L.pad - L.gw - L.sw), top);
  if (L.lines.length) {
    ctx.fillStyle = '#333';
    ctx.font = '400 ' + L.fs2 + 'px Cairo, sans-serif';
    ctx.fillText(L.lines[0], px + L.pad, top + L.fs1 + Math.round(3 * scale));
  }
}

// سطر السبب تحت العلامة (لما الهامش يبقى أضيق من إنه يستوعبه جوه الصندوق)
function grReasonBelow(ctx, xAnchor, y, text, fs, W, scale, H, bands, used) {
  const t = String(text || '').trim();
  if (!t) return;
  ctx.save();
  const maxW = Math.max(160, W - 36);          // عرض الورقة كله ما عدا الهوامش
  ctx.font = '400 ' + fs + 'px Cairo, sans-serif';
  let out = t;
  if (ctx.measureText(out).width > maxW) {
    const small = Math.max(10, Math.round(fs * 0.82));
    ctx.font = '400 ' + small + 'px Cairo, sans-serif';
    if (ctx.measureText(out).width <= maxW) { fs = small; }
    else out = '';                     // مش دخل حتى بالخط الأصغر → بيتشال بدل «…»
  }
  if (!out) { ctx.restore(); return; }
  // السطر بيبدأ من عند العلامة، ولو مش هيدخل بيرجع لناحية الشمال لحد ما يدخل كامل
  const w = ctx.measureText(out).width;
  let x = Math.max(16, Math.min(xAnchor, W - 12 - w));
  // اتجاه السطر ltr مع محاذاة شمال: النص العربي بيفضل متشكّل صح (الفقرة كلها عربي)،
  // والحرف الأول بيلزق في x ويمتد لجوه الورقة — مش لبرّاها.
  ctx.direction = 'ltr';
  // أقرب مساحة فاضية تحت العلامة أو فوقها، عشان السبب مايركبش فوق السؤال ومايخرجش من الورقة
  const h = fs * 1.4, limit = H * 0.09;
  const busy = v => used.some(u => v < u.y + u.h && v + h > u.y && x < u.x + u.w && x + w > u.x);
  let best = null;
  for (const b of bands) {
    const lo = b.top + 2, hi = b.top + b.height - h - 2;
    if (hi < lo) continue;
    for (const want of [y, y + h, y - h]) {
      const v = Math.max(lo, Math.min(hi, want));
      if (Math.abs(v - y) <= limit && !busy(v) && (best === null || Math.abs(v - y) < Math.abs(best - y))) best = v;
    }
  }
  // مفيش سطر فاضي بعرض الورقة: بندوّر على مستطيل فاضي على قد السبب بس. ولو مفيش،
  // السبب مايترسمش — أحسن ما يغطّي إجابة الطالب (العلامة والدرجة موجودين).
  if (best === null) {
    const clear = (cx, cy) => {
      const d = ctx.getImageData(Math.floor(cx - 2), Math.floor(cy - 1), Math.ceil(w + 6), Math.ceil(h + 2)).data;
      let ink = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 560) ink++;
      return ink <= d.length / 4 * 0.002;
    };
    const lo = Math.max(4, y - limit), hi = Math.min(H - h - 4, y + limit), spots = [];
    for (let v = lo; v <= hi; v += h / 3) for (const cx of [x, 16, (W - w) / 2, W - 12 - w]) if (cx >= 4) spots.push([cx, v]);
    spots.sort((a, b) => Math.hypot(a[0] - x, (a[1] - y) * 3) - Math.hypot(b[0] - x, (b[1] - y) * 3));
    const hit = spots.find(([cx, v]) => clear(cx, v));
    if (!hit) { ctx.restore(); return; }
    x = hit[0]; best = hit[1];
  }
  y = Math.max(4, Math.min(H - h - 4, best));
  used.push({ x, y, w, h });
  ctx.fillStyle = 'rgba(255,255,255,.94)';
  ctx.fillRect(x - 2, y - 1, w + 6, fs * 1.4);
  ctx.fillStyle = '#333';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(out, x, y);
  ctx.restore();
}

// مكان العلامة: هامش شمال المحتوى على نفس ارتفاع خانة السؤال.
// لو الهامش ضيّق: تصغير ٧٠٪ ← من غير سبب ← الهامش اليمين ← جوّه الصفحة (آخر حل).
function grPlaceStamp(ctx, W, H, box, m, scale, edges) {
  const bx = box.x * W, by = box.y * H, bw = box.w * W, bh = box.h * H;
  const midY = by + bh / 2;
  const tries = [
    { k: 1, reason: true, side: 'left' },
    { k: 0.7, reason: true, side: 'left' },
    { k: 0.7, reason: false, side: 'left' },
    { k: 1, reason: true, side: 'right' },
    { k: 0.7, reason: false, side: 'right' },
    { k: 1, reason: true, side: 'inside' }
  ];
  for (const t of tries) {
    if (t.side === 'left') {
      const avail = edges.left - 8;
      if (avail < 34) continue;
      // هامش الورقة أضيق من سطر سبب مقروء؟ العلامة لوحدها والسبب سطر تحتها في المسافة
      const reasonInBox = !!t.reason && avail >= 150;
      let L = grStampLayout(ctx, m, scale, t.k, reasonInBox, avail);
      if (t.reason && !reasonInBox) L.reasonBelow = String(m.reason || '').trim();
      if (L.boxW > avail && t.reason && !L.reasonBelow) {
        // السبب مش داخل في هامش الورقة: العلامة لوحدها في الهامش والسبب سطر تحتها
        L = grStampLayout(ctx, m, scale, t.k, false, avail);
        L.reasonBelow = String(m.reason || '').trim();
      }
      if (L.boxW > avail) continue;
      const py = Math.max(6, Math.min(H - L.boxH - 6, midY - L.boxH / 2));
      return { px: edges.left - 4 - L.boxW, py, L, reasonBelow: !!L.reasonBelow, contentLeft: edges.left };
    }
    if (t.side === 'right') {
      const avail = W - edges.right - 8;
      if (avail < 34) continue;
      const L = grStampLayout(ctx, m, scale, t.k, t.reason, avail);
      if (L.boxW > avail) continue;
      const py = Math.max(6, Math.min(H - L.boxH - 6, midY - L.boxH / 2));
      // السبب اللي مش دخل في الشارة بيتكتب سطر تحتها (ومش بيتقص)
      return { px: edges.right + 4, py, L, reasonBelow: !!L.reasonBelow, contentLeft: edges.right + 4 };
    }
    const L = grStampLayout(ctx, m, scale, t.k, t.reason, 0);
    let px = bx - L.boxW - 4 * scale;
    if (px < 8) px = bx + bw + 4 * scale;
    px = Math.max(8, Math.min(W - L.boxW - 8, px));
    const py = Math.max(6, Math.min(H - L.boxH - 6, midY - L.boxH / 2));
    return { px, py, L, reasonBelow: !!L.reasonBelow, contentLeft: px };
  }
  return null;
}

// المساحات الفاضية في الورقة (صفوف مفيش فيها حبر) — بنستخدمها في مكان شريط الدرجة
function grEmptyBands(ctx, W, H) {
  const bands = [];
  try {
    const stepY = 2, stepX = 4;
    const data = ctx.getImageData(0, 0, W, H).data;
    const perRow = Math.ceil(W / stepX);
    let run = null;
    for (let y = 0; y < H; y += stepY) {
      let dark = 0;
      for (let x = 0; x < W; x += stepX) {
        const i = (y * W + x) * 4;
        if (data[i] + data[i + 1] + data[i + 2] < 560) dark++;
      }
      const empty = dark <= perRow * 0.01;
      if (empty) { if (!run) run = { from: y, to: y }; else run.to = y; }
      else if (run) { bands.push(run); run = null; }
    }
    if (run) bands.push(run);
  } catch (e) { return []; }
  return bands.map(b => ({ top: b.from, height: b.to - b.from + 2 }));
}

// شريط الدرجة فوق أول صفحة — بيتحط في مساحة فاضية في الورقة (فوق أو بين الأجزاء)
// عشان مايركبش فوق الفوتر المطبوع ولا فوق الإجابات، وبيتقري كجزء من الورقة مش ملزوق عليها.
function grSummaryStrip(ctx, W, H, total, max, scale, name, code) {
  const fs = Math.max(16, Math.round(34 * scale));
  let fsName = Math.max(12, Math.round(19 * scale));
  ctx.save();
  ctx.font = '700 ' + fs + 'px Cairo, sans-serif';
  const txt = 'الدرجة: ' + grScoreText(total) + ' من ' + grScoreText(max);
  const txtW = ctx.measureText(txt).width;          // بخط الدرجة نفسه، قبل ما الخط يتغير للاسم
  const padX = 22 * scale, padY = Math.round(fs * 0.4);
  const gap = Math.round(7 * scale);
  const who = String(name || '').trim();
  const whoTxt = who ? ('الطالب: ' + who + (code ? ' — ' + code : '')) : '';
  // اسم الطالب بيتصغّر لحد ما يدخل في عرض الورقة، مش بيتقص
  const maxBox = W - 2 * (24 * scale) - padX * 2;
  if (whoTxt) {
    ctx.font = '700 ' + fsName + 'px Cairo, sans-serif';
    while (fsName > 10 && ctx.measureText(whoTxt).width > maxBox) {
      fsName -= 1;
      ctx.font = '700 ' + fsName + 'px Cairo, sans-serif';
    }
  }
  const w = Math.min(maxBox, Math.max(whoTxt ? ctx.measureText(whoTxt).width : 0, txtW)) + padX * 2;
  const h = fs + padY * 2 + (whoTxt ? fsName + gap : 0);
  const margin = 24 * scale;
  const bands = grEmptyBands(ctx, W, H)
    .filter(b => b.height >= h + 10 * scale)
    .sort((a, b) => b.height - a.height);                           // أوسع مساحة فاضية الأول
  let y;
  // بنحط الشريط في آخر أوسع مساحة فاضية: يبقى تحت آخر محتوى وفوق الفوتر المطبوع
  if (bands.length) y = bands[0].top + bands[0].height - h - 8 * scale;
  else y = H - h - margin;
  y = Math.max(10 * scale, Math.min(H - h - 10 * scale, y));
  const x = W - w - margin;                                         // ناحية بداية السطر العربي
  ctx.shadowColor = 'rgba(0,0,0,.28)';
  ctx.shadowBlur = 9 * scale;
  grRound(ctx, x, y, w, h, Math.min(h / 2, 14 * scale));
  ctx.fillStyle = 'rgba(16,52,91,.95)';
  ctx.fill();
  ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(255,255,255,.9)';
  ctx.lineWidth = Math.max(1, 2 * scale);
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  let ty = y + padY;
  if (whoTxt) {
    ctx.font = '700 ' + fsName + 'px Cairo, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.fillText(whoTxt, x + w - padX, ty);
    ty += fsName + gap;
    ctx.fillStyle = '#fff';
    ctx.font = '700 ' + fs + 'px Cairo, sans-serif';
  }
  ctx.fillText(txt, x + w - padX, ty);
  ctx.restore();
}

async function grDrawTask(t) {
  // كاسر كاش: لو الورقة اتصورت تاني، لازم الصورة الجديدة هي اللي تترسم عليها
  const url = '/api/grading/page?id=' + encodeURIComponent(GR.id) + '&code=' + encodeURIComponent(t.code) + '&page=' + t.page + '&v=' + Date.now();
  const res = await fetch(url);
  if (!res.ok) throw new Error('الصفحة مش موجودة على القرص');
  const bmp = await createImageBitmap(await res.blob());
  const W = bmp.width, H = bmp.height;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const scale = Math.max(0.5, Math.min(2.2, W / 1100));
  try { await document.fonts.load('700 30px Cairo'); await document.fonts.load('400 19px Cairo'); } catch (e) {}

  if (t.summary) grSummaryStrip(ctx, W, H, t.total, t.max, scale, t.name, t.code);

  // حدود المحتوى على الصفحة (بيتحسب مرة واحدة لكل صفحة)
  const edges = { left: grInkEdge(ctx, W, H, false), right: grInkEdge(ctx, W, H, true) };
  const bands = grEmptyBands(ctx, W, H);
  const used = [];      // أماكن العلامات والأسباب اللي اترسمت
  const reasons = [];
  for (const m of (t.marks || [])) {
    if (!m.box) continue;
    const placed = grPlaceStamp(ctx, W, H, m.box, m, scale, edges);
    if (!placed) continue;
    grStampDraw(ctx, placed.px, placed.py, placed.L, scale);
    used.push({ x: placed.px, y: placed.py, w: placed.L.boxW, h: placed.L.boxH });
    if (placed.reasonBelow) {
      // السبب بيتكتب جوّه الورقة (بعد حدود المحتوى) في المسافة الفاضية تحت العلامة،
      // عشان مايتلخبطش مع خطوط الإطار وميبقاش مقصوص.
      const y = placed.py + placed.L.boxH + 2 * scale;
      const x = placed.contentLeft + 3;
      reasons.push([x, y, placed.L.reasonBelow, Math.round(placed.L.fs2 * 1.3)]);
    }
  }
  for (const r of reasons) grReasonBelow(ctx, r[0], r[1], r[2], r[3], W, scale, H, bands, used);
  return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/jpeg', 0.9));
}

async function grUploadGraded(t, blob) {
  const fd = new FormData();
  fd.append('id', GR.id);
  fd.append('code', t.code);
  fd.append('page', String(t.page));
  fd.append('rev', String(t.rev || ''));
  fd.append('image', blob, 'graded.jpg');
  return api('/api/grading/graded', { method: 'POST', body: fd });
}

// رسم كل الأوراق اللي ليها علامات + عدّاد حقيقي في شريط الحالة
async function grRenderMarks() {
  let tasks = [];
  try {
    const r = await api('/api/grading/overlay?id=' + encodeURIComponent(GR.id));
    tasks = r.tasks || [];
  } catch (e) { grBar('error', 'مشكلة: ' + e.message, 0, 0); return; }
  if (!tasks.length) { grBar('done', 'تم التصحيح — مفيش علامات محتاجة رسم', 0, 0); return; }
  const total = new Set(tasks.map(t => t.code)).size;
  let done = 0;
  const seen = new Set();
  grBar('correcting', 'جاري التصحيح 0 من ' + total, 0, total);
  await api('/api/grading/render-progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id, start: true, done: 0, total }) });
  for (const t of tasks) {
    try {
      const blob = await grDrawTask(t);
      if (blob) await grUploadGraded(t, blob);
    } catch (e) {
      console.warn('رسم صفحة فشل', t.code, t.page, e && e.message);
    }
    if (!seen.has(t.code)) {
      seen.add(t.code); done++;
      grBar('correcting', 'جاري التصحيح ' + done + ' من ' + total, done, total);
      try { await api('/api/grading/render-progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id, done, total }) }); } catch (e) {}
    }
  }
  grBar('done', 'تم التصحيح — ' + done + ' طالب', done, total);
}

// ---------- الكشف النهائي ----------
function grRenderSheet() {
  const body = document.querySelector('#grSheet tbody');
  if (!body) return;
  const list = (GR.students || []).filter(s => s.total !== '' && s.total !== undefined);
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="5" class="muted">لسه مفيش درجات — استورد ملف الرجوع</td></tr>';
    $('grSheetInfo').textContent = '—';
    return;
  }
  const color = s => (s === 'مصحح' ? 'var(--ok)' : (/مراجعة/.test(s) ? 'var(--warn)' : 'var(--dim)'));
  body.innerHTML = list.map(s => '<tr>' +
    '<td>' + esc(s.code) + '</td><td>' + esc(s.name) + '</td>' +
    '<td><b>' + s.total + '</b> / ' + s.max + '</td>' +
    '<td>' + s.percent + '%</td>' +
    '<td><span style="color:' + color(s.state) + '">' + esc(s.state) + '</span></td>' +
  '</tr>').join('');
  const avg = list.reduce((a, s) => a + (Number(s.total) || 0), 0) / list.length;
  $('grSheetInfo').textContent = list.length + ' طالب — متوسط الدرجات ' + (Math.round(avg * 100) / 100) + ' من ' + (list[0].max || 0);
}

async function grExport(kind) {
  if (!GR.id) return;
  try {
    const r = await api('/api/grading/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: GR.id, kind }) });
    window.open(r.url, '_blank');
  } catch (e) { toast(e.message); }
}

// ---------- متابعة الحالة (شريط الحالة بيفضل صح من أي تبويب) ----------
function grStartPoll() {
  if (GR.poll) return;
  GR.poll = setInterval(async () => {
    if (!GR.id) return;
    if (GR.scanId) return;                  // القراءة ليها عدّادها
    if (document.hidden) return;
    try {
      const r = await api('/api/grading/status?id=' + encodeURIComponent(GR.id));
      const before = GR.job && (GR.job.phase + '|' + GR.job.done);
      GR.job = r.job || null;
      const after = GR.job && (GR.job.phase + '|' + GR.job.done);
      if (before !== after) grBarFromJob(GR.job, r.summary);
    } catch (e) { /* الشبكة قطعت — بنحاول تاني */ }
  }, 1500);
}

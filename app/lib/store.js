const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// مجلد البيانات: افتراضيًا data جنب البرنامج. الاختبارات بتحدد مجلد مؤقت
// بـ ZAKA_DATA عشان ماتلمسش بيانات المستخدم.
const DATA = process.env.ZAKA_DATA ? path.resolve(process.env.ZAKA_DATA) : path.join(ROOT, '..', 'data');
// بند 2.19.19: كل مجلدات البيانات اللي البرنامج بيكتب فيها، وكلها بتتعمل لوحدها.
// قبل كده tmp و replace و unknown كانوا برّه القايمة، فرفع الامتحان (multer) كان
// بيعتمد على إن مجلد data\tmp موجود من تحديث قديم — ولو مش موجود الرفع بيرجع 500.
const DIRS = ['', 'images', 'uploads', 'sessions', 'exports', 'prepared', 'tmp', 'replace', 'unknown', 'backups', 'backups-data'];

function ensureDirs() {
  for (const d of DIRS) {
    const full = path.join(DATA, d);
    fs.mkdirSync(full, { recursive: true });   // موجود أصلًا؟ مفيش أي ضرر
  }
}

const cache = {};

// بند 2.18 (تقرير المعاينة): تلف ملفات البيانات كان بيمسح الطلاب ويكتب فوق التالف
// بصمت، وملف الأمان التالف كان بيلغي كلمة المرور ويفتح البرنامج. دلوقتي:
// 1) الملف التالف بيتحفظ نسخة منه باسم <الاسم>.corrupt-<وقت>.json قبل أي كتابة.
// 2) تحذير عربي واضح بيظهر في الشاشة (store.dataWarnings()).
// 3) ملف كلمة المرور التالف بيفضل قافل البرنامج (مش بيفتح بال بدون كلمة مرور).
const dataWarnings = [];

function fileStamp() {
  const d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '_' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
}

function keepCorruptCopy(name, raw) {
  let saved = '';
  try {
    saved = path.join(DATA, name + '.corrupt-' + fileStamp() + '.json');
    fs.writeFileSync(saved, raw);
  } catch (e) { saved = ''; }
  const msg = name === 'security'
    ? 'ملف كلمة المرور تلف — البرنامج قافل الحماية لحد ما ترجّع نسخة سليمة' + (saved ? ' (نسخة التالف محفوظة في ' + path.basename(saved) + '، ونسخ البيانات في data/backups-data)' : '')
    : 'ملف ' + name + ' تلف — اتحفظت نسخة من التالف' + (saved ? ' في ' + path.basename(saved) : '') + ' والبرنامج فتح ببيانات فاضية. اقفل البرنامج وانسخ الملف من أحدث نسخة سليمة في data/backups-data لو محتاج البيانات القديمة.';
  if (!dataWarnings.some(w => w.file === name)) dataWarnings.push({ file: name, at: Date.now(), saved: saved ? path.basename(saved) : '', message: msg });
  return saved;
}

function get(name, def) {
  if (name in cache) return cache[name];
  let raw = '';
  try {
    raw = fs.readFileSync(path.join(DATA, name + '.json'), 'utf8');
    cache[name] = JSON.parse(raw);
  } catch (e) {
    const missing = !raw && e && e.code === 'ENOENT';
    if (!missing) keepCorruptCopy(name, raw);
    if (name === 'security' && !missing) { cache[name] = { corrupt: true }; return cache[name]; }
    cache[name] = def;
  }
  return cache[name];
}

function warningsList() { return dataWarnings.slice(); }

function set(name, val) {
  cache[name] = val;
  const target = path.join(DATA, name + '.json');
  // كتابة في ملف مؤقت ثم تبديل: عشان انقطاع الكهربا مايخرّبش الملف
  try {
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(val, null, 1));
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.writeFileSync(target, JSON.stringify(val, null, 1));
  }
}

const DEFAULTS = {
  config: {
    delays: { min: 40, max: 90 },
    // استراحة طويلة لكل رقم: بعد كل restEvery ولي أمر تقريبًا، الرقم يقف restMinutes دقيقة (0 = من غير)
    restEvery: 10,
    // قواعد تقليل خطر الحظر (lib/safety.js)
    hoursOn: true, hourFrom: 9, hourTo: 21,   // مفيش إرسال برّه الساعات دي
    warmup: true,                             // الرقم الجديد يبدأ بعدد قليل ويزيد كل يوم
    sendMissingText: false,                   // رسالة «الشيت مش جاهز» للي مفيش له صورة
    restMinutes: 10,
    sameNumberGap: 3,        // الفاصل بين صور نفس الرقم (ثانية) — بند 2.17.8
    dailyCap: 50,
    parentDayMax: 15,        // أقصى رسايل لولي الأمر الواحد في اليوم — الباقي بكرة
    ignoreDailyCap: false,   // تجاوز الحد اليومي — قرار يدوي لمرة واحدة بس
    countryCode: '20',
    senders: [],
    testMode: false,
    stampCode: true,
    keepAwake: true,
    testLimit: 1,
    concurrency: 3,
    // بند 2.12-2: تأخير البدء العشوائي بالدقايق (0 = كل الأرقام تبدأ مع بعض)
    startSpreadMin: 2,
    scope: { keys: [] },
    combineAll: false,
    // مقاسات طباعة الملصقات (مم) — بتتحفظ من تاب الإعدادات وبتستخدم في الطباعة
    labelPrint: { labelW: 65, labelH: 46, qrMm: 30, pageMargin: 8, gap: 2 },
    assignMode: 'phone',
    welcome: {
      enabled: true,
      v2: true,
      // النص المتفق عليه: يعرّف ولي الأمر إن الرقم ده بتاع شيتات وامتحانات ابنه
      text: 'أهلاً بحضرتك 👋\nده الرقم اللي هنبعت عليه شيتات وامتحانات الطالب {الطالب}.\nياريت تسجّل الرقم عندك أو ترد برسالة عشان نتأكد إنه وصلك.\n— {الرقم}',
      // بند 2.12-1: أكتر من صياغة للترحيب، والبرنامج بيختار واحدة عشوائيًا لكل ولي أمر
      variants: [
        'أهلاً بحضرتك 👋\nده الرقم اللي هنبعت عليه شيتات وامتحانات الطالب {الطالب}.\nياريت تسجّل الرقم عندك أو ترد برسالة عشان نتأكد إنه وصلك.\n— {الرقم}',
        'السلام عليكم ورحمة الله 🌿\nمع حضرتك {الرقم}، والرقم ده مخصص لشيتات {الطالب} وامتحاناته.\nمن فضلك سجّل الرقم عندك، وأي رد منك بيطمّنّا إن الرسايل واصلة.\n— {الرقم}',
        'أهلاً بحضرتك 🌸\nمن الرقم ده هتستلم شيتات {الطالب} وامتحاناته أول بأول.\nسجّل الرقم عندك، ولو وصلتك رسالة اردّ عليها بكلمة بسيطة.\n— {الرقم}',
        'تحياتي لحضرتك 👋\nالرقم اللي بيكلمك ده خاص بشيتات {الطالب} وامتحاناته.\nياريت تحفظه في الموبايل، وأي رد منك بيكفّي عشان نعرف إنك شايف الرسايل.\n— {الرقم}',
        'أهلاً وسهلاً بحضرتك 🌼\nهنا بنبعت شيتات {الطالب} وامتحاناته على الرقم ده.\nلو سمحت سجّله عندك، وابعت أي رد صغير عشان نتأكد إن التواصل شغال.\n— {الرقم}'
      ],
      repeat: { enabled: true, days: 4 }
    },
    // بند 2.12-1: أكتر من صياغة لنص الصورة (الكابشن)، والبرنامج بيختار واحدة عشوائيًا
    captions: [
      'شيت {الطالب} - {الصف} / {المجموعة}\nكود: {الكود}',
      '{الطالب} — شيت جديد\nكود: {الكود}',
      'شيت {الطالب} جاهز ✅\nكود: {الكود}',
      'شيت {الطالب} ({الصف} - {المجموعة})\nكود: {الكود}'
    ],
    missingImageText: 'أهلاً بحضرتك، شيت {الطالب} لسه مش جاهز عندي — هبعتهولك أول ما يجهز.'
  }
};

// «قلب» نص الترحيب: نفس الكلام مهما اختلف التشكيل أو الرموز أو المسافات
function welcomeCore(t) {
  let x = String(t == null ? '' : t);
  x = x.replace(/[\u064B-\u0652\u0670\u0640]/g, '');
  x = x.replace(/[\u0623\u0625\u0622]/g, '\u0627');
  x = x.replace(/\u0649/g, '\u064A');
  x = x.replace(/\u0629/g, '\u0647');
  x = x.replace(/[\u060C\u061B\u061F\u066A-\u066D\u06D4]/g, ' ');
  x = x.replace(/[^\u0600-\u06FF\w\s{}]/g, ' ');
  x = x.replace(/\s+/g, ' ').trim();
  x = x.replace(/\s*[\u2014\u2013-]\s*\{الرقم\}\s*$/, '').trim();
  return x;
}

const KNOWN_CORES = [
  'اهلا بحضرتك هبعتلك دلوقتي شيت {الطالب} ({الصف} - {المجموعة}) لو فيه اي استفسار ابعتلي هنا وهرد عليك',
  'اهلا بحضرتك ده الرقم اللي هيتم ارسال شيتات وامتحانات {الطالب} عليه ياريت تسجل الرقم ده عندك أو ترد برساله عشان اتاكد انك وصلك',
  'اهلا بحضرتك ده الرقم اللي هنبعت عليه شيتات وامتحانات الطالب {الطالب} ياريت تسجل الرقم عندك أو ترد برساله عشان نتاكد انه وصلك'
].map(welcomeCore);

// النصوص القديمة — لو الإعدادات لسه عليها بنحدّثها للنص المعتمد الجديد
const OLD_WELCOME_TEXT = 'أهلاً بحضرتك 👋\nهبعتلك دلوقتي شيت {الطالب} ({الصف} - {المجموعة}).\nلو فيه أي استفسار ابعتلي هنا وهرد عليك.\n— {الرقم}';
const WELCOME_V2_TEXT = 'أهلاً بحضرتك 👋\nده الرقم اللي هيتم إرسال شيتات وامتحانات {الطالب} عليه.\nياريت تسجّل الرقم ده عندك، أو ترد برسالة عشان أتأكد إنك وصلك.\n— {الرقم}';

function migrateWelcome(c) {
  c.welcome = c.welcome || {};
  const w = c.welcome;
  const t = String(w.text || '').trim();
  // نص الإصدار 3 (المعتمد من أحمد) — بيتطبّق مرة واحدة، ومابيلمسش نص كتبه المستخدم
  if (!w.v3) {
    if (!t || t === OLD_WELCOME_TEXT.trim() || t === WELCOME_V2_TEXT.trim() || t.indexOf('هبعتلك دلوقتي شيت') === 0 || t.indexOf('ده الرقم اللي هيتم إرسال') === 0) {
      w.text = DEFAULTS.config.welcome.text;
    }
    w.v3 = true;
    w.v2 = true;
  }
  // نسخة 4 (بند 2.6-2 و2.8-5): رجوع سطر التوقيع «— {الرقم}» للنص الافتراضي.
  // المقارنة بقت على «قلب» النص بعد تنضيفه، فلو المستخدم غيّر حرف أو مسافة أو شرطة بيتعرّف عليه.
  // بند 2.10-4: بنعيد المحاولة كل مرة — لو النص لسه نسخة قديمة معروفة بنرقّيه،
  // حتى لو v4 اتعلّم قبل كده في إصدار كانت المطابقة فيه حرفية وفشلت.
  {
    const core = welcomeCore(w.text);
    if (core && KNOWN_CORES.indexOf(core) !== -1 && String(w.text || '').indexOf('— {الرقم}') === -1) {
      w.text = DEFAULTS.config.welcome.text;
    }
    w.v4 = true;
  }
  // بند 2.12-1: قايمة صياغات الترحيب. لو الإعدادات القديمة فيها نص واحد بس،
  // والقايمة لسه مش موجودة، وبنبدأ من النص الافتراضي — بنحطّ القايمة الافتراضية كاملة.
  if (!Array.isArray(w.variants) || !w.variants.length) {
    const cur = String(w.text || '').trim();
    w.variants = (!cur || cur === DEFAULTS.config.welcome.text.trim())
      ? DEFAULTS.config.welcome.variants.slice()
      : [cur];
  }
  w.variants = w.variants.map(x => String(x == null ? '' : x)).filter(x => x.trim());
  if (!w.variants.length) w.variants = DEFAULTS.config.welcome.variants.slice();
  w.text = w.variants[0];
  if (!w.repeat || typeof w.repeat !== 'object') w.repeat = { enabled: true, days: 4 };
  if (w.repeat.enabled === undefined) w.repeat.enabled = true;
  if (!w.repeat.days) w.repeat.days = 4;
}

function config() {
  const c = get('config', null);
  if (!c) {
    set('config', JSON.parse(JSON.stringify(DEFAULTS.config)));
    return get('config');
  }
  for (const k of Object.keys(DEFAULTS.config)) {
    if (c[k] === undefined) c[k] = JSON.parse(JSON.stringify(DEFAULTS.config[k]));
  }
  migrateWelcome(c);
  return c;
}

function saveConfig(c) { set('config', c); }

function students() { return get('students', []); }
function saveStudents(list) { set('students', list); }

// ---------- التوزيع ----------
// الشكل: { manual: {phone: senderId}, pinned: {phone: senderId}, rules: {grades, groups}, src: {phone: from} }
// pinned = تثبيت لولي الأمر على رقم، وإعادة التوزيع مش بتغيّره.
// src = مصدر التثبيت: send (اتحفظ بعد إرسال فعلي — مقفول)، auto / group (توزيع
// المستخدم طلبه)، legacy (توزيع ضمني من نسخة قديمة). المخطط بيتعاد ترتيبه لو
// المستخدم طلب توزيع تاني، والمقفول مايتحركش. اليدوي في manual وبيتقدّم على الكل.
function assignDoc() {
  const raw = get('assign', null);
  if (raw && (raw.manual || raw.pinned || raw.rules)) {
    const pinned = raw.pinned || {};
    const doc = {
      manual: raw.manual || {},
      pinned: pinned,
      rules: {
        grades: (raw.rules && raw.rules.grades) || {},
        groups: (raw.rules && raw.rules.groups) || {}
      },
      src: {}
    };
    if (!raw.src || typeof raw.src !== 'object') {
      // ترقية من نسخة قديمة: التثبيت اللي في الملف ممكن يكون اتعمل لوحده وقت
      // فتح البرنامج (توزيع ضمني). بنبص على سجل الإرسال: ولي الأمر اللي اتبعتله
      // فعلاً من الرقم ده بيتقفل (send)، والباقي legacy (مخطط، ينفع يتعاد ترتيبه).
      // أرقام الناس زي ما هي بالحرف — الإصلاح ماينقلش حد، بس بيرجّع الأزرار تشتغل.
      let sentMap = null;
      try {
        sentMap = {};
        for (const l of readLog()) {
          if (!l || !l.phone || !l.senderId) continue;
          if (l.status === 'deferred') continue;
          if (!(Number(l.messages) > 0)) continue;
          if (!sentMap[l.phone]) sentMap[l.phone] = {};
          sentMap[l.phone][l.senderId] = true;
        }
      } catch (e) { sentMap = null; }
      for (const p of Object.keys(pinned)) {
        const sent = !!(sentMap && sentMap[p] && sentMap[p][pinned[p]]);
        doc.src[p] = sent ? 'send' : 'legacy';
      }
      saveAssignDoc(doc);
      return doc;
    }
    for (const p of Object.keys(raw.src)) if (pinned[p]) doc.src[p] = String(raw.src[p]);
    return doc;
  }
  const manual = {};
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(raw)) {
      if (typeof raw[k] === 'string') manual[k] = raw[k];
    }
  }
  return { manual, pinned: {}, rules: { grades: {}, groups: {} }, src: {} };
}

function saveAssignDoc(doc) {
  const pinned = (doc && doc.pinned) || {};
  const inSrc = (doc && doc.src) || {};
  const src = {};
  // src للروابط الموجودة بس — عشان مايتكدسش أرقام قديمة
  for (const p of Object.keys(inSrc)) if (pinned[p]) src[p] = String(inSrc[p]);
  set('assign', {
    manual: (doc && doc.manual) || {},
    pinned: pinned,
    rules: {
      grades: (doc && doc.rules && doc.rules.grades) || {},
      groups: (doc && doc.rules && doc.rules.groups) || {}
    },
    src: src
  });
}

function assign() { return assignDoc().manual; }
function saveAssign(a) { const d = assignDoc(); d.manual = a || {}; saveAssignDoc(d); }

// ---------- رسالة الترحيب ----------
// بنحفظ أي ولي أمر استلم الترحيب عشان مايتبعتلوش تاني
// الشكل الجديد: { phone: { at, count, first } }
// count = كام ترحيب اتبعت (الأول + ترحيب تاني واحد لو مردش)
function welcomed() {
  const raw = get('welcome', {}) || {};
  const out = {};
  let changed = false;
  for (const k of Object.keys(raw)) {
    const v = raw[k];
    if (typeof v === 'number') { out[k] = { at: v, count: 1, first: v }; changed = true; }
    else if (v && typeof v === 'object') {
      out[k] = { at: Number(v.at) || 0, count: Number(v.count) || 1, first: Number(v.first) || Number(v.at) || 0 };
    } else changed = true;
  }
  if (changed) set('welcome', out);
  return out;
}

// بند 2.20.2 (تصحيح أحمد): حالة الترحيب بتتحسب على (رقم المرسل + رقم ولي الأمر) مع بعض،
// مش على رقم ولي الأمر لوحده. المفتاح بقى "<رقم المرسل>|<رقم ولي الأمر>".
// المفتاح القديم اللي من غير مرسل بيتحوّل مرة واحدة لرقم المرسل الموزّع على ولي الأمر
// وقت الترقية (ولو مفيش توزيع بيفضل "*|الرقم" = اتعمله ترحيب من أي رقم).
const digitsOf = (p) => String(p == null ? '' : p).replace(/\D/g, '');
function welcomePairKey(senderId, phone) {
  return String(senderId || '') + '|' + digitsOf(phone);
}
function phoneOfWelcomeKey(k) {
  const s = String(k || '');
  const i = s.indexOf('|');
  return i === -1 ? digitsOf(s) : s.slice(i + 1);
}
function senderOfPhone(phone) {
  try {
    const doc = assignDoc() || {};
    const k = digitsOf(phone);
    return (doc.manual && doc.manual[k]) || (doc.pinned && doc.pinned[k]) || '';
  } catch (e) { return ''; }
}
function migrateWelcomePairs() {
  const all = welcomed();
  let changed = false;
  for (const k of Object.keys(all)) {
    if (k.indexOf('|') !== -1) continue;
    const sid = senderOfPhone(k);
    const nk = (sid || '*') + '|' + digitsOf(k);
    if (!all[nk]) all[nk] = all[k];
    delete all[k];
    changed = true;
  }
  if (changed) set('welcome', all);
  return all;
}

// الترحيب اللي اتبعت لولي الأمر من رقم مرسل معيّن
function markWelcomed(senderId, phone) {
  const all = migrateWelcomePairs();
  const k = welcomePairKey(senderId, phone);
  const cur = all[k] || { count: 0 };
  const now = Date.now();
  all[k] = { at: now, count: (Number(cur.count) || 0) + 1, first: Number(cur.first) || Number(cur.at) || now };
  set('welcome', all);
  return all[k];
}

// بيرجّع دالة ترجّع التسجيل زي ما كان (لو الترحيب أكيد ماوصلش)
function welcomeUndo(senderId, phone) {
  const k = welcomePairKey(senderId, phone), old = migrateWelcomePairs()[k];
  const copy = old ? Object.assign({}, old) : null;
  return () => { const all = migrateWelcomePairs(); if (copy) all[k] = copy; else delete all[k]; set('welcome', all); };
}

// حالة الترحيب لولي أمر من رقم مرسل معيّن (ومعاها "*|الرقم" كحالة قديمة من غير مرسل)
function welcomeInfo(senderId, phone) {
  const all = migrateWelcomePairs();
  return all[welcomePairKey(senderId, phone)] || all['*|' + digitsOf(phone)] || null;
}

// خريطة أولياء الأمور اللي اتعملهم ترحيب من أي رقم مرسل (المفتاح رقم ولي الأمر)
function welcomedPhones() {
  const all = migrateWelcomePairs();
  const out = {};
  for (const k of Object.keys(all)) {
    const ph = phoneOfWelcomeKey(k);
    if (!ph) continue;
    const cur = out[ph];
    const v = all[k];
    if (!cur) out[ph] = { at: Number(v.at) || 0, count: Number(v.count) || 1, first: Number(v.first) || Number(v.at) || 0 };
    else {
      cur.count = Math.max(cur.count, Number(v.count) || 1);
      cur.at = Math.max(cur.at, Number(v.at) || 0);
      cur.first = Math.min(cur.first || Number(v.at) || 0, Number(v.first) || Number(v.at) || 0);
    }
  }
  return out;
}

// كل ترحيبات ولي الأمر من أي رقم مرسل
function welcomedAll(phone) {
  const all = migrateWelcomePairs();
  const ph = digitsOf(phone);
  return Object.keys(all).filter(k => phoneOfWelcomeKey(k) === ph).map(k => all[k]);
}

// بند 2.20.2: ممكن نمسح عدّاد الترحيب لأرقام محددة بس (المردوشين)،
// من غير ما نلمس اللي رد. من غير قايمة = مسح الكل زي الأول.
// المسح لولي أمر بيشيل كل ترحيباته من كل أرقام المرسلين.
function clearWelcomed(phones) {
  const all = migrateWelcomePairs();
  if (Array.isArray(phones)) {
    const set0 = new Set(phones.map(digitsOf).filter(Boolean));
    let n = 0;
    for (const k of Object.keys(all)) {
      if (set0.has(phoneOfWelcomeKey(k))) { delete all[k]; n++; }
    }
    set('welcome', all);
    return n;
  }
  const n = Object.keys(all).length;
  set('welcome', {});
  return n;
}

// بند 2.20.1: آخر مرة اتجرّب فيها الترحيب التاني تلقائيًا لكل رقم
// (عشان رقم فشل إرساله مايتحاولش كل نص ساعة ويرغّي ولي الأمر)
function autoWelcomeTries() {
  const raw = get('welcomeAuto', {});
  return (raw && typeof raw === 'object') ? raw : {};
}

function markAutoWelcomeTries(phones) {
  const all = autoWelcomeTries();
  const now = Date.now();
  for (const p of (phones || [])) {
    const k = String(p || '').replace(/\D/g, '');
    if (k) all[k] = now;
  }
  set('welcomeAuto', all);
  return all;
}

function appendLog(rec) {
  fs.appendFileSync(path.join(DATA, 'sendlog.jsonl'), JSON.stringify(rec) + '\n');
}

// يخفي سطور وضع التجربة من السجل (تنجيم بدل مسح):
// الرسايل دي خرجت فعلاً من الرقم، فلازم تفضل محسوبة في الحد اليومي
function hideTestLines() {
  try {
    const all = readLog();
    let n = 0;
    const out = all.map(l => {
      if ((l.status === 'test' || l.status === 'testfailed') && !l.hidden) {
        n++;
        return Object.assign({}, l, { hidden: true });
      }
      return l;
    });
    if (n) {
      const body = out.map(l => JSON.stringify(l)).join('\n') + (out.length ? '\n' : '');
      fs.writeFileSync(path.join(DATA, 'sendlog.jsonl'), body);
    }
    return n;
  } catch (e) { return 0; }
}

// السجل بيتقرا عشرات المرات في الدقيقة، فبيفضل في الذاكرة: لو الملف ماتغيرش بيرجع
// زي ما هو، ولو زاد سطور بنقرا الزيادة بس، ولو اتقصّ أو اتبدل بنقراه من الأول.
// اللي بيستخدم النتيجة بيقراها بس، مابيعدّلش فيها.
let logCache = { size: -1, mtime: -1, tail: '', lines: [] };
function parseLines(text) {
  return text.split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
    .filter(Boolean);
}
function readLog() {
  const file = path.join(DATA, 'sendlog.jsonl');
  try {
    const st = fs.statSync(file);
    const c = logCache;
    if (st.size === c.size && st.mtimeMs === c.mtime) return c.lines;
    if (c.size > 0 && st.size > c.size) {
      const fd = fs.openSync(file, 'r');
      try {
        const old = Buffer.alloc(Buffer.byteLength(c.tail));
        fs.readSync(fd, old, 0, old.length, c.size - old.length);
        if (c.tail.endsWith('\n') && old.toString('utf8') === c.tail) {
          const add = Buffer.alloc(st.size - c.size);
          fs.readSync(fd, add, 0, add.length, c.size);
          const text = add.toString('utf8');
          logCache = { size: st.size, mtime: st.mtimeMs, tail: lastLine(text), lines: c.lines.concat(parseLines(text)) };
          return logCache.lines;
        }
      } finally { fs.closeSync(fd); }
    }
    const text = fs.readFileSync(file, 'utf8');
    logCache = { size: Buffer.byteLength(text), mtime: st.mtimeMs, tail: lastLine(text), lines: parseLines(text) };
    return logCache.lines;
  } catch (e) { return []; }
}
function lastLine(text) {
  const i = text.lastIndexOf('\n', text.length - 2);
  return text.slice(i + 1);
}

// ---------- عدّاد اليوم بعد مسح السجل ----------
// الحد اليومي بيتحسب من السجل. لما السجل يتمسح، رسايل النهاردة بتتسجل هنا عشان
// الحد مايرجعش من صفر (حماية من الحظر). الشكل: { day, counts: {senderId: n}, phones: {senderId: [..]} }
function dailyCarry(day) {
  const c = get('daily-carry', null);
  return c && c.day === day ? c : { day: day, counts: {}, phones: {} };
}
function saveDailyCarry(c) { set('daily-carry', c); }
function truncateLog() { fs.writeFileSync(path.join(DATA, 'sendlog.jsonl'), ''); }

// ---------- دفتر الصفحات اللي وصلت فعلًا (بند 2.19.2) ----------
// المشكلة: سطر السجل كان بيتكتب آخر الكارت، فلو الإيقاف جه والطالب في نص صفحاته
// الصفحات اللي وصلت كانت بتتحسب وخلاص والباقي يضيع، والطالب يتعلّم «اتبعت» وهو ناقص.
// الحل: كل صفحة بتتسجل لحظة وصولها في دفتر صغير (data/pages.json)، وحالة الكود
// بقت من الدفتر ده مش من سطر السجل.
// الشكل: { "S0001": { pages: [1, 2], at: 1699..., logBytes: 4096 } }
//
// بند 2.19.3: الدفتر مربوط بسجل الإرسال. لو السجل اتقصّ أو اتمسح من برّه البرنامج
// (حد مسح الملف بنفسه، أو رجّع نسخة أقدم، أو اختبار بيفضّي المجلد)، الدفتر كله
// يتحسب قديم ويتجاهل — وإلا الطلبة يفضلوا «اتبعتوا» على الفاضي ومفيش حاجة تتجدّد.
function logSizeNow() {
  try { return fs.statSync(path.join(DATA, 'sendlog.jsonl')).size; } catch (e) { return 0; }
}

function pagesDoc() {
  const d = get('pages', {});
  if (!d || typeof d !== 'object' || Array.isArray(d)) return {};
  const keys = Object.keys(d);
  if (!keys.length) return d;
  const size = logSizeNow();
  // أي بصمة مش متسقة مع السجل الحالي = الدفتر كله من جولة قديمة (السجل اتقصّ/
  // اتمسح/اترجّع، أو دفتر من نسخة قديمة مالهوش بصمة) → يتشال كله
  let stale = false;
  for (const k of keys) {
    const e = d[k];
    if (!e || typeof e !== 'object') { stale = true; break; }
    const stamp = Number(e.logBytes);
    if (!Number.isFinite(stamp) || stamp < 0 || size < stamp) { stale = true; break; }
  }
  if (stale) {
    for (const k of keys) delete d[k];
  }
  return d;
}

function pagesDone() { return pagesDoc(); }

function pageDone(code, page) {
  const e = pagesDoc()[String(code)];
  return !!(e && Array.isArray(e.pages) && e.pages.indexOf(Number(page) || 1) !== -1);
}

function markPageDone(code, page) {
  const d = pagesDoc();
  const k = String(code);
  const p = Number(page) || 1;
  const cur = (d[k] && typeof d[k] === 'object') ? d[k] : {};
  const pages = Array.isArray(cur.pages) ? cur.pages.slice() : [];
  if (pages.indexOf(p) === -1) pages.push(p);
  pages.sort((a, b) => a - b);
  d[k] = { pages: pages, at: Date.now(), logBytes: logSizeNow() };
  set('pages', d);
  return pages.length;
}

// ---------- صفحات طلعت ولسه واتساب ماأكدش استلامها ----------
// بتتكتب قبل الإرسال وبتتشال مع التأكيد. اللي يفضل هنا بعد انقطاع = «مش مؤكد»،
// وإعادة إرساله بتطلع بنفس رقم الرسالة عشان ماتبقاش رسالة جديدة.
const flightKey = (code, page) => String(code) + '|' + (Number(page) || 1);
function flights() {
  const d = get('inflight', {});
  return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
}
function beginPage(code, page, info) {
  const d = flights(), k = flightKey(code, page), old = d[k];
  if (old && old.senderId === info.senderId && old.phone === info.phone && old.sig === info.sig) return old.id;
  const id = '3EB0' + require('crypto').randomBytes(9).toString('hex').toUpperCase();
  d[k] = Object.assign({ id, at: Date.now() }, info);
  set('inflight', d);
  return id;
}
function endPage(code, page) {
  const d = flights(), k = flightKey(code, page);
  if (d[k]) { delete d[k]; set('inflight', d); }
}
// ليها سطر «فشل» في السجل خلاص
function noteFlight(code, page) {
  const d = flights(), f = d[flightKey(code, page)];
  if (f && !f.noted) { f.noted = true; set('inflight', d); }
}
function flightNoted(code, page) {
  const f = flights()[flightKey(code, page)];
  return !!(f && f.noted);
}
function dropFlights(code) {
  const d = flights(), mine = Object.keys(d).filter(k => code === undefined || k.slice(0, k.lastIndexOf('|')) === String(code));
  if (mine.length) { for (const k of mine) delete d[k]; set('inflight', d); }
}

function dropPages(code) {
  dropFlights(code);
  const d = pagesDoc();
  if (d[String(code)]) { delete d[String(code)]; set('pages', d); }
}

function renamePages(oldCode, newCode) {
  if (String(oldCode) !== String(newCode)) dropFlights(oldCode);
  const d = pagesDoc();
  const o = String(oldCode), n = String(newCode);
  if (!d[o] || o === n) return;
  d[n] = d[o];
  delete d[o];
  set('pages', d);
}

function clearPages() { set('pages', {}); dropFlights(); }

// بند 2.19.20: أي حد بيطلب مجلد بيانات بياخده موجود فعلًا — مش مسار على الورق بس.
// قبل كده كان فيه كاش، فلو المجلد اتمسح والسيرفر شغال (data\exports مثلًا) الكاش
// كان بيقول موجود والقراءة/الكتابة تفشل. دلوقتي كل نداء بيتأكد من القرص.
function dataDir(sub) {
  if (!sub) return DATA;
  const full = path.join(DATA, sub);
  try { fs.mkdirSync(full, { recursive: true }); } catch (e) { /* بيتقال في مكانه */ }
  return full;
}

function shuffle(a) {
  const arr = a.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

// بند 2.12-1: اختيار متوازن عشوائي — بنلف على كل الصياغات بترتيب مخلوط
// قبل ما نعيد أي واحدة، وبنمنع تكرار نفس الصياغة ورا بعضها لنفس ولي الأمر.
// kind: 'welcome' أو 'caption' · key: الرقم اللي بيتختار له
function nextVariant(kind, key, opts) {
  const o = opts || {};
  const n = Math.max(1, Number(o.count) || 1);
  if (n === 1) return 0;
  const all = get('variants', {});
  const st = (all && typeof all === 'object') ? all : {};
  st[kind] = st[kind] || {};
  // الطابور واحد لكل البرنامج (مش لكل رقم)، عشان الصياغات تتوزع بالتساوي
  // على كل الأولياء. آخر صياغة بتتسجل لكل رقم لوحده عشان الترحيب التاني يختلف.
  const slot = st[kind].__order || (st[kind].__order = { order: [], pos: 0 });
  if (!Array.isArray(slot.order) || slot.order.length !== n) {
    slot.order = shuffle(Array.from({ length: n }, (_, i) => i));
    slot.pos = 0;
  }
  const lastKey = 'last:' + key;
  const last = st[kind][lastKey];
  let idx = slot.order[slot.pos];
  if (o.avoidLast && idx === last) {
    const j = slot.order.findIndex((v, i) => i > slot.pos && v !== last);
    if (j > slot.pos) {
      const t = slot.order[slot.pos];
      slot.order[slot.pos] = slot.order[j];
      slot.order[j] = t;
      idx = slot.order[slot.pos];
    }
  }
  slot.pos = (slot.pos + 1) % n;
  if (slot.pos === 0) slot.order = shuffle(slot.order);
  st[kind][lastKey] = idx;
  set('variants', st);
  return idx;
}

module.exports = {
  dataWarnings: warningsList, keepCorruptCopy,
  ROOT, DATA, ensureDirs, get, set, config, saveConfig, nextVariant,
  students, saveStudents, assign, saveAssign, assignDoc, saveAssignDoc,
  welcomed, markWelcomed, welcomeInfo, welcomedAll, welcomedPhones, welcomePairKey, clearWelcomed, autoWelcomeTries, markAutoWelcomeTries,
  welcomeUndo, dailyCarry, saveDailyCarry, truncateLog, appendLog, readLog, hideTestLines, dropTestLines: hideTestLines, dataDir,
  flights, beginPage, endPage, noteFlight, flightNoted,
  pagesDone, pageDone, markPageDone, dropPages, renamePages, clearPages
};

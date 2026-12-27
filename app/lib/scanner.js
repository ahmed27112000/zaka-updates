// قراءة أوراق الإجابة من PDF/صور وربط كل صفحة بكود الطالب عن طريق ملصق الـQR.
//
// القاعدة (قرار أحمد):
//   1) الصفحات بترتيب الملف.
//   2) أول صفحة فيها QR → طالب جديد.
//   3) أي صفحة بعدها مفيهاش QR → بتتحسب على نفس الطالب اللي قبلها (ورقة إضافية).
//   4) أول ما يظهر QR جديد → طالب جديد.
//   5) صفحة قبل أول QR → خطأ «صفحة بدون ملصق في البداية»، وماتتربطش بأي طالب.
//   6) نفس كود الطالب يظهر تاني → بيتعرض كـ«بديل» ومابيتضافش (منع التكرار).
//   7) أي صفحة بعد «غير معروف» (أو بعد نسخة مكررة) بتتلم على نفس الحزمة كصفحة
//      إضافية، وبتحفظ وبتتربط معاها — مش بتضيع.
//   8) الملصق ممكن يبقى «ZK:<code>» (كروت الأكواد) أو الكود الخام (الملصقات
//      والامتحان) — الاتنين بيرجعوا نفس الكود.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const Jimp = require('jimp');
// worker_threads مش موجود في نسخ نود القديمة جدًا — بنحميه عشان البرنامج يفضل شغال
// على الـmain thread بدل ما يقع عند التحميل.
let Worker = null;
try { Worker = require('worker_threads').Worker; } catch (e) { Worker = null; }
const jsQR = require('jsqr');
const { pdfPages } = require('./pdfpages');

// بند 2.17.9 (تقرير معاينة أحمد): «كروت الأكواد» بتطبع الحمولة «ZK:<code>» والملصقات
// والامتحان بيطبعوا الكود الخام. الماسح كان بياخد النص زي ما هو، فكارت الأكواد كان
// بيروح «غير معروف» (ZK:3001 مش 3001). دلوقتي بنقبل الاتنين ونطلّع نفس الكود،
// من غير أي تغيير في شكل الملصقات المطبوعة.
const CODE_PREFIX = /^zk\s*:\s*/i;
function normCode(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  return s.replace(CODE_PREFIX, '').trim();
}

// تقدم المسح — الواجهة بتسأل عليه عشان تعرض شريط تقدم حقيقي بدل عدّاد الثواني
// بند 2.19.13: شريط التقدم بقى لكل مسح لوحده. زمان كان كائن واحد على مستوى
// الموديول، فمسحان متزامنان كانوا بيتشاركوا نفس العدّاد والشريط بيقفز بينهم.
const IDLE_PROGRESS = { active: false, done: 0, total: 0, phase: '', startedAt: 0, pages: 0, loaded: 0, loadTotal: 0 };
const progressSlots = new Map();   // id -> حالة المسح
let progressSeq = 0;
let lastProgressId = null;

function newProgressSlot(id) {
  const key = id || ('p' + (++progressSeq));
  const st = Object.assign({}, IDLE_PROGRESS, { startedAt: Date.now() });
  progressSlots.set(key, st);
  lastProgressId = key;
  // سقف: مابنخليش الحالات القديمة تتراكم
  if (progressSlots.size > 20) {
    const keys = Array.from(progressSlots.keys());
    for (const k of keys.slice(0, progressSlots.size - 20)) progressSlots.delete(k);
  }
  return st;
}

// من غير هوية: بنرجّع المسح النشط الأقدم (نفس قاعدة الإلغاء)، وإلا آخر واحد بدأ.
function progressState(id) {
  if (id && progressSlots.has(id)) return Object.assign({}, progressSlots.get(id));
  let best = null, bestAt = Infinity;
  for (const st of progressSlots.values()) {
    if (st.active && st.startedAt < bestAt) { best = st; bestAt = st.startedAt; }
  }
  if (best) return Object.assign({}, best);
  if (lastProgressId && progressSlots.has(lastProgressId)) return Object.assign({}, progressSlots.get(lastProgressId));
  return Object.assign({}, IDLE_PROGRESS);
}

// لو الصورة جوه الـPDF أصلها JPEG، بنحفظ بايتاتها زي ما هي بدل فكّ + إعادة ترميز
// (~0.9 ثانية للصفحة). مش بنعمل كده لصور الموبايل المرفوعة لوحدها: ممكن يكون
// فيها EXIF دوران، وإعادة الترميز بتثبّت الاتجاه اللي المستخدم شايفه.
async function savePageImage(pg, dest, quality) {
  const src = pg && pg.srcImg;
  if (src && src.mime === 'image/jpeg' && src.buf && src.buf.length > 1000) {
    try { fs.writeFileSync(dest, src.buf); return true; } catch (e) { /* نكمّل بالطريقة القديمة */ }
  }
  if (!pg || !pg.img) return false;
  try { await pg.img.quality(quality).writeAsync(dest); return true; } catch (e) { return false; }
}

// ---------- ذاكرة الدفعات الكبيرة ----------
// قبل كده كل صفحات الدفعة كانت بتتفك وتفضل في الذاكرة لحد آخر المسح
// (صفحة 300dpi = ~35 ميجا) — دفعة 60 صفحة كانت بتوصل جيجابايتين+.
// دلوقتي: كل صفحة بتتفك لوحدها، بتتكتب على القرص على طول، وبتتحرّر من الذاكرة.
// بند 2.19.13: مجلد الصفحات الخام بقى لكل مسح لوحده (تحت). زمان كان متغيّر واحد
// على مستوى الموديول، فمسحين في نفس الوقت كانوا بيدوسوا على بعض: التاني بيغيّر
// rawDir، والأول بيروح يقرا من مجلد التاني فمالقاش صفحاته — فكان بيقول saved:true
// وهو حافظ صفر ملف. ده كان أخطر عيب لأنه صامت.

function decodeJimp(img) {
  const { data, width, height } = img.bitmap;
  // بدون نسخة جديدة من البكسلات: jsQR بيقرا من نفس الذاكرة (كان بياخد نسخة 35 ميجا لكل محاولة)
  const px = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  const got = jsQR(px, width, height, { inversionAttempts: 'attemptBoth' });
  return got && got.data ? normCode(got.data) : '';
}

// نسبة الحبر في شريط أفقي من الصفحة (from/to كنسبة من الطول).
function bandInk(img, from, to) {
  try {
    const W = img.bitmap.width, H = img.bitmap.height;
    const y0 = Math.max(0, Math.floor(H * from));
    const y1 = Math.min(H, Math.floor(H * to));
    let dark = 0, total = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = 0; x < W; x += 2) {
        const i = (W * y + x) << 2;
        const lum = img.bitmap.data[i] * 0.299 + img.bitmap.data[i + 1] * 0.587 + img.bitmap.data[i + 2] * 0.114;
        if (lum < 110) dark++;
        total++;
      }
    }
    return total ? dark / total : 0;
  } catch (e) { return 1; }
}

// نسبة الحبر في شريط الصفحة العلوي (مكان الملصق دايمًا) — لو الشريط فاضي خالص
// مفيش ملصق أصلًا، فمش محتاجين نجرّب نفك صورة كبيرة بـ6 محاولات (ده اللي كان بيبطّأ المسح).
function topInk(img) { return bandInk(img, 0, 0.22); }

// نسبة الحبر في ركن محدد (fx,fy = بداية الركن كنسبة، fw,fh = مقاسه كنسبة).
// thr = حد الإضاءة اللي تحتيه بنعتبره حبر (110 = حبر غامق، 200 = أي أثر طباعة
// حتى لو باهت). الملصق مربع متكاتف، فنسبته في الركن عالية جدًا (≈0.33) بينما
// الكتابة العادية خطوط رفيعة (أقل من 0.1) — الفرق ده هو اللي بيمنع الخلط.
function cornerInk(img, fx, fy, fw, fh, thr) {
  const T = Number(thr) || 110;
  try {
    const W = img.bitmap.width, H = img.bitmap.height;
    const x0 = Math.floor(W * fx), y0 = Math.floor(H * fy);
    const w = Math.floor(W * fw), h = Math.floor(H * fh);
    let dark = 0, total = 0;
    for (let y = y0; y < Math.min(H, y0 + h); y += 2) {
      for (let x = x0; x < Math.min(W, x0 + w); x += 2) {
        const idx = (W * y + x) << 2;
        const lum = (img.bitmap.data[idx] * 0.299 + img.bitmap.data[idx + 1] * 0.587 + img.bitmap.data[idx + 2] * 0.114);
        if (lum < T) dark++;
        total++;
      }
    }
    return total ? (dark / total) : 0;
  } catch (e) { return 0; }
}

// ملصق باهت في مكانه الطبيعي (يمين فوق) — بيبان بالحد الواسع 200 مش بالحد الغامق
function faintLabelInk(img) { return cornerInk(img, 0.72, 0, 0.28, 0.20, 200); }

// لو الورقة اتلفّت 180° (أو اتصوّرت مقلوبة) الملصق بيبقى في الركن اليسار تحت.
// بند 2.19.18: القياس ده هو اللي بيمنع إن ورقة ملصقها مش في مكانه تتلزق بصمت
// بالطالب اللي قبلها كأنها صفحة تانية من ورقته.
function rotatedLabelInk(img) { return cornerInk(img, 0, 0.80, 0.28, 0.20, 200); }

// محاولات قراءة متعددة: زي ما هي، وقص الركن، وتصغير/تكبير، ولفّات، وتباين.
// الترتيب من الأرخص للأغلى: قص الركن الأول (الملصق دايمًا فوق) قبل لفّ الصورة كلها.
// نسخة مصغّرة للقراءة السريعة — الملصق بيفضل واضح على عرض 1200px،
// وjsQR على 1200px أسرع من الصورة الكاملة بمراحل (8.7 ميجابكسل → 1.2)
function smallCopy(img, maxW) {
  const W = img.bitmap.width;
  if (W <= maxW) return img;
  return img.clone().scale(maxW / W);
}

// opts.cheapOnly: صفحات الاستمرار (مش أول ورقة لطالب) — مفيش داعي لكل المحاولات
// الغالية على الصورة الكاملة: بنقرا من النسخة المصغّرة + لفّات/تباين عليها بس.
function tryDecode(img, opts) {
  const o = opts || {};
  const W = img.bitmap.width, H = img.bitmap.height;
  const area = W * H;
  // بند 2.19.8: الصفحة الواحدة في المسار الكامل كانت بتاخد لحد 3 ثواني (قص/لفّات
  // على الصورة الأصلية)، والإلغاء مكنش بيتشاف غير بعدها. دلوقتي بنسأل قبل كل
  // مرحلة، وبنشتغل على نسخة محدودة الطول بدل الأصل الخام.
  const stop = typeof o.shouldStop === 'function' ? o.shouldStop : null;
  const aborted = () => !!(stop && stop());
  if (aborted()) return '';

  // صفحة كبيرة وشريطها العلوي فاضي = مفيش ملصق — مش هنضيّع ثواني في محاولات فاشلة
  // بند 2.19.18: لكن الورقة المدوّرة 180° ملصقها في النص التحتاني، والشريط العلوي
  // بيبقى فاضي — البوابة كانت بترفضها قبل أي محاولة لفّ، فبتضيع الورقة (كانت
  // بتتلزق بالطالب اللي قبلها كصفحة تانية). دلوقتي بنبص على الشريط السفلي كمان،
  // ولو فيه حبر بنجرّب اللفّة 180° على النسخة المصغّرة (رخيصة) قبل الرفض.
  if (area > 600000 && topInk(img) < 0.012) {
    if (bandInk(img, 0.78, 1) < 0.012) return '';   // مفيش أي أثر ملصق فوق ولا تحت
    const rotated = smallCopy(img, 1200).rotate(180, false);
    let cr = '';
    try { cr = decodeJimp(rotated); } catch (e) { cr = ''; }
    if (cr) return cr;
    try {
      const cw = Math.round(rotated.bitmap.width * 0.5), ch = Math.round(rotated.bitmap.height * 0.28);
      const crop = rotated.clone().crop(0, 0, cw, ch);
      const up = crop.clone().scale(Math.min(3, Math.max(1, 900 / crop.bitmap.width)));
      cr = decodeJimp(up) || decodeJimp(up.clone().greyscale().contrast(0.4));
      if (cr) return cr;
    } catch (e) { /* ignore */ }
    try { cr = decodeJimp(rotated.clone().greyscale().contrast(0.45)); } catch (e) { cr = ''; }
    return cr || '';
  }

  // 0) النسخة المصغّرة الأول — أسرع محاولة وأغلب الحالات بتخلص منها
  const small = smallCopy(img, 1200);
  let c = '';
  try { c = decodeJimp(small); } catch (e) { c = ''; }
  if (c) return c;

  // 1) قص الشريط العلوي (يمين وشمال) من النسخة المصغّرة وتكبيره
  const sW = small.bitmap.width, sH = small.bitmap.height;
  if (sW >= 400 && sH >= 400) {
    for (const fx of [0.5, 0]) {
      try {
        const cw = Math.round(sW * 0.5), ch = Math.round(sH * 0.28);
        const crop = small.clone().crop(Math.round(sW * fx), 0, cw, ch);
        const up = crop.clone().scale(Math.min(3, Math.max(1, 900 / crop.bitmap.width)));
        let k = decodeJimp(up);
        if (k) return k;
        k = decodeJimp(up.clone().greyscale().contrast(0.4));
        if (k) return k;
      } catch (e) { /* ignore */ }
    }
  }

  // 2) صفحة استمرار: الملصق مش المفروض يكون فيها أصلاً — بنقراها من النسخة المصغّرة
  // + قص الشريط العلوي + لفّات/تباين على المصغّرة (عشان صور الموبايل الملفوفة).
  // المحاولات الغالية على الصورة الكاملة لأول ورقة في كل طالب بس.
  if (o.cheapOnly) {
    for (const deg of [90, 270, 180]) {
      try { c = decodeJimp(small.clone().rotate(deg, false)); } catch (e) { c = ''; }
      if (c) return c;
    }
    try { c = decodeJimp(small.clone().greyscale().contrast(0.45)); } catch (e) { c = ''; }
    return c || '';
  }

  // 3) نفس المسار القديم على نسخة كبيرة (مش الأصل الخام لو أكبر من 2000 بكسل)
  // — الفرق في الوقت كبير (12 ميجا بكسل = ثواني) والملصق بيفضل مقروء
  const big = Math.max(W, H) > 2000 ? img.clone().scale(2000 / Math.max(W, H)) : img;
  if (small !== big) {
    try { c = decodeJimp(big); } catch (e) { c = ''; }
    if (c) return c;
  }
  if (aborted()) return '';

  // 4) قص الركن العلوي (يمين وشمال) وتكبيره — بيساعد لو الكود صغير في صورة كبيرة
  const BW = big.bitmap.width, BH = big.bitmap.height;
  if (BW >= 700 && BH >= 700) {
    for (const fx of [0.5, 0]) {
      try {
        const cw = Math.round(BW * 0.5), ch = Math.round(BH * 0.28);
        const crop = big.clone().crop(Math.round(BW * fx), 0, cw, ch);
        const up = crop.clone().scale(Math.min(3, Math.max(1, 1400 / crop.bitmap.width)));
        let k = decodeJimp(up);
        if (k) return k;
        k = decodeJimp(up.clone().greyscale().contrast(0.4));
        if (k) return k;
      } catch (e) { /* ignore */ }
    }
  }

  // 5) تصغير/تكبير — واللفّات بتبقى على النسخة المصغّرة (أسرع بكتير)
  const tries = [];
  const base = Math.max(BW, BH) > 1600 ? big.clone().scale(1600 / Math.max(BW, BH)) : big;
  if (base !== img) tries.push(base);
  if (Math.max(W, H) < 1000) tries.push(img.clone().scale(Math.min(3, 1400 / Math.max(W, H))));

  // 6) لفّات (صور الموبايل بتيجي ملفوفة)
  for (const deg of [90, 270, 180]) tries.push(base.clone().rotate(deg, false));

  for (const im of tries) {
    if (aborted()) return '';
    try { c = decodeJimp(im); } catch (e) { c = ''; }
    if (c) return c;
  }
  // 7) تباين أعلى (إضاءة ضعيفة أو ظل)
  for (const im of tries.slice(0, 3)) {
    if (aborted()) return '';
    try {
      c = decodeJimp(im.clone().greyscale().contrast(0.45));
      if (c) return c;
    } catch (e) { /* ignore */ }
  }
  return '';
}

// هل في الركن العلوي حاجة سودا؟ (ملصق تالف/مقطوع → يروح «غير معروف» بدل ما يتربط غلط)
function cornerHasInk(img) {
  try {
    const W = img.bitmap.width, H = img.bitmap.height;
    // ركن الترويسة اليمين فوق بالظبط (مكان الملصق) — ضيّق عشان أسطر الكتابة ماتتلخبطش معاه
    const x0 = Math.floor(W * 0.72), y0 = 0;
    const w = Math.floor(W * 0.28), h = Math.floor(H * 0.20);
    let dark = 0, total = 0;
    for (let y = y0; y < Math.min(H, y0 + h); y += 2) {
      for (let x = x0; x < Math.min(W, x0 + w); x += 2) {
        const idx = (W * y + x) << 2;
        const lum = (img.bitmap.data[idx] * 0.299 + img.bitmap.data[idx + 1] * 0.587 + img.bitmap.data[idx + 2] * 0.114);
        if (lum < 110) dark++;
        total++;
      }
    }
    return total ? (dark / total) : 0;
  } catch (e) { return 0; }
}

function hashImg(img) {
  try {
    // بند 2.19.9 (ذاكرة): كان Buffer.from(img.bitmap.data) بينسخ الصورة كلها
    // (35 ميجا بكسل = 140 ميجا نسخة) عشان يحسب الهاش. بنقراها على قطع من غير
    // أي نسخة — نفس الهاش بالحرف.
    const h = crypto.createHash('md5');
    const d = img.bitmap.data;
    const CH = 1 << 20;
    for (let o = 0; o < d.length; o += CH) h.update(d.subarray(o, Math.min(o + CH, d.length)));
    return h.digest('hex');
  } catch (e) { return ''; }
}

/**
 * @param {Object} input {pdfBuffer} أو {files:[paths]}
 * @param {Object} opts {knownCodes:Set, outDir, savePages:boolean}
 */
// ---------- بند 2.19.9: عامل (worker thread) لصفحة واحدة ----------
// كل صفحة بتتفك وتتقري وتتكتب خام في thread تاني، فالـmain بيفضل فاضي:
// (1) الإلغاء فوري — بنقيس shouldStop كل 20 مللي، ولو اتلغى بنقتل العامل في نفس
//     اللحظة (terminate) بدل ما نستنى الصفحة الحالية تخلص.
// (2) الذاكرة بتتحرر مع كل صفحة — مفيش صورة محجوزة في الـmain خالص.
let wkSeq = 0;
function makeScanWorker() {
  if (!Worker) throw new Error('worker_threads غير متاح');
  // سقف للـheap بتاع العامل: من غير سقف V8 بيسيب الذاكرة تكبر لحد ما النظام يقع.
  // الصور نفسها بافرز بره الـheap، بس الحد ده بيخلي الـGC يشتغل بدري ويرجّع الذاكرة.
  const w = new Worker(path.join(__dirname, 'scanworker.js'), {
    resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 16 }
  });
  const waiting = new Map();
  let dead = false;
  w.on('message', (m) => {
    const cb = waiting.get(m.id);
    if (cb) { waiting.delete(m.id); cb(m); }
  });
  w.on('error', () => {
    dead = true;
    for (const cb of waiting.values()) cb({ ok: false, missing: true, error: 'worker failed' });
    waiting.clear();
  });
  w.on('exit', () => { dead = true; });
  w.ask = (msg, transfer) => new Promise((resolve) => {
    if (dead) { resolve({ ok: false, missing: true, error: 'worker dead' }); return; }
    const id = 'w' + (++wkSeq);
    waiting.set(id, resolve);
    try { w.postMessage(Object.assign({ id }, msg), transfer || []); }
    catch (e) { waiting.delete(id); resolve({ ok: false, missing: true, error: String((e && e.message) || e) }); }
  });
  return w;
}

// ---------- بند 2.19.16: مجموعة عوامل (pool) ----------
// الصفحات مستقلة عن بعضها خلاص، فبنوزّعها على أكتر من نواة.
// عدد العوامل = عدد الأنوية (بحد أقصى 4)، وينفع نتحكم فيه بـZAKA_SCAN_WORKERS.
// بند 2.19.19: ميزانية ذاكرة واحدة مشتركة بين كل المسحات المتزامنة.
// قبل كده كل مسح كان بيحسب سقفه لوحده من *إجمالي* الرام، فمسحين في نفس الوقت
// كانوا بياخدوا 3+3 = 6 عوامل وذروة 2.4 جيجا. دلوقتي:
//  - السقف بيتحسب من الرام *المتاحة* وقت التشغيل (os.freemem)، مش الإجمالي.
//  - فيه عدّاد عالمي للعوامل المحجوزة، وأي مسح بياخد من المتاح بس.
//  - السقف الكلي 3 عوامل على الأكثر، مهما كان عدد المسحات.
const SCAN_MEM = { reserved: 0 };
const WORKER_RAM_MB = 450;          // تقدير واقعي لكل عامل (قياس 2.19.18: ~460 ميجا)

function memFreeGB() {
  try {
    if (os.freemem) return os.freemem() / (1024 * 1024 * 1024);
  } catch (e) { /* ignore */ }
  try { return (os.totalmem ? os.totalmem() : 0) / (1024 * 1024 * 1024) * 0.5; } catch (e) { return 1; }
}

// السقف الكلي: أقل من (3، عدد الأنوية، اللي الرام المتاحة تسمح بيه)
function workerCapTotal() {
  let cpus = 1;
  try { cpus = (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 1; } catch (e) { cpus = 1; }
  // بنسيب 1.2 جيجا للبرنامج نفسه وللويندوز، والباقي على 450 ميجا للعامل
  const byRam = Math.floor((memFreeGB() - 1.2) / (WORKER_RAM_MB / 1024));
  return Math.max(1, Math.min(3, cpus, byRam));
}

// بيحجز عوامل من الميزانية المشتركة. كل مسح لازم ياخد عامل واحد على الأقل
// (المسح من غير عامل بيبقى أبطأ وأقل استجابة للإلغاء)، والباقي من المتاح.
function reserveWorkers(want) {
  const cap = workerCapTotal();
  const free = Math.max(0, cap - SCAN_MEM.reserved);
  const n = Math.max(1, Math.min(want, free));
  SCAN_MEM.reserved += n;
  return n;
}
function releaseWorkers(n) {
  SCAN_MEM.reserved = Math.max(0, SCAN_MEM.reserved - (Number(n) || 0));
}

function scanWorkerCount() {
  const env = Number(process.env.ZAKA_SCAN_WORKERS);
  if (Number.isFinite(env) && env > 0) return Math.max(1, Math.min(8, Math.round(env)));
  let n = 1;
  try { n = (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 1; } catch (e) { n = 1; }
  return Math.max(1, Math.min(3, n));
}
function makeScanPool(size) {
  // بند 2.19.19: بناخد من الميزانية المشتركة مش من سقف كل مسح لوحده
  const granted = reserveWorkers(size);
  const workers = [];
  for (let i = 0; i < granted; i++) {
    try { workers.push(makeScanWorker()); } catch (e) { /* نكمّل باللي اتفتح */ }
  }
  if (!workers.length) { releaseWorkers(granted); throw new Error('مفيش عامل اشتغل'); }
  // لو اتفتح أقل من المحجوز، بنرجّع الفرق للميزانية
  if (workers.length < granted) releaseWorkers(granted - workers.length);
  let rr = 0;
  let done = false;
  return {
    size: workers.length,
    ask(msg, transfer) {
      const w = workers[rr++ % workers.length];
      return w.ask(msg, transfer);
    },
    terminate() {
      if (done) return;
      done = true;
      for (const w of workers) { try { w.terminate(); } catch (e) {} }
      releaseWorkers(workers.length);      // الميزانية بترجع لما المسح يخلص
    }
  };
}

// ---------- بند 2.19.10: فحص مقاس الصورة قبل ما Jimp يفكها ----------
// jpeg-js عنده سقف ذاكرة 512 ميجا (maxMemoryUsageInMB)، وبيرمي الخطأ بعد ما يكون
// حجز ذاكرة كبيرة. صورة 4960×7016 (34.8 ميجا بكسل) بتعدّيه، ووقتها السيرفر بيقع
// قبل ما يرد. القياس الفعلي على jimp 0.16 / jpeg-js 0.4:
//   20.1 و20.0 و19.8 و19.7 ميجا بكسل (بينهم صور طوال) → بتتفك عادي
//   25.0 → +13 ميجا، 28.0 → +76، 30.0 → +32، 34.8 → +119، 36.0 → +3، 64.0 → +221
// فبنقف عند 20 ميجا بكسل للـJPEG — أقل من أصغر مقاس بيفشل، وكل المقاسات تحته متجرّبة.
// PNG مش بيمر على jpeg-js، و35 ميجا بكسل PNG اتقرت فعلًا، فسقفه أعلى (40).
// بند 2.19.12: الأرقام بقت صريحة من غير تقريب محيّر عند الحد (كانت بتقول «34.8 ميجا
// والحد 20» وأي حاجة عند 20 بالظبط كانت بتتلخبط). وبقى فيه مفتاح في البيئة
// (ZAKA_MAX_JPEG_MP / ZAKA_MAX_PNG_MP) لو الناشر حب يشدّه أو يرخيه من غير باتش.
// القياس اللي الحد مبني عليه: jpeg-js بيستهلك ~26 بايت لكل بكسل (سقف 512 ميجا)،
// وعشان كده 20.1 ميجا بكسل بتعدّي و25 بتفشل.
function envNum(name, dflt) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : dflt;
}
const MAX_PIXELS_JPEG = Math.round(envNum('ZAKA_MAX_JPEG_MP', 20) * 1e6);
const MAX_PIXELS_PNG = Math.round(envNum('ZAKA_MAX_PNG_MP', 40) * 1e6);

function withCommas(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// بيقرا المقاس من الهيدر بس (أول كيلوبايتات) من غير أي فك للصورة
function imageDims(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), kind: 'png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      if (m === 0xd9 || m === 0xda) break;                       // نهاية الهيدر / بداية البيانات
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5), kind: 'jpeg' };
      }
      if (len < 2) break;
      i += 2 + len;
    }
  }
  return null;
}

function tooBigMessage(w, h, mime) {
  if (!w || !h) return '';
  const isJpeg = /jpe?g/i.test(String(mime || ''));
  const max = isJpeg ? MAX_PIXELS_JPEG : MAX_PIXELS_PNG;
  const px = w * h;
  if (px <= max) return '';
  return 'الصورة كبيرة جدًا (' + w + '×' + h + ' = ' + withCommas(px) +
    ' بكسل). الحد الأقصى ' + withCommas(max) + ' بكسل (' + (max / 1e6) +
    ' ميجا بكسل). صغّرها أو ارفعها PDF.';
}

function pageTooBig(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const d = imageDims(buf.subarray(0, n));
    if (!d) return '';
    return tooBigMessage(d.w, d.h, d.kind === 'jpeg' ? 'image/jpeg' : 'image/png');
  } catch (e) { return ''; }
}

async function scanBatch(input, opts) {
  opts = opts || {};
  // حالة تقدّم خاصة بالمسح ده — مش مشتركة مع أي مسح تاني
  const prog = newProgressSlot(opts.scanId);
  const setProgress = (patch) => { Object.assign(prog, patch); };
  const known = opts.knownCodes instanceof Set ? opts.knownCodes : new Set(opts.knownCodes || []);
  const outDir = opts.outDir || null;
  let rawDir = null;
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    rawDir = fs.mkdtempSync(path.join(outDir, '_raw-'));
  }
  const rawPath = (i) => path.join(rawDir, 'p' + i + '.jpg');
  const writeRaw = async (p) => {
    if (!rawDir || !p) return;
    if (!p.rawDone) {
      p.rawDone = true;
      try { await savePageImage(p, rawPath(p.index), 88); } catch (e) { /* ignore */ }
    }
    // بنحرّر صورة الـPDF المفكوكة (للصفحات المضغوطة/PNG) قبل ما ننسى المرجع
    try { if (p.srcImg && typeof p.srcImg.release === 'function') p.srcImg.release(); } catch (e) {}
    if (p.extraBufs) { for (const ex of p.extraBufs) { try { if (ex && typeof ex.release === 'function') ex.release(); } catch (e) {} } }
    p.img = null;
    p.extras = null;
    p.srcImg = null;
    p.extraBufs = null;
    if (p.parsed && p.parsed.images) p.parsed.images = null;   // بنحرّر صور الـPDF اللي خلصت
    if (typeof global.gc === 'function') { try { global.gc(); } catch (e) {} }
  };
  const copyRaw = (idx, dest) => {
    try { fs.copyFileSync(rawPath(idx), dest); return true; } catch (e) { return false; }
  };

  // بند 2.19.9: عامل واحد للدفعة كلها. لو ماشتغلش لأي سبب (نسخة نود قديمة، ملف ناقص)
  // بنكمّل على الـmain thread زي الأول — مش بنكسّر المسح.
  let wk = null;
  if (opts.worker !== false) { try { wk = makeScanPool(scanWorkerCount()); } catch (e) { wk = null; } }
  const closeWorker = () => { if (wk) { const w = wk; wk = null; try { w.terminate(); } catch (e) {} } };
  const killAndClean = () => {
    closeWorker();
    if (rawDir) { try { fs.rmSync(rawDir, { recursive: true, force: true }); } catch (e) {} rawDir = null; }
  };

  // 1) نجمع صفحات بالترتيب
  const pageImages = []; // [{index, img, file, saved}]
  const problems = [];

  if (input.pdfBuffer) {
    let parsed;
    try { parsed = await pdfPages(input.pdfBuffer); }
    catch (e) { setProgress({ active: false, phase: 'error' }); return { ok: false, error: 'الـPDF مش مقروء: ' + (e.message || e) }; }
    if (parsed.capped) problems.push('الملف أكبر من ' + parsed.total + ' صفحة — اتقرأ أول ' + parsed.pages.length + ' صفحة بس');
    for (const p of parsed.pages) {
      if (!p.images.length) {
        // بنقول للمستخدم الصيغة بالظبط اللي وقفتنا (CCITT / JBIG2 / JPEG 2000 ...)
        const why = (p.skipped || []).map(x => String(x).split('|')[1]).filter(Boolean);
        const uniq = why.filter((v, i) => why.indexOf(v) === i);
        problems.push(uniq.length
          ? 'صفحة ' + (p.index + 1) + ': الصورة جوه الملف بصيغة مش مدعومة (' + uniq.join('، ') + ') — مفيش كود QR يتقري منها'
          : 'صفحة ' + (p.index + 1) + ': الصفحة دي مش صورة (صيغة PDF مش مدعومة) — مفيش كود QR يتقري منها');
        pageImages.push({ index: p.index, img: null, missing: true });
        continue;
      }
      // بند 2.19.10: نفس الفحص لصور الـPDF — المقاس معروف من القاموس من غير فك
      const pdfTooBig = tooBigMessage(p.images[0].w, p.images[0].h, p.images[0].mime);
      if (pdfTooBig) {
        problems.push('صفحة ' + (p.index + 1) + ': ' + pdfTooBig);
        pageImages.push({ index: p.index, img: null, missing: true });
        continue;
      }
      // مفيش فك صور هنا: كل صفحة بتتفك لوحدها جوه حلقة القراءة (ذاكرة أقل)
      const bigArea = p.images[0].w * p.images[0].h;
      const extraBufs = [];
      for (let k = 1; k < p.images.length; k++) {
        const area = p.images[k].w * p.images[k].h;
        if (area <= bigArea * 0.5) extraBufs.push(p.images[k]);
      }
      extraBufs.sort((a, b) => (a.w * a.h) - (b.w * b.h));
      // بند 2.17.5 (عيب حقيقي عند أحمد): الملصق بيتخزن في الـPDF كصورة لوحدها فوق صورة
      // الامتحان الممسوحة. زمان كنا بنقرا أول صورة بس (الامتحان) فالكود مكنش بيتقري أبدًا.
      // دلوقتي بنجرّب كل صور الصفحة، وبنبدأ بالصور الصغيرة (الملصق عادةً أصغر واحدة).
      pageImages.push({ index: p.index, missing: false, extraBufs: extraBufs.slice(0, 6), srcImg: p.images[0], parsed: p });
      // بند 2.19.6-ب: نفس الحكاية في مسار الـPDF
      if (opts.shouldStop && opts.shouldStop()) {
        setProgress({ active: false, phase: 'cancelled' });
      killAndClean();
        return { ok: false, cancelled: true };
      }
      setProgress({ active: true, phase: 'load', loaded: p.index + 1, loadTotal: parsed.pages.length });
      await new Promise(r => setImmediate(r));
    }
  } else {
    const files = input.files || [];
    for (let i = 0; i < files.length; i++) {
      // بند 2.19.6-ب: الإلغاء لازم يشتغل من أول لحظة — قراءة الصور نفسها بتاخد
      // وقت في الدفعات الكبيرة، وكانت بتخلص كلها قبل ما نسمع طلب الإلغاء.
      if (opts.shouldStop && opts.shouldStop()) {
        setProgress({ active: false, phase: 'cancelled' });
      killAndClean();
        return { ok: false, cancelled: true };
      }
      setProgress({ active: true, phase: 'load', loaded: i, loadTotal: files.length, startedAt: prog.startedAt || Date.now() });
      await new Promise(r => setImmediate(r));
      // ذاكرة: مش بنفك الصور هنا خالص. كل صورة بتتفك جوه حلقة القراءة واحدة واحدة
      // وبتتحرّر قبل اللي بعدها (60 صورة منفصلة كانت بتوصل 2.7 جيجا).
      // بند 2.19.10: بنشوف المقاس من الهيدر الأول — الصورة اللي فوق السقف
      // بتتقال برسالة واضحة بدل ما Jimp يفكها ويوقع السيرفر.
      const tooBig = pageTooBig(files[i]);
      if (tooBig) {
        problems.push('صفحة ' + (i + 1) + ': ' + tooBig);
        pageImages.push({ index: i, missing: true, src: files[i], tooBig: true });
      } else {
        pageImages.push({ index: i, missing: false, src: files[i] });
      }
    }
  }

  // 2) نقرا الـQR من كل صفحة ونطبّق قواعد التجميع
  setProgress({ active: true, done: 0, total: pageImages.length, phase: 'read', startedAt: Date.now(), pages: pageImages.length, loaded: pageImages.length, loadTotal: pageImages.length });
  const groups = [];
  const unknowns = [];
  const pages = [];
  const seenHashes = new Map();   // hash → {code, page}
  let pagesSinceCode = 0;         // كام صفحة عدت من غير ملصق بعد آخر كود
  let sheetLen = 0;               // طول الورقة المتوقع (اتعلمناه من أول طالب)
  let lastCodePage = -1;          // آخر صفحة فيها ملصق
  // بند 2.19.18 (عيب حقيقي عند أحمد): آخر صفحة فتحت حزمة لوحدها (طالب أو «غير معروف»).
  // قبل كده قاعدة «الملصق لازم يكون على أول صفحة» كانت بتعدّ كل الصفحات اللي فاتت،
  // حتى اللي اتسجلت أصلًا في «غير معروف» لوحدها. فورقة QR تالف قبل ورقة نظيفة كانت
  // بتخلي الورقة النظيفة تترفض وتضيع (والطالب السليم ميتحفظش).
  // القاعدة دلوقتي: الصفحة اللي فيها ملصق (مقروء أو تالف) حزمة لوحدها — فأي QR بعدها
  // بيبدأ طالب جديد. الصفحة اللي مفيهاش ملصق خالص مش حزمة، والقاعدة القديمة تفضل عليها.
  let lastOpenOrd = -1;
  let current = null;
  let firstQrSeen = false;

  // بند 2.17.9 (تقرير معاينة أحمد): الصفحة اللي بعد «غير معروف» (أو بعد نسخة مكررة)
  // كانت بتتحسب على حزمة مؤقتة محدش بيقراها، فبتضيع من الشيت. دلوقتي بتتلم على
  // نفس الحزمة كصفحة إضافية، وبتتحفظ معاها، وبتتربط معاها لما المستخدم يربطها.
  function attachToCurrent(idx) {
    current.pages.push({ index: idx });
    if (current.unknown && current.entry) {
      current.entry.extra = current.entry.extra || [];
      current.entry.extra.push(idx);
      return 'cont-unknown';
    }
    if (current.dupOf) {
      current.dupOf.dupExtra = current.dupOf.dupExtra || [];
      current.dupOf.dupExtra.push(idx);
      return 'cont-dup';
    }
    return 'cont';
  }

  // بند 2.19.12: رقم الصفحة اللي بيحكم على «أول ورقة لطالب» لازم يكون رقم الصفحة
  // المفيدة، مش مكانها في الملف. الصفحة العملاقة اللي بتترفض مابتحتلش رقم 1.
  let usableOrd = -1;
  // ---------- بند 2.19.16: قراءة سريعة لكل الصفحات بالتوازي ----------
  // قبل كده كل صفحة كانت بتتطلب من العامل وتستنى (واحدة ورا التانية).
  // دلوقتي القراءة السريعة (فك + قص شريط + QR) بتتوزّع على كل العوامل مرة واحدة،
  // والمحاولات الغالية بتفضل في الـmain وقت الحاجة بس.
  // ملاحظة مهمة: القراءة السريعة بتدّي نفس الكود اللي المسار الكامل بيديه
  // (المسار الكامل بيبدأ بنفس القراءة السريعة)، فمفيش أي فرق في النتيجة.
  let preCancelled = false;
  if (wk && pageImages.length > 1) {
    let next = 0;
    // بند 2.19.18: شباك محدود بدل ما كل الصفحات تتبعت مرة واحدة — الشريط بيتحرك
    // مع كل صفحة بتخلص، والذاكرة مابتتفرضش على كل الملف مرة واحدة.
    let started = 0, completed = 0;
    const winSize = Math.max(2, wk.size * 2);
    const stopProbe = () => !!(opts.shouldStop && opts.shouldStop());
    const lane = async () => {
      while (!preCancelled) {
        const i = next++;
        if (i >= pageImages.length) return;
        const p = pageImages[i];
        if (p.missing || p.tooBig) continue;
        // بنستنى دور في الشباك
        while (!preCancelled && (started - completed) >= winSize) await new Promise(r => setTimeout(r, 5));
        if (preCancelled) return;
        if (stopProbe()) { preCancelled = true; return; }
        started++;
        const req = {
          cmd: 'page',
          src: p.src || null,
          buf: p.srcImg ? p.srcImg.buf : null,
          mime: p.srcImg ? p.srcImg.mime : null,
          extraBufs: (p.extraBufs || []).map(c => c.buf),
          cheapOnly: true,
          rawDest: rawDir ? rawPath(p.index) : null,
          quality: 88
        };
        // بند 2.19.17: مابنمرّرش البافر بالـtransfer هنا. قبل كده كان بيتبعت ملكية
        // البافر للعامل، فالنسخة اللي في الـmain بتتفضّى (detached)، ولو الصفحة
        // احتاجت المسار الكامل بعدين مكنش فيه أي بيانات تتبعت — الورقة كانت تروح
        // من غير كود. دلوقتي العامل بياخد نسخة، والأصل بيفضل معانا لحد ما نحسم.
        // بند 2.19.18: الإلغاء لازم يقطع الصفحة اللي بتتفك دلوقتي. قبل كده الـlane
        // كان بيستنى العامل يخلص (5.8 ثانية على صفحة كبيرة) قبل ما يشوف الإلغاء.
        let stopTimer = null;
        const stopped = new Promise((resolve) => {
          stopTimer = setInterval(() => { if (stopProbe()) resolve({ __stop: true }); }, 20);
        });
        let r = null;
        try { r = await Promise.race([wk.ask(req, []), stopped]); } catch (e) { r = null; }
        finally { if (stopTimer) clearInterval(stopTimer); }
        if (r && r.__stop) { preCancelled = true; completed++; return; }
        completed++;
        setProgress({ done: prog.done + 1 });      // الشريط بيتحرك صفحة بصفحة
        if (r && r.ok) {
          p.pre = r;
          p.workDone = true;
          p.rawDone = !!r.raw;
          p.code = r.code || '';
          p.hash = r.hash || '';
          p.ink = Number(r.ink) || 0;
          p.inkRot = Number(r.inkRot) || 0;
          p.inkFaint = Number(r.inkFaint) || 0;
          // الكود اتقرأ سريع → الصفحة مش محتاجة المسار الكامل → بنحرّر نسختنا
          // فورًا عشان الذاكرة تفضل زي الأول.
          if (p.code) {
            try { if (p.srcImg && typeof p.srcImg.release === 'function') p.srcImg.release(); } catch (e) {}
            p.srcImg = null;
          }
        } else {
          p.pre = { ok: false };
        }
      }
    };
    const lanes = [];
    for (let k = 0; k < wk.size; k++) lanes.push(lane());
    await Promise.all(lanes);
    if (preCancelled) { setProgress({ active: false, phase: 'cancelled' }); killAndClean(); return { ok: false, cancelled: true }; }
  }

  for (const p of pageImages) {
    const idx = p.index;
    // بند 2.19.6: (أ) بنسيب الـevent loop يتنفس صفحة بصفحة — شريط التقدم بيتحرك
    // فعلًا في الدفعات الكبيرة بدل ما يقف لحد ما الدفعة تخلص كلها.
    // (ب) وبنشوف طلب الإلغاء قبل كل صفحة — الإلغاء بيوقف الشغل بجد في السيرفر.
    if (opts.shouldStop && opts.shouldStop()) {
      setProgress({ active: false, phase: 'cancelled' });
      killAndClean();
      return { ok: false, cancelled: true };
    }
    await new Promise(r => setImmediate(r));
    // بند 2.19.12: العملاقة مش جزء من الورق — بتتشال من التصنيف والترقيم خالص،
    // وبتحسب في التقدم عشان الشريط يوصل لآخره، وبتتقال في التحذيرات بالمقاس.
    if (p.tooBig) {
      pages.push({ index: idx, code: null, kind: 'too-big' });
      setProgress({ done: prog.done + 1 });
      continue;
    }
    usableOrd++;
    // بند 2.19.7 (الذاكرة) + 2.19.9: بنفكّ صفحة واحدة بس في الدورة دي ونسيب الباقي على ما يجي دوره.
    // في وجود العامل: الصفحة كلها (فك + قراءة + هاش + حبر + نسخة خام) بتحصل هناك،
    // وبنقيس الإلغاء كل 20 مللي — لو المستخدم لغى بنقتل العامل فورًا من غير ما نستنى الصفحة.
    // بند 2.19.18: الصفحة اللي بعد حزمة «غير معروف» (ملصق تالف) ممكن تكون بداية ورقة
    // جديدة — بناخد لها المحاولات الكاملة زي أول ورقة، وإلا الـQR الصغير فيها ممكن
    // يتقري بالمصغّرة بس ويتوه.
    const expectSheetStart = !firstQrSeen || lastCodePage < 0 || (lastOpenOrd > lastCodePage) ||
      (sheetLen > 0 && ((usableOrd - lastCodePage) % sheetLen === 0));
    const cheapOnly = !expectSheetStart;
    if (!p.missing && p.workDone !== true) {
      if (wk) {
        const req = {
          cmd: 'page',
          src: p.src || null,
          buf: p.srcImg ? p.srcImg.buf : null,
          mime: p.srcImg ? p.srcImg.mime : null,
          extraBufs: (p.extraBufs || []).map(c => c.buf),
          cheapOnly: cheapOnly,
          rawDest: rawDir ? rawPath(p.index) : null,
          quality: 88
        };
        // بند 2.19.9 (ذاكرة): البافرز بتتبعت بالـtransferList — بتتنقل ملكيتها للعامل
        // بدل ما تتنسخ. الـmain مش محتاجها بعد كده (بيكتب النسخة الخام العامل نفسه).
        const transfer = [];
        for (const b of [req.buf].concat(req.extraBufs)) {
          if (b && b.byteOffset === 0 && b.byteLength === b.buffer.byteLength && b.buffer && !b.buffer.detached) transfer.push(b.buffer);
        }
        let stopTimer = null;
        const stopped = new Promise((resolve) => {
          stopTimer = setInterval(() => {
            if (opts.shouldStop && opts.shouldStop()) resolve({ __stop: true });
          }, 20);
        });
        let r;
        try { r = await Promise.race([wk.ask(req, transfer), stopped]); }
        finally { if (stopTimer) clearInterval(stopTimer); }
        if (r && r.__stop) { setProgress({ active: false, phase: 'cancelled' }); killAndClean(); return { ok: false, cancelled: true }; }
        p.workDone = true;
        if (!r || !r.ok) {
          p.missing = true;
          problems.push('صفحة ' + (idx + 1) + ': صورة الصفحة مش مقروءة — جرّب تصدّرها من البرنامج تاني');
        } else {
          p.code = r.code || '';
          p.hash = r.hash || '';
          p.ink = Number(r.ink) || 0;
          p.inkRot = Number(r.inkRot) || 0;
          p.inkFaint = Number(r.inkFaint) || 0;
          p.rawDone = !!r.raw;
        }
      } else {
        // مسار احتياطي (مفيش عامل): نفس الشغل في الـmain thread
        try { p.img = p.srcImg ? await Jimp.read(p.srcImg.buf) : await Jimp.read(p.src); }
        catch (e) { p.img = null; }
        if (!p.img) {
          p.missing = true;
          problems.push('صفحة ' + (idx + 1) + ': صورة الصفحة مش مقروءة — جرّب تصدّرها من البرنامج تاني');
        } else if (p.extraBufs && p.extraBufs.length) {
          p.extras = [];
          for (const c of p.extraBufs) { try { p.extras.push(await Jimp.read(c.buf)); } catch (e) { /* ignore */ } }
        }
      }
    }
    // الصفحة اتقريت سريع في المرحلة المتوازية: لو محتاجة المسار الكامل (نادر — ملصق
    // مش مقروء من النسخة المصغّرة) بنطلبه لوحده.
    if (wk && p.pre && p.pre.ok && !p.pre.code && !cheapOnly && !p.fullTried) {
      p.fullTried = true;
      // بند 2.19.17: المسار الكامل لازم ياخد بيانات الصفحة. قبل كده كان بيتبعت
      // buf:null وsrc:null، فالطلب كان مستحيل ينجح في دفعات الـPDF (مفيش مسار ملف).
      const req = {
        cmd: 'page',
        src: p.src || null,
        buf: p.srcImg ? p.srcImg.buf : null,
        mime: p.srcImg ? p.srcImg.mime : null,
        extraBufs: (p.extraBufs || []).map(c => c.buf),
        cheapOnly: false,
        rawDest: null,
        quality: 88
      };
      let rf = null;
      try { rf = await wk.ask(req, []); } catch (e) { rf = null; }
      if (rf && rf.ok) {
        p.ink = Number(rf.ink) || 0;
        p.inkRot = Number(rf.inkRot) || 0;
        p.inkFaint = Number(rf.inkFaint) || 0;
        if (rf.code) { p.code = rf.code; p.hash = rf.hash || p.hash; }
      }
    }
    const pageOk = wk ? !p.missing : !!p.img;
    if (!pageOk) {
      // صفحة مفيش فيها صورة (صفحة نص أو صيغة مش مدعومة) — بتتعامل زي صفحة من غير QR
      // بند 2.17.5 (ملاحظة أحمد): الصفحة اللي مش صورة أصلًا مالهاش مكان في قايمة «غير معروف»
      // لأن مفيش صورة تشوفها ولا كود تربطه — بتتقال في التحذيرات فوق بصيغة مفهومة.
      if (!firstQrSeen) {
        pages.push({ index: idx, code: null, kind: 'no-label-start' });
      } else if (current) {
        const k = attachToCurrent(idx);
        pages.push({ index: idx, code: current.code || null, kind: k === 'cont' ? 'cont-noimage' : k });
      } else {
        pages.push({ index: idx, code: null, kind: 'orphan' });
      }
      setProgress({ done: prog.done + 1 });   // بند 2.19.12: الشريط يوصل لآخره
      await writeRaw(p);
      continue;
    }

    // بند 2.17.5: الملصق في الملفات المولّدة بيبقى صورة صغيرة لوحده — بنقراها الأول
    // (أسرع وأدق)، وبعدها بنجرّب صورة الصفحة الكبيرة.
    // السرعة: صفحة الاستمرار (مش أول ورقة لطالب) مبتاخدش كل المحاولات الغالية —
    // الملصق مش المفروض يكون فيها، فبنقراها من النسخة المصغّرة بس.
    let code = '';
    let hash = '';
    if (wk) {
      code = p.code || '';
      hash = p.hash || '';
    } else {
      if (p.extras && p.extras.length) {
        for (const ex of p.extras) {
          code = tryDecode(ex, { cheapOnly: true, shouldStop: opts.shouldStop });
          if (code) break;
        }
      }
      if (!code) code = tryDecode(p.img, { cheapOnly, shouldStop: opts.shouldStop });
      hash = hashImg(p.img);
    }
    // بند 2.19.18: الصفحة اللي اتقريت في المرحلة المتوازية اتحسبت هناك خلاص
    if (!p.pre) setProgress({ done: prog.done + 1 });

    // بند 2.17.3 (ملاحظة أحمد): التكرار بيتحدد بـ(نفس كود الطالب + نفس رقم الصفحة)،
    // مش بتطابق الصورة. صفحتين فاضيتين متشابهين لطالبين مختلفين مش تكرار —
    // والصور المتشابهة بتتنبّه بس، مابتتشالش.
    if (hash && seenHashes.has(hash)) {
      const prev = seenHashes.get(hash);
      // بند 2.17.7 (ملاحظة أحمد): مابنأكدش إن الصورتين متطابقتين إلا لو الكودين موجودين
      // ونفس الطالب — لأن صفحة من غير ملصق ممكن تكون نفس صورة الصفحة السابقة وهي
      // ورقة تانية خالص. في الحالة دي بنقول الحقيقة بس: من غير ملصق ومحسوبة على اللي قبلها.
      const sameStudent = prev.code && code && prev.code === code;
      if (sameStudent) {
        problems.push('صفحة ' + (idx + 1) + ': نفس صورة صفحة ' + (prev.page + 1) + ' (نفس الطالب ' + code + ') — اتأكد إنها مش مصورة مرتين');
      } else if (!code) {
        problems.push('صفحة ' + (idx + 1) + ': الصفحة دي من غير كود QR — محسوبة على الطالب اللي قبلها');
      } else {
        problems.push('صفحة ' + (idx + 1) + ': الصورة زي صورة صفحة ' + (prev.page + 1) + ' (طالب تاني — محسوبة عادي)');
      }
      pages.push({ index: idx, code: code || prev.code, kind: 'similar-image' });
      seenHashes.set(hash, { code: code || prev.code, page: idx });
      // مابنكملش بـcontinue: الصفحة بتتحسب زي أي صفحة
    } else {
      seenHashes.set(hash, { code: code || null, page: idx });
    }

    if (code) {
      // بند 2.17.4 (سؤال أحمد): الملصق لازم يكون على أول صفحة في ورقة الطالب.
      // لو ظهر بعد صفحة أو أكتر، أو أول ملصق في الملف مش على أول صفحة،
      // مابنحسبهوش طالب جديد بصمت — يروح «غير معروف» بتحذير واضح.
      const isNewStudent = !groups.some(g => g.code === code);
      if (isNewStudent) {
        const gap = usableOrd - lastCodePage;              // 1 = الصفحة اللي بعد الملصق السابق
        // بند 2.19.18: لو فيه حزمة «غير معروف» بدأت بعد آخر ملصق (ورقة ملصقها تالف مثلًا)،
        // يبقى الـQR ده بداية ورقة جديدة — مش صفحة زيادة على ورقة قديمة.
        const boundary = lastOpenOrd > lastCodePage;
        const lateLabel = !boundary && (
          (lastCodePage < 0 && usableOrd > 0) ||
          (lastCodePage >= 0 && sheetLen > 0 && gap !== sheetLen) ||
          (lastCodePage >= 0 && sheetLen === 0 && gap > 1 && false));
        if (lateLabel) {
          pages.push({ index: idx, code, kind: 'label-not-first' });
          const u = {
            index: idx, code,
            reason: 'الصفحة مش أول صفحة لطالب جديد (الكود في صفحة ' + (idx + 1) + ' من الملف)',
            hint: 'الكود لازم يكون في أول صفحة لكل طالب. لو الكود صح، اكتبه في الخانة تحت واربط الصفحة.',
            img: p.img,
            extra: []
          };
          unknowns.push(u);
          problems.push('صفحة ' + (idx + 1) + ': الكود مش على أول صفحة — الكود ' + code + ' اتحول لقايمة «غير معروف»');
          current = { code, pages: [], unknown: true, entry: u };
          firstQrSeen = true;
          lastOpenOrd = usableOrd;          // بند 2.19.18: حزمة «غير معروف» = حد فاصل
          await writeRaw(p);
          continue;
        }
        if (lastCodePage >= 0 && sheetLen === 0 && gap > 0 && !boundary) sheetLen = gap;   // تعلمنا طول الورقة
        lastCodePage = usableOrd;
        lastOpenOrd = usableOrd;
      }
      const knownCode = !known.size || known.has(code);
      if (!knownCode) {
        pages.push({ index: idx, code, kind: 'unknown-code' });
        const u = {
          index: idx, code,
          reason: 'الكود «' + code + '» مش موجود في الطلاب',
          hint: 'اتأكد من الكود، أو أضف الطالب من تاب «البيانات» الأول وبعدين اربط الصفحة.',
          img: p.img,
          extra: []
        };
        unknowns.push(u);
        current = { code, pages: [], unknown: true, entry: u };
        firstQrSeen = true;
        lastOpenOrd = usableOrd;          // بند 2.19.18: كود مش في الطلاب = حزمة لوحده
        await writeRaw(p);
        continue;
      }
      const already = groups.find(g => g.code === code);
      if (already) {
        // نفس الطالب تاني → بديل، مش إضافة
        pages.push({ index: idx, code, kind: 'duplicate' });
        already.duplicates.push({ index: idx });
        problems.push('صفحة ' + (idx + 1) + ': كود ' + code + ' ظهر قبل كده — الملف ده بيتعامل كبديل ومش هيتضاعف');
        // الصفحات اللي بعد النسخة المكررة بتتحسب على النسخة الجديدة (البديل)، مش تروح ضايعة
        current = { code, pages: [], dupOf: already };
        await writeRaw(p);
        continue;
      }
      const g = { code, pages: [], duplicates: [] };
      g.pages.push({ index: idx });
      groups.push(g);
      current = g;
      firstQrSeen = true;
      pages.push({ index: idx, code, kind: 'start' });
      await writeRaw(p);
      continue;
    }

    // مفيش QR
    const ink = wk ? (Number(p.ink) || 0) : cornerHasInk(p.img);
    // بند 2.19.18: ركن الملصق لو الورقة مدوّرة 180° (يسار تحت) — لو فيه حبر يبقى
    // الورقة ملصقها مش في مكانه، وممنوع تتلزق بصمت بالطالب اللي قبلها.
    const inkRot = wk ? (Number(p.inkRot) || 0) : rotatedLabelInk(p.img);
    const inkFaint = wk ? (Number(p.inkFaint) || 0) : faintLabelInk(p.img);
    // في الركن حاجة مطبوعة بس مش مقروءة → غالبًا ملصق تالف (حتى لو أول صفحة)
    // أو ملصق باهت جدًا (بيبان بالحد الواسع 200 بس) — الاتنين «غير معروف» بتحذير،
    // مش صفحة زيادة للطالب اللي قبلها.
    if (ink > 0.12 || inkFaint > 0.25) {
      pages.push({ index: idx, code: null, kind: 'unreadable-label' });
      const u = {
        index: idx,
        reason: 'الكود موجود بس مش مقروء (الصورة مش واضحة)',
        hint: 'اكتب الكود اللي مطبوع على الورقة في الخانة تحت، أو صوّر/اطبع الصفحة تاني بجودة أعلى.',
        img: p.img,
        extra: []
      };
      unknowns.push(u);
      // الصفحات اللي بعدها بتتحسب على نفس الحزمة بدل ما تضيع
      current = { code: null, pages: [], unknown: true, entry: u };
      lastOpenOrd = usableOrd;            // بند 2.19.18: ورقة ملصقها تالف = حزمة لوحدها
      await writeRaw(p);
      continue;
    }
    // ملصق في الركن التاني (ورقة مدوّرة/مقلوبة) → «غير معروف» بتحذير واضح،
    // مش صفحة تانية للطالب اللي قبلها.
    // الحد 0.20: الملصق المدوّر بيدي ≈0.33، وأكثف كتابة عادية في نفس الركن
    // بتوصل ≈0.15 — فالفاصل ده بيمنع إن ورقة استمرار عادية تتحول «غير معروف» غلط.
    if (inkRot > 0.20) {
      pages.push({ index: idx, code: null, kind: 'label-rotated' });
      const u = {
        index: idx,
        reason: 'ملصق الصفحة مش في مكانه — الورقة شكلها مدوّرة أو مصوّرة مقلوبة',
        hint: 'لفّ الورقة للاتجاه الصح (الملصق في الركن اليمين فوق) وارفعها تاني، أو اكتب الكود اللي على الورقة في الخانة تحت واربطها.',
        img: p.img,
        extra: []
      };
      unknowns.push(u);
      problems.push('صفحة ' + (idx + 1) + ': ملصقها في الركن التاني (الورقة مدوّرة؟) — اتحولت لقايمة «غير معروف» بدل ما تتلزق بطالب تاني');
      current = { code: null, pages: [], unknown: true, entry: u };
      // بند 2.19.19: حزمة «غير معروف» = حد فاصل. من غير السطر ده، الورقة النظيفة اللي
      // بعدها بتحسب «الكود مش على أول صفحة» (المسافة بين الملصقات بقت مش قد طول الورقة)
      // وبتضيع من صاحبها. نفس اللي بيتعمل في فروع «غير معروف» التانية.
      lastOpenOrd = usableOrd;
      await writeRaw(p);
      continue;
    }
    // المكان ده المفروض يبقى أول ورقة لطالب جديد (طول الورقة معروف) وفيه مفيش ملصق
    // خالص → «غير معروف» بدل ما تتلزق بالطالب اللي قبله كصفحة زيادة.
    if (firstQrSeen && current && sheetLen > 0 && expectSheetStart) {
      pages.push({ index: idx, code: null, kind: 'missing-label' });
      const u = {
        index: idx,
        reason: 'الصفحة مفيهاش كود QR، والمفروض تكون أول ورقة لطالب جديد',
        hint: 'لو الورقة دي ظهر ورقة لطالب، صوّرها تاني بالملصق ظاهر، أو اكتب كودها في الخانة تحت واربطها. لو هي صفحة زيادة لنفس الطالب اللي قبلها، اربطها بيه من الخانة تحت.',
        img: p.img,
        extra: []
      };
      unknowns.push(u);
      problems.push('صفحة ' + (idx + 1) + ': من غير كود QR في مكان بداية ورقة جديدة — اتحولت لقايمة «غير معروف»');
      current = { code: null, pages: [], unknown: true, entry: u };
      lastOpenOrd = usableOrd;   // بند 2.19.19: نفس السبب — حزمة «غير معروف» = حد فاصل
      await writeRaw(p);
      continue;
    }
    // بند 2.19.18: لو فيه حزمة مفتوحة (ورقة ملصقها تالف مثلًا)، الصفحة اللي بعدها
    // بتحسب عليها — حتى لو لسه مفيش QR اتقرا في الدفعة. قبل كده كانت بتتفتح لها
    // حزمة «غير معروف» تانية لوحدها، فورقة تالفة من صفحتين كانت تتحول لمدخلين.
    if (!firstQrSeen && !current) {
      pages.push({ index: idx, code: null, kind: 'no-label-start' });
      unknowns.push({
        index: idx,
        reason: 'الصفحة مفيهاش كود QR',
        hint: 'لو الورق مطبوع من البرنامج، كود الـQR بيبقى في الركن العلوي. لو الصفحة مش من البرنامج، اربطها بكود الطالب من الخانة تحت.',
        img: p.img
      });
      await writeRaw(p);
      continue;
    }
    if (!current) {
      pages.push({ index: idx, code: null, kind: 'orphan' });
      unknowns.push({
        index: idx,
        reason: 'الصفحة مفيهاش كود QR، ومفيش طالب قبلها في الملف',
        hint: 'اربطها بكود الطالب اللي في الصورة من الخانة تحت.',
        img: p.img
      });
      await writeRaw(p);
      continue;
    }
    const kind = attachToCurrent(idx);
    pages.push({ index: idx, code: current.code || null, kind });
    await writeRaw(p);
  }

  // 3) نحفظ صفحات كل طالب بالترتيب
  if (outDir) {
    const filesTotal = groups.reduce((a, g) => a + g.pages.length, 0) +
      groups.reduce((a, g) => a + g.duplicates.length + (g.dupExtra || []).length, 0) +
      unknowns.reduce((a, u) => a + 1 + (u.extra || []).length, 0);
    setProgress({ phase: 'save', done: 0, total: filesTotal });
    for (const g of groups) {
      g.files = [];
      for (let i = 0; i < g.pages.length; i++) {
        // بند 2.19.6: الإلغاء بيوقف الحفظ كمان، مش القراية بس
        if (opts.shouldStop && opts.shouldStop()) {
          setProgress({ active: false, phase: 'cancelled' });
      killAndClean();
          return { ok: false, cancelled: true };
        }
        await new Promise(r => setImmediate(r));   // بند 2.19.15: تنازل عشان طلب الإلغاء يتنفّذ
        if (opts.shouldStop && opts.shouldStop()) {
          setProgress({ active: false, phase: 'cancelled' });
          killAndClean();
          return { ok: false, cancelled: true };
        }
        const p = pageImages[g.pages[i].index];
        if (!p || p.missing) continue;
        const safe = String(g.code).replace(/[^\w\u0600-\u06FF\-.]/g, '_');
        const name = g.pages.length > 1 ? safe + '__p' + (i + 1) + '.jpg' : safe + '.jpg';
        const full = path.join(outDir, name);
        if (copyRaw(p.index, full)) {
          g.files.push(name);
          g.pages[i].file = name;
        }
        setProgress({ done: prog.done + 1 });
      }
    }
    // صفحات البديل (نفس الكود ظهر تاني) بتتحفظ لوحدها عشان الاستبدال ياخد الجديدة مش القديمة
    for (const g of groups) {
      g.dupFiles = [];
      let k = 0;
      const dupIdx = g.duplicates.map(d => d.index).concat(g.dupExtra || []).sort((a, b) => a - b);
      for (const idx of dupIdx) {
        await new Promise(r => setImmediate(r));   // بند 2.19.15
        if (opts.shouldStop && opts.shouldStop()) {
          setProgress({ active: false, phase: 'cancelled' });
          killAndClean();
          return { ok: false, cancelled: true };
        }
        const pg = pageImages[idx];
        if (!pg || pg.missing) continue;
        const safe = String(g.code).replace(/[^\w\u0600-\u06FF\-.]/g, '_');
        const name = safe + '__new_p' + (k + 1) + '.jpg';
        if (copyRaw(pg.index, path.join(outDir, name))) {
          g.dupFiles.push(name);
          k++;
        }
        setProgress({ done: prog.done + 1 });
      }
    }
    for (const u of unknowns) {
      await new Promise(r => setImmediate(r));     // بند 2.19.15
      if (opts.shouldStop && opts.shouldStop()) {
        setProgress({ active: false, phase: 'cancelled' });
        killAndClean();
        return { ok: false, cancelled: true };
      }
      const p = pageImages[u.index];
      const base = 'غير-معروف__p' + (u.index + 1);
      if (p && !p.missing) {
        const name = base + '.jpg';
        if (copyRaw(u.index, path.join(outDir, name))) u.file = name;
      }
      setProgress({ done: prog.done + 1 });
      // الصفحات الإضافية اللي بعد «غير معروف» بتتحفظ معاها في نفس الحزمة
      u.extraFiles = [];
      const ex = (u.extra || []).slice().sort((a, b) => a - b);
      for (let k = 0; k < ex.length; k++) {
        const ep = pageImages[ex[k]];
        if (!ep || ep.missing) continue;
        const name = base + '__x' + (k + 1) + '.jpg';
        if (copyRaw(ex[k], path.join(outDir, name))) u.extraFiles.push(name);
        setProgress({ done: prog.done + 1 });
      }
      delete u.img;
    }
  }
  for (const u of unknowns) {
    delete u.img;
    // فهارس الصفحات في الحزمة (من الصفر زي pages) — السيرفر بيحوّلها لأرقام صفحات
    u.pages = [u.index].concat(u.extra || []).sort((a, b) => a - b);
  }

  closeWorker();
  if (rawDir) { try { fs.rmSync(rawDir, { recursive: true, force: true }); } catch (e) {} rawDir = null; }
  setProgress({ active: false, phase: 'done' });
  return {
    ok: true,
    pages,
    groups: groups.map(g => ({ code: g.code, pages: g.pages, files: g.files || [], duplicates: g.duplicates, dupFiles: g.dupFiles || [] })),
    unknowns,
    problems,
    stats: {
      // بند 2.19.12: الصفحات المرفوضة (كبيرة جدًا) مش بتتحسب صفحات للطالب ولا في الإحصاء
      pages: pageImages.filter(p => !p.tooBig).length,
      skipped: pageImages.filter(p => p.tooBig).length,
      students: groups.length,
      attached: pages.filter(x => x.kind === 'cont').length,
      unknown: unknowns.length,
      unknownPages: unknowns.reduce((a, u) => a + (u.pages ? u.pages.length : 1), 0),
      duplicates: pages.filter(x => x.kind === 'duplicate').length
    }
  };
}

module.exports = { scanBatch, tryDecode, cornerHasInk, cornerInk, rotatedLabelInk, faintLabelInk, bandInk, normCode, progressState, hashImg, imageDims, tooBigMessage, pageTooBig, MAX_PIXELS_JPEG, MAX_PIXELS_PNG, scanWorkerCount, workerCapTotal, SCAN_MEM };

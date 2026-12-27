const express = require('express');
const multer = require('multer');
const { codeKey } = require('./lib/safename');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./lib/store');
const { parseFile, buildGuardians } = require('./lib/data');
const { normalize, explain, pretty, toLatinDigits } = require('./lib/phone');

// أرقام عربي-هندي/فارسي (٧ / ۷) بتتحوّل قبل أي قراءة رقمية: «٧» كانت Number() بترجّعها
// NaN، فالإعداد كان بيرجع للقيمة الافتراضية في صمت (فاصل «٧» كان بيتحفظ 3).
function numv(v) {
  if (v === undefined || v === null) return NaN;
  const t = typeof v === 'string' ? toLatinDigits(v).trim() : v;
  return Number(t);
}
const { getSession, allSessions, autoRestore } = require('./lib/sessions');
const { engine, buildStatus, imageMap, imageAmbiguous, imageFiles, resolveAssign, autoAssignGuardians, clearLogKeepToday, isIgnored, assignInfo, sentTodayBySender, codesState } = require('./lib/engine');
const imageops = require('./lib/imageops');
const replies = require('./lib/replies');
const proxyLib = require('./lib/proxy');
const examcopy = require('./lib/examcopy');
const { arError } = require('./lib/errors');
const filecheck = require('./lib/filecheck');
const pageink = require('./lib/pageink');
const { PDFDocument: PDFLibDocument } = require('pdf-lib');
const { prepare, extractPdfImages, isPdf } = require('./lib/images');
const labelsPdf = require('./lib/labels');
const labelsHtml = require('./lib/labelsHtml');
const pdfprint = require('./lib/pdfprint');
const scanner = require('./lib/scanner');
const { buildReport } = require('./lib/report');
const { buildReportPdf } = require('./lib/reportPdf');
const qr = require('./lib/qr');
const jidmap = require('./lib/jidmap');
const keepawake = require('./lib/keepawake');
const { getVersionInfo } = require('./lib/sessions');
const grading = require('./lib/grading');
const gradingPkg = require('./lib/grading-package');
const gradingImport = require('./lib/grading-import');
const gradingExport = require('./lib/grading-export');
const answerSheet = require('./lib/answersheet');
const markDetect = require('./lib/markdetect');
const databackup = require('./lib/databackup');
const safety = require('./lib/safety');
const { localGuard } = require('./lib/localguard');
const guard = require('./lib/guard');

store.ensureDirs();
const app = express();
const PORT = Number(process.env.PORT || 3210);
app.use(localGuard(PORT));   // لازم يفضل أول حاجة قبل أي مسار

// بند 2.19.20: مجلدات البيانات بتتأكد قبل أي طلب — مش الرفع بس.
// التقرير (data\exports) والملصقات (data\prepared) وأي حاجة بتقرا من مجلد بيانات
// كانت بتفشل بـ500 لو المجلد اتمسح والسيرفر شغال. دلوقتي المجلد بيرجع لوحده.
function ensureDataDirs(req, res, next) {
  try { store.ensureDirs(); } catch (e) { /* لو فشل، رسالة الخطأ العربية بتطلع من معالج الأخطاء */ }
  next();
}
app.use(ensureDataDirs);
app.use((req, res, next) => {
  const setJson = res.json.bind(res);
  res.json = (body) => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); return setJson(body); };
  next();
});
// سجل التشغيل: كل رسالة عربية واضحة هنا وفي data\last-start.log (بند 2.19.3)
const startlog = require('./lib/startlog');
const APP_VERSION = (() => { try { return String(require('./package.json').version || ''); } catch (e) { return ''; } })();
const START_AT = Date.now();
startlog.write('السيرفر بيبدأ — إصدار ' + (APP_VERSION || '؟') + ' — البورت ' + PORT + ' — node ' + process.version);
const UPLOADS = store.dataDir('uploads');
const IMAGES = store.dataDir('images');

// حدود حجم الرفع — بتتقال بالعربي في رسالة الخطأ (بند: الملفات الضخمة)
const UP_MAX = 80 * 1024 * 1024;    // الصور / ملف البيانات / مسح الورق
const EXAM_MAX = 60 * 1024 * 1024;  // ملف الامتحان PDF
const JSON_MAX = 5 * 1024 * 1024;   // بيانات JSON

app.use(express.json({ limit: JSON_MAX }));

// ---------- فحص الجاهزية (بند 2.19.3) ----------
// المشغّل (app\launch.js) بيسأل المسار ده كل نص ثانية، ومابيفتحش نافذة البرنامج غير
// لما يرد 200 — عشان مايطلعش ERR_CONNECTION_REFUSED أبدًا.
app.get('/api/ping', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    app: 'zaka-school-sender',
    version: APP_VERSION,
    port: PORT,
    pid: process.pid,
    readyFor: Math.round((Date.now() - START_AT) / 1000)
  });
});

// ---------- أيقونة البرنامج (بند 2.19.1) ----------
// الأيقونة اللي في فولدر icon هي نفسها أيقونة الاختصار، وبتتقدّم للمتصفح كـfavicon
// عشان تبان في تاب المتصفح وفي شريط المهام (وضع التطبيق).
// متسجّلة هنا قبل بوابة الدخول، والرد بيخلص من هنا — فالبوابة مش بتشتغل عليها
// وصفحة الدخول كمان بتاخد نفس الأيقونة من غير ما تحتاج تعديل.
const ICON_FILE = path.join(__dirname, '..', 'icon', 'Zaka.ico');
app.get(['/favicon.ico', '/icon/zaka.ico'], (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('image/x-icon');
  res.sendFile(ICON_FILE, (err) => { if (err && !res.headersSent) res.status(204).end(); });
});


// بند 2.17.4 (طلب أحمد): أي خطأ بيتحوّل لرسالة عربية مفهومة + كود تقني منفصل للوج
// مفيش e.message خام بيوصل للواجهة.

// ---------- كلمة مرور البرنامج (بند 18) ----------
// اختيارية: لو مفيش كلمة مرور محفوظة، كل حاجة زي ما هي بالظبط
function cookieVal(req, name) {
  const raw = String((req.headers && req.headers.cookie) || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return part.slice(i + 1).trim(); }
    }
  }
  return '';
}

// بند 2.17.1: ملفات الواجهة ماتتحفظش في كاش المتصفح — أي تحديث بيظهر فورًا
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  lastModified: false,
  setHeaders: (res, filePath) => {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

const up = multer({ dest: UPLOADS, limits: { fileSize: UP_MAX, files: 5000 } });

// بيعلّم الطلب بالحد الأقصى بتاعه، عشان رسالة الخطأ تقول الحجم والحد بالظبط
function uploadLimit(bytes) {
  return (req, res, next) => { req.zakaUploadLimit = bytes; next(); };
}

// بند 2.19.19: مجلدات الرفع بتتأكد قبل كل رفع، مش وقت التشغيل بس.
// multer بيعمل مجلد الوجهة مرة واحدة وقت تشغيل السيرفر؛ لو المجلد اتمسح بعد كده
// (أو data اتنقل/اتنضف) الرفع كان بيرجع 500 «الملف أو الفولدر مش موجود».
function ensureUploadDirs(req, res, next) {
  try { store.ensureDirs(); } catch (e) { /* لو فشل، رسالة الخطأ العربية بتطلع من معالج الأخطاء */ }
  next();
}

// ---------- الصور القديمة (بند 13) ----------
function oldImagesDir() { return path.join(IMAGES, '_قديم'); }

function countOldImages() {
  try { return fs.readdirSync(oldImagesDir()).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).length; }
  catch (e) { return 0; }
}

// بيبعد الصور اللي مالهاش طالب في القايمة الحالية عن مجلد الصور (بتتنقل لمجلد "قديم"، مش بتتمسح)
function quarantineStaleImages() {
  const moved = [];
  if (!store.students().length) return moved;
  const mapped = new Set(Array.from(imageMap().values()));
  // ملفات فيها أكتر من كود مش «يتيمة» — محتاجة تسمية من أحمد، فمابنقلهاش لوحدنا
  const ambiguous = new Set(imageAmbiguous().map(a => a.file));
  let files = [];
  try { files = fs.readdirSync(IMAGES).filter(f => /\.(jpe?g|png|webp)$/i.test(f)); } catch (e) { return moved; }
  for (const f of files) {
    if (mapped.has(f)) continue;
    if (ambiguous.has(f)) continue;
    try {
      fs.mkdirSync(oldImagesDir(), { recursive: true });
      fs.renameSync(path.join(IMAGES, f), path.join(oldImagesDir(), f));
      moved.push(f);
    } catch (e) { /* ملف مفتوح في برنامج تاني؟ نسيبه */ }
  }
  // النسخ "المجهزة" القديمة (البرنامج بيعملها لوحده من الصور) بتتمسح عادي
  try {
    const prep = path.join(store.DATA, 'prepared');
    const codes = new Set(store.students().map(s => s.code));
    for (const f of fs.readdirSync(prep)) {
      const base = f.replace(/\.[^.]+$/, '');
      if (!codes.has(base)) { try { fs.unlinkSync(path.join(prep, f)); } catch (e) {} }
    }
  } catch (e) {}
  return moved;
}

function restoreOldImages() {
  let n = 0;
  try {
    const dir = oldImagesDir();
    for (const f of fs.readdirSync(dir)) {
      const src = path.join(dir, f);
      const dst = path.join(IMAGES, f);
      if (fs.existsSync(dst)) continue;
      try { fs.renameSync(src, dst); n++; } catch (e) {}
    }
  } catch (e) {}
  return n;
}

// ---------- الحالة العامة ----------
app.get('/api/state', (req, res) => {
  const cfg = store.config();
  const st = buildStatus();
  res.json({
    config: cfg,
    // بند 2.18: تحذيرات تلف ملفات البيانات (لو حصل) — بتظهر في الشاشة
    dataWarnings: (typeof store.dataWarnings === 'function' ? store.dataWarnings() : []),
    status: st,
    senders: cfg.senders.map(s => {
      const sess = getSession(s);
      return Object.assign({}, s, { live: sess.snapshot() });
    }),
    counts: {
      students: st.students,
      guardians: st.guardians,
      images: imageMap().size,
      replied: st.repliedGuardians || 0,
      welcomed: Object.keys(store.welcomedPhones ? store.welcomedPhones() : store.welcomed()).length,
      notReplied: st.notReplied || 0,
      ignored: st.ignored || 0,
      missingSender: Object.keys((assignInfo() || {}).missing || {}).length,
      welcomeDue: st.welcomeDue || 0,
      jidmap: jidmap.stats ? jidmap.stats().total : 0,
      oldImages: countOldImages()
    },
    keepAwake: keepawake.status(),
    waVersion: getVersionInfo(),
    auth: { enabled: false },
    version: APP_VERSION
  });
});

app.post('/api/config', (req, res) => {
  const cfg = store.config();
  const b = req.body || {};
  const wasTestMode = !!cfg.testMode;
  let clearedTest = 0;
  let warning = '';
  const notes = [];   // أي قيمة اتعدلت أو خطر، المستخدم لازم يعرف
  if (b.delays) {
    const min = numv(b.delays.min) || 40, max = numv(b.delays.max) || 90;
    // أقل فاصل 40 ثانية إجباري (حماية من الحظر) — أي قيمة أقل بتترفع لـ40 وبتتقال للمستخدم
    cfg.delays.min = Math.max(40, min);
    cfg.delays.max = Math.max(cfg.delays.min, max);
    if (min < 40) notes.push('أقل فاصل مسموح 40 ثانية (حماية من الحظر) — اتحفظ 40 بدل ' + min);
    if (max < cfg.delays.min) notes.push('أكبر فاصل كان أقل من أقل فاصل — اتحفظ ' + cfg.delays.max + ' ثانية');
  }
  // الفاصل بين صور نفس الرقم — افتراضي 3 ثواني، أقل حاجة ثانيتين، وأقصى 10
  if (b.sameNumberGap !== undefined) {
    const g = numv(b.sameNumberGap);
    cfg.sameNumberGap = Number.isFinite(g) ? Math.max(2, Math.min(10, g)) : 3;
    if (g < 2) notes.push('أقل فاصل بين الصور ثانيتين');
  }
  if (b.parentDayMax !== undefined) cfg.parentDayMax = Math.min(50, Math.max(1, Math.round(numv(b.parentDayMax)) || 15));
  if (b.hoursOn !== undefined) cfg.hoursOn = !!b.hoursOn;
  for (const k of ['hourFrom', 'hourTo']) if (b[k] !== undefined && Number.isFinite(Number(b[k]))) cfg[k] = Math.min(24, Math.max(0, Math.round(Number(b[k]))));
  if (cfg.hoursOn && cfg.hourFrom === cfg.hourTo) notes.push('ساعة البداية زي النهاية — يعني مفيش مواعيد، والإرسال هيشتغل طول اليوم');
  if (b.warmup !== undefined) cfg.warmup = !!b.warmup;
  if (b.sendMissingText !== undefined) cfg.sendMissingText = !!b.sendMissingText;
  if (b.restEvery !== undefined) cfg.restEvery = Math.min(200, Math.max(0, Math.round(numv(b.restEvery)) || 0));
  if (b.restMinutes !== undefined) cfg.restMinutes = Math.min(240, Math.max(0, numv(b.restMinutes) || 0));
  if (b.dailyCap !== undefined) {
    const cap = Math.floor(numv(b.dailyCap));
    if (cap > 200) notes.push('أقصى حد يومي للرقم 200');
    if (cap >= 1) cfg.dailyCap = Math.min(200, cap);
    else notes.push('الحد اليومي لازم يبقى 1 أو أكتر — فضل ' + cfg.dailyCap);
  }
  // تجاوز الحد اليومي: قرار يدوي بيشتغل للجولة الجاية مرة واحدة وبعدها بيرجع مقفول
  if (b.ignoreDailyCap !== undefined) cfg.ignoreDailyCap = !!b.ignoreDailyCap;
  if (b.countryCode) cfg.countryCode = String(b.countryCode).replace(/\D/g, '') || '20';
  const lockTest = engine.running && ((b.testMode !== undefined && !!b.testMode !== !!cfg.testMode)
    || (b.testNumber !== undefined && explain(b.testNumber, cfg.countryCode).number !== String(cfg.testNumber || '')));
  if (lockTest) notes.push('الإرسال شغال — أوقفه الأول قبل ما تغيّر الوضع التجريبي أو رقمه');
  if (b.testMode !== undefined && !lockTest) cfg.testMode = !!b.testMode;
  if (b.testNumber !== undefined && !lockTest) {
    const ex = explain(b.testNumber, cfg.countryCode);
    const raw = String(b.testNumber || '').trim();
    if (!ex.ok && raw) {
      // مانلغيش حفظ باقي الإعدادات بسبب رقم تجربة غلط
      warning = 'رقم التجربة غير صحيح (' + ex.reason + ') — باقي الإعدادات اتحفظت';
    } else {
      cfg.testNumber = ex.number;
    }
  }
  if (b.stampCode !== undefined) cfg.stampCode = !!b.stampCode;
  if (b.concurrency !== undefined) cfg.concurrency = Math.min(10, Math.max(1, numv(b.concurrency) || 1));
  if (b.startSpreadMin !== undefined) cfg.startSpreadMin = Math.min(15, Math.max(0, numv(b.startSpreadMin) || 0));
  if (b.combineAll !== undefined) cfg.combineAll = !!b.combineAll;
  // مقاسات طباعة الملصقات (مم) — بتتظبط على المدى المسموح وبتتحفظ
  if (b.labelPrint && typeof b.labelPrint === 'object') {
    const cur = Object.assign({ labelW: 65, labelH: 46, qrMm: 30, pageMargin: 8, gap: 2 }, cfg.labelPrint || {});
    const lp = b.labelPrint;
    const num = (v, d, lo, hi) => {
      const n = numv(v);
      if (!isFinite(n) || n <= 0) return d;
      return Math.min(hi, Math.max(lo, n));
    };
    if (lp.labelW !== undefined) cur.labelW = num(lp.labelW, cur.labelW, 30, 120);
    if (lp.labelH !== undefined) cur.labelH = num(lp.labelH, cur.labelH, 18, 100);
    if (lp.qrMm !== undefined) cur.qrMm = num(lp.qrMm, cur.qrMm, 25, 60);
    if (lp.pageMargin !== undefined) cur.pageMargin = num(lp.pageMargin, cur.pageMargin, 4, 30);
    if (lp.gap !== undefined) cur.gap = num(lp.gap, cur.gap, 0, 10);
    cfg.labelPrint = cur;
  }
  if (b.assignMode !== undefined) cfg.assignMode = b.assignMode === 'group' ? 'group' : 'phone';
  if (b.scope !== undefined) {
    const keys = Array.isArray(b.scope && b.scope.keys) ? b.scope.keys.filter(k => typeof k === 'string') : [];
    cfg.scope = { keys };
  }
  if (b.welcome !== undefined) {
    cfg.welcome = cfg.welcome || {};
    if (b.welcome && b.welcome.enabled !== undefined) cfg.welcome.enabled = !!b.welcome.enabled;
    if (b.welcome && b.welcome.text !== undefined) cfg.welcome.text = String(b.welcome.text).slice(0, 3000);
    // بند 2.12-1: قايمة صياغات الترحيب (إضافة/حذف/تعديل من الواجهة)
    if (b.welcome && Array.isArray(b.welcome.variants)) {
      const list = b.welcome.variants
        .map(x => String(x == null ? '' : x).slice(0, 3000))
        .filter(x => x.trim())
        .slice(0, 15);
      if (list.length) {
        cfg.welcome.variants = list;
        cfg.welcome.text = list[0];
      }
    }
  }
  // بند 2.12-1: قايمة صياغات نص الصورة
  if (Array.isArray(b.captions)) {
    const list = b.captions
      .map(x => String(x == null ? '' : x).slice(0, 600))
      .filter(x => x.trim())
      .slice(0, 15);
    if (list.length) cfg.captions = list;
  }
  if (b.missingImageText !== undefined) cfg.missingImageText = String(b.missingImageText).slice(0, 1500);
  if (b.keepAwake !== undefined) cfg.keepAwake = !!b.keepAwake;
  if (b.testLimit !== undefined) cfg.testLimit = Math.min(200, Math.max(1, numv(b.testLimit) || 1));
  if (b.welcomeRepeat !== undefined) {
    cfg.welcome = cfg.welcome || {};
    const cur = cfg.welcome.repeat || { enabled: true, days: 4 };
    if (b.welcomeRepeat.enabled !== undefined) cur.enabled = !!b.welcomeRepeat.enabled;
    if (b.welcomeRepeat.days !== undefined) cur.days = Math.min(30, Math.max(1, numv(b.welcomeRepeat.days) || 4));
    cfg.welcome.repeat = cur;
  }
  store.saveConfig(cfg);
  if (b.keepAwake !== undefined) {
    try { if (cfg.keepAwake) keepawake.start(); else keepawake.stop(); } catch (e) {}
  }
  // لما وضع التجربة يتقفل: نشيل سطور التجربة من السجل عشان ماتحسبش "تم الإرسال"
  if (wasTestMode && !cfg.testMode) clearedTest = store.hideTestLines();
  warning = [warning, ...notes].filter(Boolean).join(' · ');
  res.json({ ok: true, config: cfg, clearedTest, warning: warning || undefined });
});

// ---------- الأرقام ----------
app.post('/api/senders', (req, res) => {
  const cfg = store.config();
  const b = req.body || {};
  const ex = explain(b.number, cfg.countryCode);
  if (!ex.ok) return res.status(400).json({ error: 'رقم غير صحيح: ' + ex.reason });
  const number = ex.number;
  if (cfg.senders.some(s => s.number === number)) return res.status(400).json({ error: 'الرقم مضاف بالفعل' });
  const id = 'n' + (Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
  cfg.senders.push({ id, number, name: b.name || ('رقم ' + (cfg.senders.length + 1)), dailyCap: cfg.dailyCap, active: true });
  store.saveConfig(cfg);
  res.json({ ok: true });
});

app.post('/api/senders/:id/update', async (req, res) => {
  const cfg = store.config();
  const s = cfg.senders.find(x => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'مش موجود' });
  const b = req.body || {};
  const wasActive = s.active !== false;
  if (b.name !== undefined) s.name = b.name;
  if (b.dailyCap !== undefined) s.dailyCap = Math.min(200, Math.max(1, Math.floor(Number(b.dailyCap)) || 50));
  if (b.active !== undefined) s.active = !!b.active;
  // بند 2.13: بروكسي اختياري للرقم (فاضي = اتصال مباشر)
  if (b.proxy !== undefined) {
    const chk = proxyLib.parseProxy(b.proxy);
    if (!chk.ok) return res.status(400).json({ error: chk.error });
    s.proxy = chk.empty ? '' : chk.url;
  }
  store.saveConfig(cfg);
  // تعطيل الرقم = نقفل اتصاله ونمنع أي إعادة ربط تلقائي (كان بيفضل يعيد الاتصال لوحده
  // لو الاتصال وقع). التشغيل تاني بيرجّعه يتصل من غير ما يحتاج ربط جديد.
  if (b.active !== undefined) {
    try {
      const sess = getSession(s);
      if (s.active === false) {
        sess.disconnect();
        sess.lastStopReason = 'الرقم معطّل — الاتصال اتقفل';
      } else if (!wasActive && sess.status !== 'connected') {
        await sess.connect();
      }
    } catch (e) {}
  }
  res.json({ ok: true, proxy: s.proxy || '' });
});

// بند 2.13: زرار «اختبار اتصال» — بيعدّي طلب حقيقي من البروكسي ويقول النتيجة والسبب
app.post('/api/proxy/test', async (req, res) => {
  const b = req.body || {};
  try {
    const r = await proxyLib.testProxy(b.url || b.proxy || '', b.timeoutMs);
    res.json(r);
  } catch (e) {
    res.json({ ok: false, error: String((e && e.message) || e) });
  }
});

app.post('/api/senders/:id/delete', async (req, res) => {
  const cfg = store.config();
  const s = cfg.senders.find(x => x.id === req.params.id);
  if (s) {
    try { await getSession(s).logout(); } catch (e) {}
    cfg.senders = cfg.senders.filter(x => x.id !== req.params.id);
    store.saveConfig(cfg);
  }
  res.json({ ok: true });
});

app.post('/api/senders/:id/connect', async (req, res) => {
  const cfg = store.config();
  const s = cfg.senders.find(x => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'مش موجود' });
  try {
    const sess = getSession(s);
    await sess.connect();
    res.json({ ok: true, status: sess.status });
  } catch (e) {
    const ar = arError(e, 'حصل خطأ غير متوقع في البرنامج'); res.status(500).json({ error: ar.error, code: ar.code });
  }
});

app.post('/api/senders/:id/logout', async (req, res) => {
  const cfg = store.config();
  const s = cfg.senders.find(x => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'مش موجود' });
  try { await getSession(s).logout(); } catch (e) {}
  res.json({ ok: true });
});

app.get('/api/senders/live', (req, res) => {
  const cfg = store.config();
  res.json({
    senders: cfg.senders.map(s => {
      const sess = getSession(s);
      return Object.assign({ id: s.id, number: s.number, name: s.name }, sess.snapshot());
    }),
    engine: engine.publicState()
  });
});

// ---------- البيانات ----------
app.post('/api/import', uploadLimit(UP_MAX), ensureUploadDirs, up.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'مفيش ملف' });
  const cfg = store.config();
  try {
    const { students, report } = parseFile(req.file.path, cfg.countryCode);
    if (report.duplicates) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return res.status(400).json({
        error: 'فيه ' + report.duplicates + ' كود مكرر — صلّحهم في الملف وارفع تاني. الأكواد: ' +
          report.duplicateCodes.map(d => d.code + ' (صف ' + d.row + ')').join(' , '),
        report
      });
    }
    if (!students.length) return res.status(400).json({ error: 'مفيش صفوف مقروءة في الملف. اتأكد إن فيه عمود اسم وعمود رقم.' });

    // بند 2.16-5: الاستيراد بقى له وضعين، وقبل أي مسح بنقول الأرقام بالظبط.
    const mode = String((req.query && req.query.mode) || (req.body && req.body.mode) || 'merge').toLowerCase();
    const dry = String((req.query && req.query.dry) || (req.body && req.body.dry) || '') === '1';
    const current = store.students();
    if (mode !== 'replace') {
      const have = new Map(current.map(x => [codeKey(x.code), String(x.code)]));
      const twins = students.filter(x => have.has(codeKey(x.code)) && have.get(codeKey(x.code)) !== x.code);
      if (twins.length) {
        try { fs.unlinkSync(req.file.path); } catch (e) {}
        return res.status(400).json({ error: 'أكواد في الملف شبه أكواد موجودة والفرق حروف كبيرة وصغيرة بس: ' + twins.slice(0, 10).map(x => x.code + ' / ' + have.get(codeKey(x.code))).join('، ') + ' — وحّدهم وارفع تاني' });
      }
    }
    const inCodes = new Set(students.map(x => x.code));
    const curCodes = new Set(current.map(x => x.code));
    const willDelete = current.filter(x => !inCodes.has(x.code)).length;
    const willAdd = students.filter(x => !curCodes.has(x.code)).length;
    const willUpdate = students.length - willAdd;
    const preview = {
      inFile: students.length,
      current: current.length,
      willAdd,
      willUpdate,
      willDelete: mode === 'replace' ? willDelete : 0,
      willDeleteManual: mode === 'replace' ? current.filter(x => !inCodes.has(x.code) && x.manual).length : 0,
      manualCount: current.filter(x => x.manual).length,
      deleteIfReplace: willDelete,
      mode
    };
    if (dry) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return res.json({ preview, report });
    }
    // (بند 13) الاستيراد مابقاش يمسح شغل اليوم اللي فات:
    // التوزيع اليدوي والتثبيت والغياب ورسايل الترحيب بتفضل للطلاب اللي لسه موجودين
    databackup.before('import');
    const before = { doc: store.assignDoc(), att: store.get('attendance', {}) };
    if (mode === 'replace') {
      store.saveStudents(students);
    } else {
      // إضافة/تحديث بس: الطلاب الموجودين بيتحدّثوا، والجديد بيتضاف، ومحدش بيتمسح
      const byCode = new Map(current.map(x => [x.code, x]));
      for (const st of students) byCode.set(st.code, Object.assign({}, byCode.get(st.code) || {}, st));
      store.saveStudents(Array.from(byCode.values()));
    }
    const keptStudents = store.students();
    const finalCodes = new Set(keptStudents.map(x => x.code));

    // في وضع «إضافة/تحديث بس» القايمة الفعّالة هي كل الطلاب (القدام + الجداد)
    const effective = mode === 'replace' ? students : keptStudents;
    const newCodes = new Set(effective.map(s => s.code));
    const newKeys = new Set(effective.map(s => s.grade + '||' + s.group));
    const newGrades = new Set(effective.map(s => s.grade).filter(Boolean));
    const keepPhones = new Set(buildGuardians(effective).map(g => g.phone));

    // (بند 11 في تقرير 2.3) التثبيت بيفضل محفوظ حتى لو ولي الأمر غاب عن الملف،
    // عشان لو رجع في ملف بعد كده يرجع على نفس الرقم اللي استلم منه الترحيب
    const doc = { manual: {}, pinned: {}, rules: { grades: {}, groups: {} }, src: {} };
    let keptAssign = 0;
    let keptPinned = 0;
    let absentPins = 0;
    for (const k of Object.keys(before.doc.manual || {})) {
      doc.manual[k] = before.doc.manual[k];
      if (keepPhones.has(k)) keptAssign++; else absentPins++;
    }
    for (const k of Object.keys(before.doc.pinned || {})) {
      doc.pinned[k] = before.doc.pinned[k];
      if (before.doc.src && before.doc.src[k]) doc.src[k] = before.doc.src[k];
      if (keepPhones.has(k)) keptPinned++; else absentPins++;
    }
    for (const k of Object.keys((before.doc.rules && before.doc.rules.grades) || {})) {
      if (newGrades.has(k)) doc.rules.grades[k] = before.doc.rules.grades[k];
    }
    for (const k of Object.keys((before.doc.rules && before.doc.rules.groups) || {})) {
      if (newKeys.has(k)) doc.rules.groups[k] = before.doc.rules.groups[k];
    }
    store.saveAssignDoc(doc);

    const att = {};
    let keptGroups = 0;
    for (const k of Object.keys(before.att || {})) {
      if (!newKeys.has(k)) continue;
      att[k] = (before.att[k] || []).filter(c => newCodes.has(c));
      keptGroups++;
    }
    store.set('attendance', att);

    // الصور اللي مالهاش طالب في الملف الجديد بتتنقل لمجلد "قديم" (مش بتتمسح)
    const movedImages = quarantineStaleImages();
    try { fs.unlinkSync(req.file.path); } catch (e) {}
    const g = buildGuardians(effective);
    res.json({
      ok: true,
      mode,
      count: effective.length,
      imported: students.length,
      guardians: g.length,
      preview: {
        inFile: students.length,
        current: current.length,
        willAdd,
        willUpdate,
        deleted: mode === 'replace' ? willDelete : 0
      },
      skipped: report.skipped || 0,
      sample: students.slice(0, 8),
      grades: Array.from(new Set(students.map(s => s.grade))).filter(Boolean),
      kept: { assign: keptAssign, pinned: keptPinned, groups: keptGroups, absent: absentPins },
      movedImages: movedImages.length,
      movedSample: movedImages.slice(0, 12),
      report
    });
  } catch (e) {
    const ar = arError(e, 'فشل قراءة الملف');
    res.status(500).json({ error: 'فشل قراءة الملف: ' + ar.error, code: ar.code });
  }
});

app.get('/api/students', (req, res) => {
  const cfg = store.config();
  const all = store.students();
  const q = String(req.query.q || '').trim();
  const grade = String(req.query.grade || '').trim();
  const group = String(req.query.group || '').trim();
  // فلتر الردود: رد / مردش / مستني (بند طلب أحمد)
  const status = String(req.query.status || '').trim();
  const assign = resolveAssign();
  const byId = new Map(cfg.senders.map(s => [s.id, s]));
  const repliedAll = replies.all();
  // بند 2.20.2: الترحيب بقى لكل (رقم مرسل + ولي أمر) — العدادات بتعدّ أولياء الأمور
  const welcomedAll = store.welcomedPhones ? store.welcomedPhones() : store.welcomed();
  // بند 2.19.2: حالة الشيت لكل كود (تم / ناقص — محتاج إكمال)
  const sheetState = codesState(store.readLog());
  const sheetPartial = new Set((sheetState.partial || []).map(r => r.code));
  const sheetOf = (code) => sheetState.sent.has(code) ? 'sent' : (sheetPartial.has(String(code)) ? 'partial' : '');
  let list = all;
  // البحث بيطبّع الأرقام: «٠١٠١٢٣٤٥٦٧٨» كانت بترجّع صفر والرقم موجود
  const qLatin = toLatinDigits(q);
  const qPhone = q ? explain(q, cfg.countryCode).number : '';
  if (q) list = list.filter(s => {
    const hay = (s.name + ' ' + s.code + ' ' + s.phone);
    if (hay.includes(q)) return true;
    if (qLatin !== q && toLatinDigits(hay).includes(qLatin)) return true;
    if (qPhone && String(s.phone) === qPhone) return true;
    return false;
  });
  if (grade) list = list.filter(s => s.grade === grade);
  if (group) list = list.filter(s => s.group === group);
  if (status) {
    list = list.filter(s => {
      const replied = !!repliedAll[s.phone];
      const ignored = isIgnored(s.phone);
      if (status === 'replied') return replied;
      if (status === 'ignored') return !replied && ignored;
      // «مستني» = أخد ترحيب ولسه ماردّش. «لسه ما اتبعتلوش» = مافيش أي رسالة اتبعتت له.
      if (status === 'waiting') return !replied && !ignored && !!welcomedAll[s.phone];
      if (status === 'notsent') return !replied && !ignored && !welcomedAll[s.phone];
      return true;
    });
  }
  const page = Math.max(1, Number(req.query.page) || 1);
  const per = 100;
  res.json({
    total: list.length,
    page,
    per,
    rows: list.slice((page - 1) * per, page * per).map(s => {
      const sid = assign[s.phone] || '';
      const snd = byId.get(sid);
      return {
        code: s.code, name: s.name, grade: s.grade, group: s.group,
        manual: !!s.manual,
        phone: pretty(s.phone), senderId: sid,
        senderName: snd ? (snd.name || snd.number) : (sid ? 'رقم محذوف' : ''),
        senderActive: snd ? snd.active !== false : false,
        replied: !!repliedAll[s.phone],
        welcomed: !!welcomedAll[s.phone],
        ignored: isIgnored(s.phone),
        sheet: sheetOf(s.code)
      };
    }),
    grades: Array.from(new Set(all.map(s => s.grade))).filter(Boolean),
    groups: Array.from(new Set(all.map(s => s.group))).filter(Boolean),
    // العدادات بعدد أولياء الأمور (قرار أحمد) — ولي الأمر اللي عنده أكتر من طالب بيتحسب مرة
    statusCounts: (function () {
      const phones = Array.from(new Set(all.map(s => s.phone).filter(Boolean)));
      const replied = phones.filter(ph => !!repliedAll[ph]).length;
      const ignored = phones.filter(ph => !repliedAll[ph] && isIgnored(ph)).length;
      const waiting = phones.filter(ph => !repliedAll[ph] && !isIgnored(ph) && !!welcomedAll[ph]).length;
      const notsent = phones.filter(ph => !repliedAll[ph] && !isIgnored(ph) && !welcomedAll[ph]).length;
      return { replied: replied, ignored: ignored, waiting: waiting, notsent: notsent, guardians: phones.length, students: all.length,
        // بند 2.19.2: عدد الطلاب اللي شيتهم ناقص (وقفوا في نص الصفحات ومحتاجين إكمال)
        incomplete: all.filter(s => sheetPartial.has(String(s.code))).length };
    })()
  });
});

app.post('/api/students/reset', (req, res) => {
  databackup.before('students-reset');
  store.saveStudents([]);
  store.set('assign', {});
  try { store.clearPages(); } catch (e) {}
  res.json({ ok: true });
});

// ---------- إضافة/تعديل/حذف طالب يدوي (بند 2.17.3) ----------
// كل التحقق هنا: كود فاضي/مكرر، رقم ولي أمر غلط، صف/مجموعة نص فاضي.
function readStudentBody(body) {
  const b = body || {};
  const clean = v => String(v == null ? '' : v).trim();
  return {
    code: clean(b.code).replace(/\s+/g, ''),
    newCode: clean(b.newCode).replace(/\s+/g, '').normalize('NFC'),
    name: clean(b.name),
    grade: clean(b.grade),
    group: clean(b.group),
    phoneRaw: clean(b.phone)
  };
}

function validateStudentInput(inp) {
  const cfg = store.config();
  const errs = [];
  if (!inp.code) errs.push('الكود مطلوب');
  if (!inp.name) errs.push('الاسم مطلوب');
  if (!inp.grade) errs.push('الصف مطلوب');
  if (!inp.group) errs.push('المجموعة مطلوبة');
  let phone = '';
  if (!inp.phoneRaw) errs.push('رقم ولي الأمر مطلوب');
  else {
    const ex = explain(inp.phoneRaw, cfg.countryCode);
    if (!ex.ok) errs.push('رقم ولي الأمر: ' + ex.reason);
    else phone = ex.number;
  }
  return { errs, phone };
}

app.post('/api/students/add', (req, res) => {
  const inp = readStudentBody(req.body);
  const v = validateStudentInput(inp);
  if (v.errs.length) return res.status(400).json({ error: v.errs.join(' — '), errors: v.errs });
  const list = store.students();
  inp.code = inp.code.normalize('NFC');
  if (list.some(x => codeKey(x.code) === codeKey(inp.code))) {
    return res.status(400).json({ error: 'الكود ' + inp.code + ' موجود بالفعل — الكود لازم يكون مختلف عن أي طالب تاني' });
  }
  const rec = {
    code: inp.code, name: inp.name, grade: inp.grade, group: inp.group,
    phone: v.phone, phoneRaw: inp.phoneRaw, phoneNote: '', notes: '',
    sheet: 'إضافة يدوية', row: 0, manual: true, addedAt: new Date().toISOString()
  };
  list.push(rec);
  store.saveStudents(list);
  res.json({ ok: true, student: rec, total: list.length });
});

app.post('/api/students/update', (req, res) => {
  const inp = readStudentBody(req.body);
  if (!inp.code) return res.status(400).json({ error: 'حدّد الطالب المطلوب تعديله' });
  const list = store.students();
  const idx = list.findIndex(x => String(x.code) === inp.code);
  if (idx === -1) return res.status(400).json({ error: 'مفيش طالب بالكود ' + inp.code });
  const target = Object.assign({}, inp, { code: inp.newCode || inp.code });
  const v = validateStudentInput(target);
  if (v.errs.length) return res.status(400).json({ error: v.errs.join(' — '), errors: v.errs });
  const codeChanged = target.code !== inp.code;
  if (codeChanged && list.some((x, i) => i !== idx && codeKey(x.code) === codeKey(target.code))) {
    return res.status(400).json({ error: 'الكود ' + target.code + ' مستخدم بالفعل لطالب تاني' });
  }
  const old = list[idx];
  const updated = Object.assign({}, old, {
    code: target.code, name: target.name, grade: target.grade, group: target.group,
    phone: v.phone, phoneRaw: target.phoneRaw
  });

  // بند 2.18.1: صور الطالب بتتنقل مع الكود الجديد، ولو الكود الجديد عنده صور
  // بالفعل بنوقف ونطلب تأكيد (مفيش تخمين ومفيش مسح).
  let imagePlan = null;
  let imageResult = null;
  if (codeChanged) {
    imageops.sweepAmbiguous();   // الملفات اللي فيها كودين تتسجل غامضة قبل ما الكود يتغيّر
    imagePlan = imageops.planCodeChange(old.code, target.code);
    const force = !!(req.body && req.body.forceImages);
    if (imagePlan.conflicts.length && !force) {
      return res.status(409).json({
        error: 'الكود الجديد ' + target.code + ' عنده صور بالفعل (' + imagePlan.conflicts.join(' , ') +
          '). لو كمّلت، الصور دي هتتنقل لمجلد الأرشيف «_قديم» وصور الطالب تاخد مكانها.',
        imageConflict: {
          from: old.code,
          to: target.code,
          conflicts: imagePlan.conflicts,
          willMove: imagePlan.moves.map(m => m.to)
        }
      });
    }
  }

  list[idx] = updated;
  store.saveStudents(list);
  // بند 2.19.2: حالة صفحات الطالب بتتنقل مع الكود الجديد
  if (codeChanged) { try { store.renamePages(old.code, target.code); } catch (e) {} }

  if (codeChanged && imagePlan) {
    imageResult = imageops.applyPlan(imagePlan, { force: !!(req.body && req.body.forceImages), oldCode: old.code });
  }

  // لو رقم ولي الأمر اتغير: التوزيع والتثبيت بيتنقلوا للرقم الجديد
  // (بس لو الرقم القديم لسه مستخدم مع طالب تاني مابنلمسوش)
  let movedAssign = 0;
  if (old.phone && old.phone !== updated.phone) {
    const stillUsed = list.some(x => String(x.phone) === String(old.phone));
    const doc = store.assignDoc() || { manual: {}, pinned: {}, rules: {} };
    doc.manual = doc.manual || {}; doc.pinned = doc.pinned || {};
    if (doc.manual[old.phone]) { doc.manual[updated.phone] = doc.manual[old.phone]; if (!stillUsed) delete doc.manual[old.phone]; movedAssign++; }
    doc.src = doc.src || {};
    if (doc.pinned[old.phone]) {
      doc.pinned[updated.phone] = doc.pinned[old.phone];
      if (doc.src[old.phone]) doc.src[updated.phone] = doc.src[old.phone];
      if (!stillUsed) { delete doc.pinned[old.phone]; delete doc.src[old.phone]; }
    }
    store.saveAssignDoc(doc);

    // بند 2.20.2 (طلب أحمد): حالة الترحيب والرد مربوطة بالرقم نفسه، مش بالطالب.
    // الرقم الجديد بيبدأ من الأول (مفيش ترحيب سابق ولا رد سابق)، والرقم القديم
    // لو مابقاش مستخدم مع طالب تاني بنشيل منه أي أثر قديم عشان مايعلقش على رقم مركون.
    if (!stillUsed) {
      try { store.clearWelcomed([old.phone]); } catch (e) {}
      try { replies.remove(old.phone); } catch (e) {}
      try {
        const t = store.autoWelcomeTries();
        const k = String(old.phone || '').replace(/\D/g, '');
        if (t[k]) { delete t[k]; store.set('welcomeAuto', t); }
      } catch (e) {}
    }
  }
  // سجل الغياب مفتاحه الكود — بننقل الكود القديم للجديد عشان الطالب مايفقدش علامته
  if (codeChanged) {
    const att = store.get('attendance', {}) || {};
    let attChanged = false;
    for (const k of Object.keys(att)) {
      const arr = att[k] || [];
      if (arr.indexOf(old.code) === -1) continue;
      att[k] = arr.map(c => (String(c) === String(old.code) ? target.code : c));
      attChanged = true;
    }
    if (attChanged) store.set('attendance', att);
  }

  const warnings = [];
  if (codeChanged) {
    warnings.push('الكود اتغيّر من ' + old.code + ' لـ' + target.code + ': أي أكواد QR مطبوعة بالكود القديم بقت مش مطابقة.');
    const owned = imagePlan ? imagePlan.ownedMoves : 0;
    warnings.push(owned
      ? 'صور الطالب (' + owned + ' ملف) اتنقلت مع الكود الجديد ' + target.code + '.'
      : 'مفيش صور للطالب بالكود القديم — مفيش حاجة اتنقلت.');
    if (imagePlan && imagePlan.ambiguousMoves) {
      warnings.push('فيه ' + imagePlan.ambiguousMoves + ' ملف فيه أكتر من كود وكان فيه الكود القديم — اتغيّر اسمه كمان ولسه محتاج تسمية من تبويب الصور.');
    }
    if (imageResult && imageResult.archived && imageResult.archived.length) {
      warnings.push('صور كانت بالكود الجديد اتنقلت للأرشيف «_قديم»: ' + imageResult.archived.join(' , '));
    }
    if (imageResult && imageResult.errors && imageResult.errors.length) {
      warnings.push('مش قادر أنقل: ' + imageResult.errors.join(' , '));
    }
  }
  if (old.phone && old.phone !== updated.phone) {
    if (store.pagesDone()[updated.code]) warnings.push('ورقة الطالب اتبعتت خلاص للرقم القديم ومش هتتبعت تاني لوحدها — ابعتها للرقم الجديد بإيدك');
    warnings.push('رقم ولي الأمر اتغيّر — الرقم الجديد بيبدأ من الأول: مفيش له ترحيب سابق ولا رد سابق، وبيبقى مستحق ترحيب زي أي رقم جديد. الحالة القديمة اتشالت من الرقم القديم.');
  }
  res.json({
    ok: true, student: updated, warnings, movedAssign,
    images: imageResult
      ? { moved: imagePlan.ownedMoves, ambiguousMoved: imagePlan.ambiguousMoves, archived: imageResult.archived }
      : null
  });
});

app.post('/api/students/delete', (req, res) => {
  const code = String((req.body && req.body.code) || '').trim();
  if (!code) return res.status(400).json({ error: 'حدّد الطالب المطلوب حذفه' });
  const list = store.students();
  const idx = list.findIndex(x => String(x.code) === code);
  if (idx === -1) return res.status(400).json({ error: 'مفيش طالب بالكود ' + code });
  const gone = list[idx];
  // بند 2.18.1: صوره بتتنقل للأرشيف «_قديم» (أو بتتمسح لو أكّد) — مابنسبهاش يتيمة.
  // بنجيب قايمة ملفاته قبل ما يتشال من القايمة (المطابقة بالكود محتاجة الطالب موجود)،
  // وبنثبّت الأول أي ملف فيه أكتر من كود عشان مايبقاش لوحده بعد الحذف.
  imageops.sweepAmbiguous();
  const hisFiles = imageops.filesOfCode(gone.code);
  const mode = String((req.body && req.body.images) || 'archive') === 'delete' ? 'delete' : 'archive';
  list.splice(idx, 1);
  store.saveStudents(list);
  // بند 2.19.2: الطالب اتشال — حالة صفحاته مالهاش لازمة
  try { store.dropPages(gone.code); } catch (e) {}
  const imageResult = imageops.applyRemoval(hisFiles, gone.code, mode);
  // نشيله من الغياب كمان
  const att = store.get('attendance', {}) || {};
  let attChanged = false;
  for (const k of Object.keys(att)) {
    const arr = att[k] || [];
    const filtered = arr.filter(c => String(c) !== code);
    if (filtered.length !== arr.length) { att[k] = filtered; attChanged = true; }
  }
  if (attChanged) store.set('attendance', att);
  res.json({
    ok: true, removed: gone.code, total: list.length,
    images: { archived: imageResult.archived, deleted: imageResult.deleted, files: imageResult.files.length, errors: imageResult.errors }
  });
});

// ---------- الصور ----------
// تقرير 24 ديسمبر: الاسم العربي بيوصل من multer بترميز latin1. لو اتحفظ كده «أ1» و«ب1»
// بيبقوا ملف واحد وصورة طالب بتمسح صورة التاني — فالاسم بيتصلّح قبل أي استخدام.
function fixNames(req, res, next) {
  for (const f of [].concat(req.files || [], req.file || [])) {
    f.originalname = fixUploadName(f.originalname).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').normalize('NFC');
  }
  next();
}

// ملفين مختلفين رايحين لنفس اسم الصورة: مانعرفش أنهي الصح، فمابنحفظش ولا واحد.
// نفس الصورة مرتين بتتحفظ مرة واحدة.
function dropClashes(ready, problems) {
  const byBase = new Map();
  for (const x of ready) {
    // A1.jpg وA1__p1.jpg نفس الصفحة
    const k = codeKey(x.name.replace(/\.[^.]*$/, '')).replace(/__p1$/, '');
    if (!byBase.has(k)) byBase.set(k, []);
    byBase.get(k).push(x);
  }
  const keep = [];
  let rejected = 0;
  for (const list of byBase.values()) {
    const first = fs.readFileSync(list[0].src);
    const same = list.every((x, i) => !i || first.equals(fs.readFileSync(x.src)));
    if (same) keep.push(list[0]);
    else {
      rejected += list.length;
      problems.push(list.map(x => x.original).join(' و ') + ': صور مختلفة لنفس الاسم «' + list[0].name + '» — ماتحفظش ولا واحدة. غيّر الأسامي وارفعهم تاني');
    }
    for (const x of (same ? list.slice(1) : list)) { try { fs.unlinkSync(x.src); } catch (e) {} }
  }
  return { keep, rejected };
}

app.post('/api/images/upload', uploadLimit(UP_MAX), ensureUploadDirs, up.array('files', 5000), fixNames, async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'مفيش ملفات' });
  let added = 0, pdfs = 0, rejected = 0;
  const problems = [];
  const ready = [];   // {src, name} — بتتحفظ مرة واحدة بعد ما كل الملفات تتفحص
  for (const f of files) {
    // بنفحص محتوى الملف نفسه (مش اسمه): الملف اللي مش صورة حقيقية بيترفض
    // ومابيتكتبش في مجلد الصور، فمابيطمسش صورة طالب موجودة.
    const info = filecheck.inspect(f.path);
    try {
      if (filecheck.isPdfKind(info.kind) && !info.broken) {
        const base = 'pdf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
        const got = extractPdfImages(fs.readFileSync(f.path), base, IMAGES);
        if (!got.length) {
          problems.push((f.originalname || 'PDF') + (got.unsupported
            ? ': الصور اللي جواه بترميز مش مدعوم (' + got.unsupported + ' صورة) — اصدّره صور JPG من تطبيق السكان وارفعهم'
            : ': مفيش صور جوه الملف — لو معمول Print to PDF أو من Word اصدّره صور من تطبيق السكان'));
        }
        // بند 2.19.12: صور الـPDF المستخرجة بتتفحص برضه، والكبيرة بتتشال من المكتبة
        let keptPdf = 0;
        for (const nm of got) {
          const fp = path.join(IMAGES, nm);
          const tb = scanner.pageTooBig(fp);
          if (tb) {
            rejected++;
            problems.push((f.originalname || 'PDF') + ' — ' + nm + ': ' + tb);
            try { fs.unlinkSync(fp); } catch (e) {}
          } else keptPdf++;
        }
        added += keptPdf;
        pdfs++;
        try { fs.unlinkSync(f.path); } catch (e) {}
      } else if (filecheck.isImage(info.kind) && !info.broken) {
        // بند 2.19.12: نفس حماية الصور الضخمة على مسار الرفع المباشر. قبل كده
        // الصورة كانت بتتقبل وتتنسخ زي ما هي، والخطر كان بيتأجل لمرحلة التحضير
        // والإرسال — يعني بعد ما الطالب يبقى متسجل ومستني.
        const tooBig = scanner.pageTooBig(f.path);
        if (tooBig) {
          rejected++;
          problems.push((f.originalname || 'صورة') + ': ' + tooBig);
          try { fs.unlinkSync(f.path); } catch (e) {}
          continue;
        }
        const canon = imageops.canonicalName(filecheck.nameFor(f.originalname, info), store.students());
        if (canon.clash) {
          rejected++;
          problems.push(f.originalname + ': فيه طالبين بأكواد متشابهة (' + canon.clash.join(' و ') + ') — غيّر كود واحد منهم الأول');
          try { fs.unlinkSync(f.path); } catch (e) {}
          continue;
        }
        const name = canon.name;
        ready.push({ src: f.path, name, original: f.originalname });
      } else {
        rejected++;
        problems.push(filecheck.rejectMessage(f.originalname, info));
        try { fs.unlinkSync(f.path); } catch (e) {}
      }
    } catch (e) {
      rejected++;
      problems.push(filecheck.rejectMessage(f.originalname, info));
      try { fs.unlinkSync(f.path); } catch (e2) {}
    }
  }
  // الورق الجديد بياخد مكان القديم كله: قبل كده صفحات امتحان قديم كانت بتفضل وتتبعت
  const clash = dropClashes(ready, problems);
  rejected += clash.rejected;
  const replaced = imageops.retireReplaced(clash.keep.map(x => x.name));
  for (const x of clash.keep) {
    try { fs.copyFileSync(x.src, path.join(IMAGES, x.name)); added++; }
    catch (e) { rejected++; problems.push(x.name + ': فشل الحفظ — ' + arError(e).error); }
    try { fs.unlinkSync(x.src); } catch (e) {}
  }
  res.json({ ok: true, added, replaced, pdfs, rejected, problems: problems.slice(0, 20) });
});

app.get('/api/images', (req, res) => {
  const imgs = imageMap();
  const students = store.students();
  const missing = students.filter(s => !imgs.has(s.code)).map(s => ({ code: s.code, name: s.name, grade: s.grade, group: s.group }));
  // بند 2.18.1: ملفات فيها أكتر من كود — البرنامج مابيخمّنش، بيعرضها لأحمد يسمّيها
  const ambiguous = imageAmbiguous().map(a => {
    const cs = a.codes || [];
    const example = cs.length ? cs[0] : 'S0001';
    return {
      file: a.file,
      codes: cs,
      flagged: !!a.flagged,
      message: 'الملف «' + a.file + '» فيه أكتر من كود' + (cs.length ? ' (' + cs.join(' , ') + ')' : '') +
        ' — مش هيتحسب لأي طالب ومش هيتبعت لحد. سمّي الملف بكود واحد بس (مثال: ' + example + '.jpg) وارفعه تاني.'
    };
  });
  res.json({
    files: imageFiles().length,
    students: students.length,
    matched: students.length - missing.length,
    missingCount: missing.length,
    missing: missing.slice(0, 200),
    ambiguous: ambiguous.slice(0, 200),
    ambiguousCount: ambiguous.length,
    old: countOldImages(),
    allFiles: Array.from(new Set(Array.from(imgs.values()))).slice(0, 300)
  });
});

app.get('/api/jidmap', (req, res) => res.json(Object.assign({ ok: true }, jidmap.stats())));

// (بند 6 في تقرير 2.3) الرقم اللي كان مش على واتساب بيتحفظ أسبوع — ده بيمسح الذاكرة
// فالنظام يعيد الفحص من جديد
app.post('/api/jidmap/clear', (req, res) => {
  jidmap.clear();
  res.json({ ok: true, cleared: true });
});

app.get('/api/images/old', (req, res) => res.json({ count: countOldImages() }));

app.post('/api/images/restore-old', (req, res) => {
  const n = restoreOldImages();
  res.json({ ok: true, restored: n, old: countOldImages() });
});

app.post('/api/images/clear', (req, res) => {
  // (بند 10 في تقرير 2.3) قبل كده كان بيحاول يحذف مجلد "_قديم" كأنه ملف فيتوقف بصمت
  const out = { ok: true, deleted: 0, oldDeleted: 0, preparedDeleted: 0, skipped: 0, errors: [] };
  const sweep = (dir, counter) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      let st;
      try { st = fs.statSync(full); } catch (e) { out.skipped++; continue; }
      if (st.isDirectory()) { out.skipped++; continue; }
      try { fs.unlinkSync(full); out[counter]++; }
      catch (e) { out.errors.push(f + ': ' + ((e && e.message) || e)); }
    }
  };
  sweep(IMAGES, 'deleted');
  sweep(path.join(store.DATA, 'prepared'), 'preparedDeleted');
  sweep(oldImagesDir(), 'oldDeleted');
  try { fs.rmdirSync(oldImagesDir()); } catch (e) {} // لو فضيت بنشيلها
  // بند 2.19.2: الصور اتشالت خلاص، فدفتر الصفحات ملوش معنى
  try { store.clearPages(); } catch (e) {}
  res.json(out);
});

// ---------- المجموعات / الغياب / الترتيب ----------
app.get('/api/groups', (req, res) => {
  const students = store.students();
  const map = new Map();
  for (const s of students) {
    const k = s.grade + '||' + s.group;
    if (!map.has(k)) map.set(k, { key: k, grade: s.grade, group: s.group, count: 0, guardians: 0 });
    map.get(k).count++;
  }
  // عدد أولياء الأمور الفريدين لكل مجموعة (ولي الأمر اللي عنده ولاد في مجموعتين بيتحسب في الاتنين)
  const codeGroup = new Map(students.map(s => [s.code, s.grade + '||' + s.group]));
  for (const g of buildGuardians(students)) {
    const gs = new Set(g.students.map(c => codeGroup.get(c)).filter(Boolean));
    for (const k of gs) {
      const rec = map.get(k);
      if (rec) rec.guardians++;
    }
  }
  res.json({ groups: Array.from(map.values()) });
});

app.get('/api/group-students', (req, res) => {
  const grade = String(req.query.grade || '');
  const group = String(req.query.group || '');
  const att = store.get('attendance', {});
  const key = grade + '||' + group;
  const absent = new Set(att[key] || []);
  const list = store.students().filter(s => s.grade === grade && s.group === group)
    .map(s => ({ code: s.code, name: s.name, absent: absent.has(s.code) }));
  res.json({ students: list });
});

app.post('/api/attendance', (req, res) => {
  const { grade, group, absent } = req.body || {};
  const att = store.get('attendance', {});
  att[String(grade) + '||' + String(group)] = Array.isArray(absent) ? absent : [];
  store.set('attendance', att);
  res.json({ ok: true });
});

// ترتيب: صور مرفوعة بالترتيب -> الطلاب الحاضرين بالترتيب
app.post('/api/order/assign', uploadLimit(UP_MAX), ensureUploadDirs, up.array('files', 5000), fixNames, async (req, res) => {
  // تحقق من محتوى الملفات قبل أي حفظ: ملف مش صورة حقيقية بيترفض
  // ومابيطمسش صور الطلاب الموجودة (كان بيطمسها لو اسمه .jpg)
  const uploads = req.files || [];
  for (const f of uploads) {
    const info = filecheck.inspect(f.path);
    const okPdf = filecheck.isPdfKind(info.kind) && !info.broken;
    const okImg = filecheck.isImage(info.kind) && !info.broken;
    if (!okPdf && !okImg) {
      for (const x of uploads) { try { fs.unlinkSync(x.path); } catch (e) {} }
      return res.status(400).json({ error: filecheck.rejectMessage(f.originalname, info), rejected: true });
    }
  }
  const grade = String(req.body.grade || '');
  const group = String(req.body.group || '');
  const absent = String(req.body.absent || '').split(',').filter(Boolean);
  const att = store.get('attendance', {});
  att[grade + '||' + group] = absent;
  store.set('attendance', att);

  const present = store.students()
    .filter(s => s.grade === grade && s.group === group && !absent.includes(s.code));

  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'مفيش صور' });
  const keys = new Map();
  for (const s of store.students()) keys.set(codeKey(s.code), (keys.get(codeKey(s.code)) || []).concat(s.code));
  const twins = present.map(s => keys.get(codeKey(s.code))).find(x => x.length > 1);
  if (twins) {
    for (const x of files) { try { fs.unlinkSync(x.path); } catch (e) {} }
    return res.status(400).json({ error: 'فيه طالبين بأكواد متشابهة (' + twins.join(' و ') + ') — ويندوز بيعتبرهم ملف واحد. غيّر كود واحد منهم الأول' });
  }

  // نفك أي PDF لصور بالترتيب
  const seq = [];
  for (const f of files) {
    try {
      if (isPdf(f.path)) {
        const base = 'tmp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
        const got = extractPdfImages(fs.readFileSync(f.path), base, UPLOADS);
        if (!got.length) {
          return res.status(400).json({ error: got.unsupported
            ? 'صور الـPDF ده بترميز مش مدعوم (' + got.unsupported + ' صورة) — اصدّره صور JPG من تطبيق السكان وارفعهم تاني.'
            : 'ملف الـPDF ده مفيش صور جواه — لو معمول Print to PDF أو من Word اصدّره صور من تطبيق السكان وارفعهم تاني.' });
        }
        for (const g of got.sort()) seq.push(path.join(UPLOADS, g));
        try { fs.unlinkSync(f.path); } catch (e) {}
      } else {
        seq.push(f.path);
      }
    } catch (e) {}
  }

  if (seq.length !== present.length) {
    for (const x of seq) { try { fs.unlinkSync(x); } catch (e) {} }
    return res.status(400).json({
      error: `عدد الصور (${seq.length}) مش مطابق لعدد الحاضرين (${present.length}). علّم الغياب صح أو راجع عدد الصفحات.`
    });
  }

  const replaced = imageops.retireReplaced(present.map(s => s.code + '.jpg'));
  const failed = [];
  for (let i = 0; i < present.length; i++) {
    const st = present[i];
    const dest = path.join(IMAGES, st.code + '.jpg');
    try {
      fs.copyFileSync(seq[i], dest);
    } catch (e) { failed.push(st.code); }
    try { fs.unlinkSync(seq[i]); } catch (e) {}
  }
  if (failed.length) {
    return res.status(500).json({ error: 'فشل حفظ صور ' + failed.length + ' طالب: ' + failed.slice(0, 20).join(' , ') + ' — الباقي (' + (present.length - failed.length) + ') اتحفظ. ارفعهم تاني.' });
  }
  res.json({ ok: true, assigned: present.length, replaced });
});

// ---------- التوزيع ----------
// التثبيت اللي اتحفظ بعد إرسال فعلي لولي الأمر مقفول ومابيتحركش.
// التوزيع المخطط (تلقائي / حسب المجموعة / قديم من نسخة قبل الإصلاح) بيتعاد
// ترتيبه لما المستخدم يطلب توزيع تاني — عشان الأزرار تفضل شغالة.
function assignLocked(doc, phone) {
  const src = String(((doc && doc.src) || {})[phone] || '');
  return src === 'send';
}

// تحميل كل رقم قبل التوزيع: اللي اتبعت النهاردة + الشيتات المثبتة عليه حاليًا
// (بند 2.8-3: التعيينات اللي بتحصل بعد التوزيع ما تبدأش من صفر)
function assignBaseLoad(cfg, doc) {
  const base = {};
  for (const s of cfg.senders) base[s.id] = 0;
  let today = {};
  try { today = sentTodayBySender() || {}; }
  catch (e) { console.error('assignBaseLoad: cannot read the send log - ' + (e && e.message ? e.message : e)); today = {}; }
  for (const id of Object.keys(today)) if (base[id] !== undefined) base[id] += Number(today[id]) || 0;

  const valid = new Set(cfg.senders.map(s => s.id));
  let gs = [];
  try { gs = buildGuardians(store.students()); } catch (e) { console.error('assignBaseLoad: ' + e.message); }
  const w = {};
  for (const g of gs) w[g.phone] = Math.max(1, (g.students || []).length);
  const pinned = doc.pinned || {}, manual = doc.manual || {};
  for (const p of Object.keys(pinned)) {
    if (!assignLocked(doc, p)) continue;   // المخطط بيتحسب من جديد
    if (base[pinned[p]] !== undefined) base[pinned[p]] += (w[p] || 1);
  }
  for (const p of Object.keys(manual)) if (!pinned[p] && base[manual[p]] !== undefined) base[manual[p]] += (w[p] || 1);

  base.__fresh = gs.filter(g => {
    if (manual[g.phone] && valid.has(manual[g.phone])) return false;       // يدوي
    if (pinned[g.phone] && valid.has(pinned[g.phone]) && assignLocked(doc, g.phone)) return false; // اتبعت له
    return true;
  }).map(g => g.phone);
  return base;
}

// التوزيع التلقائي بيثبّت الجدد بس — القدام مايتحركوش (تثبيت دائم)
app.post('/api/assign/auto', (req, res) => {
  const cfg = store.config();
  const active = cfg.senders.filter(s => s.active !== false);
  if (!active.length) return res.status(400).json({ error: 'ضيف أرقام الأول' });
  const guardians = buildGuardians(store.students());
  const doc = store.assignDoc();
  const valid = new Set(cfg.senders.map(s => s.id));
  const byId = new Map(cfg.senders.map(s => [s.id, s]));
  // بند 2.6-1: المثبتين على رقم اتشال مابنقلهمش بصمت.
  // التوزيع بيقترح لهم وجهة وبيبلّغ العدد، والنقل بيحصل بس لو المستخدم وافق (moveMissing).
  const moveMissing = !!(req.body && req.body.moveMissing);
  // نفس منطق الحل: بنشوف الاتنين (اليدوي والدائم) — لو واحد منهم صالح يبقى مش محذوف
  const missing = guardians.filter(g => {
    const cands = [doc.manual[g.phone], doc.pinned[g.phone]].filter(Boolean);
    if (!cands.length) return false;
    return !cands.some(c => valid.has(c));
  });
  const keep = new Set(missing.map(g => g.phone));
  const auto = autoAssignGuardians(guardians, cfg.senders, 'phone', cfg.dailyCap, assignBaseLoad(cfg, doc));
  let added = 0, replanned = 0;
  for (const g of guardians) {
    if (keep.has(g.phone) && !moveMissing) continue;
    if (doc.manual[g.phone] && valid.has(doc.manual[g.phone])) continue;
    const cur = doc.pinned[g.phone];
    const curOk = !!(cur && valid.has(cur));
    if (curOk && assignLocked(doc, g.phone)) continue;
    const target = auto[g.phone];
    if (!target) continue;
    if (curOk) {
      if (cur === target) { doc.src[g.phone] = 'auto'; continue; }
      doc.pinned[g.phone] = target; doc.src[g.phone] = 'auto'; replanned++;
    } else {
      if (cur) delete doc.pinned[g.phone];
      if (doc.manual[g.phone] && !valid.has(doc.manual[g.phone])) delete doc.manual[g.phone];
      doc.pinned[g.phone] = target; doc.src[g.phone] = 'auto'; added++;
    }
  }
  store.saveAssignDoc(doc);
  cfg.assignMode = 'phone';
  store.saveConfig(cfg);
  // الوجهة المتوقعة لكل المثبتين على أرقام اتشالة (نفس حساب التوزيع، فلو وافق تبقى هي هي)
  const targets = {};
  for (const g of missing) {
    const t = auto[g.phone] || '';
    const s = byId.get(t);
    const label = s ? (s.name || s.number || t) : t;
    if (!targets[label]) targets[label] = 0;
    targets[label]++;
  }
  res.json({
    ok: true,
    assigned: Object.keys(resolveAssign()).length,
    added,
    replanned,
    kept: guardians.length - added - replanned,
    missing: missing.length,
    movedMissing: moveMissing ? missing.length : 0,
    targets
  });
});

// توزيع حسب الصف/المجموعة: كل مجموعة ليها بلوك أرقام ثابت
app.post('/api/assign/by-group', (req, res) => {
  const cfg = store.config();
  const active = cfg.senders.filter(s => s.active !== false);
  if (!active.length) return res.status(400).json({ error: 'ضيف أرقام الأول' });
  const guardians = buildGuardians(store.students());
  const doc = store.assignDoc();
  const valid = new Set(cfg.senders.map(s => s.id));
  const byId = new Map(cfg.senders.map(s => [s.id, s]));
  // بند 2.6-1: نفس القاعدة هنا — المثبت على رقم اتشال مايتنقلش بصمت
  const moveMissing = !!(req.body && req.body.moveMissing);
  // نفس منطق الحل: بنشوف الاتنين (اليدوي والدائم) — لو واحد منهم صالح يبقى مش محذوف
  const missing = guardians.filter(g => {
    const cands = [doc.manual[g.phone], doc.pinned[g.phone]].filter(Boolean);
    if (!cands.length) return false;
    return !cands.some(c => valid.has(c));
  });
  const keep = new Set(missing.map(g => g.phone));
  const auto = autoAssignGuardians(guardians, cfg.senders, 'group', cfg.dailyCap, assignBaseLoad(cfg, doc));
  let added = 0, replanned = 0;
  for (const g of guardians) {
    if (keep.has(g.phone) && !moveMissing) continue;
    if (doc.manual[g.phone] && valid.has(doc.manual[g.phone])) continue;
    const cur = doc.pinned[g.phone];
    const curOk = !!(cur && valid.has(cur));
    if (curOk && assignLocked(doc, g.phone)) continue;
    const target = auto[g.phone];
    if (!target) continue;
    if (curOk) {
      if (cur === target) { doc.src[g.phone] = 'group'; continue; }
      doc.pinned[g.phone] = target; doc.src[g.phone] = 'group'; replanned++;
    } else {
      if (cur) delete doc.pinned[g.phone];
      if (doc.manual[g.phone] && !valid.has(doc.manual[g.phone])) delete doc.manual[g.phone];
      doc.pinned[g.phone] = target; doc.src[g.phone] = 'group'; added++;
    }
  }
  store.saveAssignDoc(doc);
  cfg.assignMode = 'group';
  store.saveConfig(cfg);
  const map = resolveAssign();
  const groups = new Set(Object.values(map));
  const targets = {};
  for (const g of missing) {
    const t = auto[g.phone] || '';
    const s = byId.get(t);
    const label = s ? (s.name || s.number || t) : t;
    if (!targets[label]) targets[label] = 0;
    targets[label]++;
  }
  res.json({
    ok: true, assigned: Object.keys(map).length, groups: groups.size, sendersUsed: active.length,
    added, replanned, kept: guardians.length - added - replanned,
    missing: missing.length, movedMissing: moveMissing ? missing.length : 0, targets
  });
});

// إعادة توزيع الكل من الأول: تمسح التثبيت اليدوي والتثبيت الدائم (قواعد الصفوف تفضل)
app.post('/api/assign/reset', (req, res) => {
  const cfg = store.config();
  if (!cfg.senders.filter(s => s.active !== false).length) return res.status(400).json({ error: 'ضيف أرقام الأول' });
  const doc = store.assignDoc();
  const cleared = Object.keys(doc.manual).length + Object.keys(doc.pinned).length;
  doc.manual = {};
  doc.pinned = {};
  doc.src = {};
  store.saveAssignDoc(doc);
  res.json({ ok: true, cleared, assigned: Object.keys(resolveAssign()).length });
});

// نظرة عامة على التوزيع: صفوف ومجموعات + الرقم المخصص لكل واحد
app.get('/api/assign/overview', (req, res) => {
  const cfg = store.config();
  const students = store.students();
  const guardians = buildGuardians(students);
  const assign = resolveAssign();
  const doc = store.assignDoc();
  const sIdx = new Map(students.map(s => [s.code, s]));
  const byId = new Map(cfg.senders.map(s => [s.id, s]));
  const nameOf = (id) => (byId.get(id) ? (byId.get(id).name || byId.get(id).number) : '');

  const bucket = (keyOf, label) => {
    const map = new Map();
    for (const s of students) {
      const k = keyOf(s);
      if (!map.has(k)) map.set(k, { key: k, students: 0, phones: new Set() });
      const b = map.get(k);
      b.students++;
      b.phones.add(s.phone);
    }
    const rows = [];
    for (const [k, b] of map) {
      const counts = {};
      for (const p of b.phones) {
        const sid = assign[p];
        if (sid) counts[sid] = (counts[sid] || 0) + 1;
      }
      const top = Object.keys(counts).sort((a, c) => counts[c] - counts[a])[0] || '';
      rows.push({
        key: k,
        students: b.students,
        guardians: b.phones.size,
        rule: (label === 'grade' ? doc.rules.grades[k] : doc.rules.groups[k]) || '',
        ruleName: nameOf((label === 'grade' ? doc.rules.grades[k] : doc.rules.groups[k]) || ''),
        mainSenderId: top,
        mainSenderName: nameOf(top),
        mixed: Object.keys(counts).length > 1
      });
    }
    rows.sort((a, c) => a.key.localeCompare(c.key));
    return rows;
  };

  res.json({
    senders: cfg.senders.map(s => ({ id: s.id, name: s.name || s.number, number: s.number, active: s.active !== false })),
    grades: bucket(s => String(s.grade || ''), 'grade'),
    groups: bucket(s => String(s.grade || '') + '||' + String(s.group || ''), 'group'),
    manualCount: Object.keys(doc.manual || {}).length,
    pinnedCount: Object.keys(doc.pinned || {}).length,
    missingSenderCount: Object.keys((assignInfo() || {}).missing || {}).length,
    assignMode: cfg.assignMode || 'phone'
  });
});

// تحديد رقم يدويًا لصف أو مجموعة (أو إلغاء التحديد)
app.post('/api/assign/rule', (req, res) => {
  const cfg = store.config();
  const b = req.body || {};
  const type = b.type === 'group' ? 'group' : 'grade';
  const key = String(b.key || '');
  const senderId = String(b.senderId || '');
  if (!key) return res.status(400).json({ error: 'اختار الصف أو المجموعة' });
  if (senderId && !cfg.senders.some(s => s.id === senderId)) {
    return res.status(400).json({ error: 'الرقم ده مش موجود في قايمة الأرقام' });
  }
  const doc = store.assignDoc();
  const bucket = type === 'group' ? doc.rules.groups : doc.rules.grades;
  if (senderId) bucket[key] = senderId; else delete bucket[key];
  store.saveAssignDoc(doc);
  const map = resolveAssign();
  res.json({ ok: true, type, key, senderId, assigned: Object.keys(map).length });
});

app.post('/api/assign/clear-manual', (req, res) => {
  const doc = store.assignDoc();
  const cleared = Object.keys(doc.manual || {}).length;
  doc.manual = {};
  store.saveAssignDoc(doc);
  res.json({ ok: true, cleared });
});

app.post('/api/assign/manual', (req, res) => {
  const cfg = store.config();
  const { phone, senderId } = req.body || {};
  const ex = explain(phone, cfg.countryCode);
  if (!ex.ok) return res.status(400).json({ error: 'رقم غير صحيح: ' + ex.reason });
  if (senderId && !cfg.senders.some(s => s.id === senderId)) {
    return res.status(400).json({ error: 'الرقم ده مش موجود في قايمة الأرقام' });
  }
  const doc = store.assignDoc();
  if (senderId) doc.manual[ex.number] = senderId; else delete doc.manual[ex.number];
  store.saveAssignDoc(doc);
  res.json({ ok: true, phone: ex.number });
});

// ---------- الإرسال ----------
// مفيش رقم يقدر يبعت؟ بنرفض من الأول بدل ما نبدأ عدّاد على الفاضي.
// «connecting» مسموح: الرقم بيرجع يتصل لوحده بعد فتح البرنامج.
function noSenderReason(cfg) {
  if (cfg.testMode && !cfg.testNumber) return 'وضع التجربة شغال ومفيش رقم تجربة — اكتب رقمك في خانة رقم التجربة أو اقفل الوضع التجريبي';
  const active = cfg.senders.filter(s => s.active !== false);
  if (!active.length) return 'مفيش رقم إرسال شغال — ضيف رقم من تبويب الأرقام';
  if (active.some(s => ['connected', 'connecting'].includes(getSession(s).status))) return '';
  return 'مفيش رقم متصل بواتساب — اربط رقم من تبويب الأرقام الأول';
}

app.post('/api/send/start', async (req, res) => {
  const b = req.body || {};
  const cfg = store.config();
  if (!store.students().length) return res.status(400).json({ error: 'ارفع ملف الطلاب الأول من تبويب البيانات' });
  const why = engine.running ? '' : noSenderReason(cfg);
  if (why) return res.status(400).json({ error: why });
  if (cfg.testMode && !cfg.testNumber) {
    return res.status(400).json({ error: 'وضع التجربة شغال ومفيش رقم تجربة — اكتب رقمك في خانة رقم التجربة أو اقفل الوضع التجريبي' });
  }
  const st = await engine.start({ retryFailed: !!b.retryFailed, retryUnsure: !!b.retryUnsure, concurrency: b.concurrency, includeIgnored: !!b.includeIgnored });
  res.json({ ok: true, engine: st, held: require('./lib/grading-import').undrawnCodes().size });
});

// امتحان جديد: الورق الحالي بيتأرشف، والسجل بيبدأ من الأول، والدرجات القديمة بتقف.
// رسايل النهاردة بتفضل محسوبة على الحد اليومي.
app.post('/api/cycle/new', (req, res) => {
  if (engine.running || engine.inCard.size) return res.status(409).json({ error: 'الإرسال شغال — أوقفه الأول' });
  databackup.before('new-exam');
  const dir = imageops.newReplacedDir();
  let moved = 0;
  const stuck = [];
  for (const f of imageops.listImages()) {
    try { imageops.retire(f, dir); moved++; } catch (e) { stuck.push(f); }
  }
  // صورة قديمة فضلت مكانها = هتتبعت على إنها جديدة، فمابنصفّرش السجل
  if (stuck.length) return res.status(500).json({ error: stuck.length + ' صورة مفتوحة في برنامج تاني ومااتنقلتش (' + stuck.slice(0, 5).join(' , ') + ') — اقفل البرنامج ده واضغط تاني' });
  grading.deactivateAll();
  clearLogKeepToday();
  res.json({ ok: true, moved });
});

// (بند 1 في تقرير 2.3) وضع «الترحيب فقط»: ترحيب لكل ولي أمر، مفيش صور ولا رسائل بديلة
// وقف الرسايل لولي أمر (بطلب منه) أو رجوعه
app.post('/api/optout', (req, res) => {
  const ex = explain((req.body || {}).phone, store.config().countryCode);
  if (!ex.ok) return res.status(400).json({ error: 'الرقم غير صحيح (' + ex.reason + ')' });
  safety.setOut(ex.number, !!req.body.on, 'اتضاف بإيدك');
  res.json({ ok: true });
});

app.post('/api/send/welcome-only', async (req, res) => {
  const cfg = store.config();
  // بند 2.20.1: الزر شغال طول ما فيه نص ترحيب — مابقاش مربوط بمربع «قبل الشيت»
  if (!String((cfg.welcome && cfg.welcome.text) || '').trim()) {
    return res.status(400).json({ error: 'نص رسالة الترحيب فاضي — اكتب صياغة واحدة على الأقل من تبويب الإرسال' });
  }
  const why = engine.running ? '' : noSenderReason(cfg);
  if (why) return res.status(400).json({ error: why });
  res.json({ ok: true, engine: await engine.start({ welcomeOnly: true }) });
});

// بند 2.16-1: «ابدأ فورًا» — يلغي باقي تأخير البدء المتدرج
// ---------- بند 2.17: امتحان مخصص لكل طالب ----------
// 1) معاينة: عدد الطلاب في الاختيار + قايمتهم (للاستثناء/الإضافة قبل التوليد)
app.get('/api/exam/students', (req, res) => {
  const grade = String(req.query.grade || '');
  const group = String(req.query.group || '');
  let list = store.students();
  if (grade) list = list.filter(s => s.grade === grade);
  if (group) list = list.filter(s => s.group === group);
  const keep = String(req.query.keep || '').split(',').map(x => x.trim()).filter(Boolean);
  const drop = String(req.query.drop || '').split(',').map(x => x.trim()).filter(Boolean);
  if (keep.length) list = list.filter(s => keep.indexOf(s.code) !== -1);
  if (drop.length) list = list.filter(s => drop.indexOf(s.code) === -1);
  res.json({
    count: list.length,
    students: list.map((s, i) => ({ code: s.code, name: s.name || '', grade: s.grade || '', group: s.group || '', order: i + 1 })),
    fileName: examcopy.fileNameFor(grade, group, list.length)
  });
});

// 2) توليد: بيرجّع ملف واحد فيه نسخة لكل طالب
// سقف التحديد اليدوي (بند تقرير أحمد): رقم واضح ومعلوم للمستخدم، ومطبّق هنا مش في الواجهة بس.
const EXAM_MANUAL_MAX = 300;    // أقصى عدد طلاب يتحددوا بالإيد في مرة واحدة
const EXAM_PAGES_MAX = 6000;    // أقصى عدد صفحات في الملف الناتج
const examUp = multer({ dest: store.dataDir('tmp'), limits: { fileSize: EXAM_MAX } });
// معاينة أول صفحة من الامتحان (مستطيلات الحبر) — عشان الواجهة ترسمها ويحدد المكان بالماوس
app.post('/api/exam/page-preview', uploadLimit(EXAM_MAX), ensureUploadDirs, examUp.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'ارفع ملف الامتحان (PDF) الأول' });
  try {
    const bytes = fs.readFileSync(req.file.path);
    const doc = await PDFLibDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const pages = doc.getPages();
    if (!pages.length) return res.status(400).json({ error: 'ملف الامتحان مفيهوش صفحات' });
    const page = pages[0];
    const ink = pageink.pageInk(page);
    const W = page.getWidth(), H = page.getHeight();
    const rd = n => Math.round(n * 10) / 10;
    let image = null;
    try { image = await pageink.pageImagePreview(page, 480); } catch (e) { image = null; }
    let plan = null;
    if (String((req.query && req.query.plan) || '') === '1') {
      try {
        const pl = await examcopy.planSpot(bytes, {});
        plan = { x: Math.round(pl.spot.x), y: Math.round(pl.spot.y), where: pl.spot.where,
          warning: pl.spot.warning || '', compact: !!pl.compact, qrMm: pl.qrMm, blockMm: pl.blockMm };
      } catch (e) { plan = null; }
    }
    res.json({
      ok: true,
      plan: plan,
      image: image,
      w: rd(W), h: rd(H),
      pages: pages.length,
      scanned: !!ink.scanned,
      rects: ink.rects.slice(0, 1200).map(r => [rd(r.x), rd(r.y), rd(r.w), rd(r.h)]),
      warning: ink.scanned ? 'أول صفحة صورة ممسوحة — البرنامج مش قادر يحدد الحبر، فحدد المكان بنفسك وشوف المعاينة قبل الطباعة.' : ''
    });
  } catch (e) {
    res.status(400).json(Object.assign(arError(e), {}));
  } finally {
    try { fs.unlinkSync(req.file.path); } catch (e2) {}
  }
});

// تقدّم توليد ملف الامتحان — الواجهة بتسأل عليه وهي مستنية الملف
// عشان المستخدم يشوف «كام طالب خلص من الإجمالي» بدل ما يقعد يتفرّج على «بجهّز…»
let examJob = { active: false, done: 0, total: 0, phase: '', startedAt: 0, error: '' };
app.get('/api/exam/progress', (req, res) => res.json(examJob));

app.post('/api/exam/build', uploadLimit(EXAM_MAX), ensureUploadDirs, examUp.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'ارفع ملف الامتحان الأول' });
  const grade = String(req.query.grade || '');
  const group = String(req.query.group || '');
  const keep = String(req.query.keep || '').split(',').map(x => x.trim()).filter(Boolean);
  const drop = String(req.query.drop || '').split(',').map(x => x.trim()).filter(Boolean);
  const onlyOne = String(req.query.one || '') === '1';
  try {
    let list = store.students();
    if (grade) list = list.filter(s => s.grade === grade);
    if (group) list = list.filter(s => s.group === group);
    if (keep.length) list = list.filter(s => keep.indexOf(s.code) !== -1);
    if (drop.length) list = list.filter(s => drop.indexOf(s.code) === -1);
    if (onlyOne) list = list.slice(0, 1);
    if (!list.length) return res.status(400).json({ error: 'مفيش طلاب في الاختيار ده' });
    // التحديد اليدوي ليه سقف — رسالة عربية واضحة بدل ما الملف يعلّق الجهاز
    if (!onlyOne && keep.length > EXAM_MANUAL_MAX) {
      return res.status(400).json({
        error: 'التحديد اليدوي أقصى ' + EXAM_MANUAL_MAX + ' طالب في المرة (اختارت ' + keep.length + '). شيل ' +
          (keep.length - EXAM_MANUAL_MAX) + ' طالب، أو قسّمهم على دفعتين.',
        limit: { manualMax: EXAM_MANUAL_MAX, pagesMax: EXAM_PAGES_MAX }
      });
    }
    const bytes = fs.readFileSync(req.file.path);
    // سقف الصفحات: عدد صفحات الامتحان × عدد الطلاب
    if (!onlyOne) {
      let srcPageCount = 0;
      try {
        const probe = await PDFLibDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
        srcPageCount = probe.getPageCount();
      } catch (e) { srcPageCount = 0; }
      if (srcPageCount && list.length * srcPageCount > EXAM_PAGES_MAX) {
        return res.status(400).json({
          error: 'الملف هيطلع ' + (list.length * srcPageCount) + ' صفحة والحد ' + EXAM_PAGES_MAX +
            ' صفحة (' + list.length + ' طالب × ' + srcPageCount + ' صفحة). قلّل عدد الطلاب أو قسّمهم على دفعات.',
          limit: { manualMax: EXAM_MANUAL_MAX, pagesMax: EXAM_PAGES_MAX }
        });
      }
    }
    // بند 2.17.3: المكان اللي المستخدم حدده بنفسه (JSON في الكويري أو الـbody)
    let placements = null;
    try {
      const raw = (req.query && req.query.placements) || (req.body && req.body.placements);
      if (raw) placements = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) { placements = null; }
    // بند 2.17.4: البلوك على أول صفحة بس
    if (placements && typeof placements === 'object') {
      const badPage = Object.keys(placements).some(k => placements[k] && placements[k].page != null && Number(placements[k].page) > 1);
      if (badPage) return res.status(400).json({ error: examcopy.PAGE_1_ONLY, needsManual: true, pageOnly: true });
    }
    examJob = { active: true, done: 0, total: list.length, phase: 'blocks', startedAt: Date.now(), error: '' };
    const buildOpts = { onProgress: (done, total) => { examJob.done = done; examJob.total = total; examJob.phase = 'compose'; } };
    if (placements) buildOpts.placements = placements;
    const r = await examcopy.buildExamCopies(bytes, list, buildOpts);
    const name = examcopy.fileNameFor(grade, group, list.length);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="' + encodeURIComponent(name) + '"');
    res.setHeader('X-Exam-Pages', String(r.pages));
    res.setHeader('X-Exam-Students', String(list.length));
    res.setHeader('X-Exam-Qr', String(r.qrMm));
    res.setHeader('X-Exam-Spot', encodeURIComponent(r.spot.where));
    if (r.spot && r.spot.warning) res.setHeader('X-Exam-Warning', encodeURIComponent(r.spot.warning));
    res.setHeader('X-Exam-Compact', r.compact ? '1' : '0');
    res.setHeader('X-Exam-Block', String(r.blockMm ? r.blockMm.w : ''));
    res.send(Buffer.from(r.bytes));
  } catch (e) {
    examJob = { active: false, done: examJob.done, total: examJob.total, phase: 'error', startedAt: examJob.startedAt, error: String((e && e.message) || e) };
    res.status(400).json(Object.assign(arError(e), {needsManual: !!(e && e.needsManual)}));
  } finally {
    examJob.active = false;
    try { fs.unlinkSync(req.file.path); } catch (e2) {}
  }
});

app.post('/api/send/start-now', (req, res) => res.json(engine.startNow()));

app.post('/api/send/pause', (req, res) => res.json({ ok: true, engine: engine.pause() }));
app.post('/api/send/stop', (req, res) => res.json({ ok: true, engine: engine.stop() }));

app.get('/api/send/status', (req, res) => {
  const log = store.readLog().filter(l => !l.hidden);
  const tail = log.slice(-40).reverse().map(l => ({
    ts: l.ts, phone: pretty(l.phone), status: l.status,
    codes: l.codes, error: l.error, messages: l.messages,
    senderName: l.senderName || '', welcome: !!l.welcome,
    replied: !!replies.get(l.phone),
    replyFirst: (replies.get(l.phone) || {}).first || null
  }));
  res.json({
    engine: engine.publicState(),
    optout: Object.entries(safety.optouts()).map(([p, v]) => ({ phone: pretty(p), at: v.at, text: v.text })),
    status: buildStatus(),
    log: tail,
    replies: replies.all(),
    welcome: {
      enabled: !!(store.config().welcome || {}).enabled,
      sent: Object.keys(store.welcomedPhones ? store.welcomedPhones() : store.welcomed()).length
    }
  });
});

// بند 2.20.2 (طلب أحمد): الأساسي إننا نرجّع الترحيب للمردوشين بس.
// اللي رد مايتلمسش ومايتشعتلوش ترحيب تاني. scope=all لسه موجود كخيار منفصل.
app.post('/api/welcome/reset', (req, res) => {
  const b = req.body || {};
  const scope = b.scope === 'all' ? 'all' : 'ignored';
  databackup.before('welcome-reset');
  if (scope === 'all') {
    const n = store.clearWelcomed();
    return res.json({ ok: true, scope, cleared: n });
  }
  const guardians = buildGuardians(store.students());
  const phones = guardians.filter(g => isIgnored(g.phone)).map(g => g.phone);
  const n = store.clearWelcomed(phones);
  res.json({ ok: true, scope, cleared: n, candidates: phones.length });
});

// (بند 5 في تقرير 2.4) تنقية الردود القديمة: نشيل أي رقم مش ولي أمر حالي
app.post('/api/replies/prune', (req, res) => {
  const all = replies.all();
  const known = new Set(buildGuardians(store.students()).map(g => g.phone));
  let removed = 0;
  for (const phone of Object.keys(all)) {
    if (!known.has(phone)) { replies.remove(phone); removed++; }
  }
  res.json({ ok: true, removed, kept: Object.keys(replies.all()).length });
});

app.post('/api/replies/clear', (req, res) => {
  databackup.before('replies-clear');
  replies.clear();
  res.json({ ok: true });
});

app.post('/api/send/clear-log', (req, res) => {
  if (engine.running || engine.inCard.size) return res.status(409).json({ error: 'الإرسال شغال — أوقفه الأول وبعدها امسح السجل' });
  databackup.before('clear-log');
  // بند 2.19.2: دفتر الصفحات بيتفرّغ مع السجل، وإلا الطلاب يفضلوا «اتبعتوا»
  clearLogKeepToday();
  res.json({ ok: true });
});

// مسح سطور التجربة بس (من غير ما تمسح الإرسال الحقيقي)
app.post('/api/send/clear-test', (req, res) => {
  const cleared = store.hideTestLines();
  res.json({ ok: true, cleared });
});

// ---------- التقرير ----------
app.post('/api/report', (req, res) => {
  try {
    // بند 2.19.20: مجلد التقرير بيتأكد قبل الكتابة (مستخدم ممكن يمسحه)
    store.dataDir('exports');
    const file = buildReport();
    res.json({ ok: true, file: path.basename(file) });
  } catch (e) {
    const ar = arError(e, 'مش قادر أعمل التقرير');
    res.status(500).json({ error: ar.error, code: ar.code });
  }
});

// بند 2.19.21: تقرير PDF بنفس بيانات Excel (نفس الحساب بالحرف) — أوفلاين بدون Chrome.
// ممكن يتبعت اسم الامتحان في الـbody أو الكويري، وبيظهر في هيدر كل صفحة.
app.post('/api/report/pdf', async (req, res) => {
  try {
    store.dataDir('exports');
    const name = String((req.body && req.body.name) || (req.query && req.query.name) || '').slice(0, 120);
    const r = await buildReportPdf({ name: name });
    res.json({ ok: true, file: path.basename(r.file), pages: r.pages, bytes: r.bytes });
  } catch (e) {
    const ar = arError(e, 'مش قادر أعمل تقرير PDF');
    res.status(500).json({ error: ar.error, code: ar.code });
  }
});

app.get('/download/:file', (req, res) => {
  const f = path.join(store.dataDir('exports'), path.basename(req.params.file));
  if (!fs.existsSync(f)) return res.status(404).send('مش موجود');
  res.download(f);
});

app.get('/api/prepared/:code', async (req, res) => {
  const imgs = imageMap();
  const f = imgs.get(req.params.code);
  if (!f) return res.status(404).send('مفيش صورة');
  try {
    const out = await prepare(path.join(IMAGES, f), req.params.code);
    res.sendFile(out);
  } catch (e) {
    // ممنوع نرجّع الأصل وهو من غير ختم — كان بيوهم إن الصورة جاهزة
    res.status(500).json({ error: String((e && e.message) || e) || 'مش قادر أجهّز الصورة' });
  }
});

// ---------- ساعة البرنامج ----------
// لو ساعة الجهاز اتلخبطت لقدام (سنة 2028 مثلًا) العدّاد اليومي بيتجمّد، فالزر ده
// بيصفّر الساعة المحفوظة ويرجّع «النهاردة» لساعة الجهاز من جديد.
app.get('/api/clock', (req, res) => {
  try { res.json({ ok: true, clock: guard.clockInfo() }); }
  catch (e) { const ar = arError(e, 'مش قادر أقرا ساعة البرنامج'); res.status(500).json({ error: ar.error, code: ar.code }); }
});
app.post('/api/clock/reset', (req, res) => {
  try {
    const reset = guard.resetClock('settings');
    res.json({ ok: true, reset: reset, clock: guard.clockInfo() });
  } catch (e) {
    const ar = arError(e, 'مش قادر أصفّر ساعة البرنامج');
    res.status(500).json({ error: ar.error, code: ar.code });
  }
});

// ---------- ملصقات QR ----------
// الملصق بيترسم في المتصفح (Chrome/Edge) لأن ده أضمن حاجة للعربي المتوصل والـRTL،
// وبعدين بنطلّع منه PDF بـheadless. لو مفيش متصفح، بنفتح صفحة الطباعة عادي.
function labelOpts(q) {
  // المقاسات بقت محفوظة في الإعدادات — لو الطلب مش جايب قيمة بنستخدم المحفوظ
  const saved = store.config().labelPrint || {};
  const pick = (v, d) => (v === undefined || v === null || v === '' ? d : v);
  return {
    labelW: pick(q.labelW, saved.labelW), labelH: pick(q.labelH, saved.labelH),
    qrMm: pick(q.qrCm, saved.qrMm), quietMm: q.quietCm,
    pageMargin: q.pageMargin, gap: q.gap,
    showPhone: q.showPhone, showGrade: q.showGrade, printNotes: q.notes,
    // بند 2.17.9 (تقرير معاينة أحمد): خانة «إطار مكان الملصق للمعايرة» كانت في الشاشة
    // ومش بتتبعت للبرنامج أصلًا. دلوقتي بتوصل للطباعة وبتطلّع صفحة المعايرة فعلاً.
    frame: String(q.frame == null ? '' : q.frame) === '1' || String(q.frame == null ? '' : q.frame) === 'true'
  };
}

function labelStudents(q) {  const grade = String(q.grade || '');
  const group = String(q.group || '');
  let list = store.students();
  if (grade) list = list.filter(s => s.grade === grade);
  if (group) list = list.filter(s => s.group === group);
  return list;
}

// المقاس الفعلي اللي الملف هيطلع بيه — الواجهة بتعرضه من هنا بالظبط
// (بند تقرير أحمد: الرقم اللي في الشاشة لازم يبقى هو نفسه اللي في الملف)
app.get('/api/labels/size', (req, res) => {
  try {
    const q = req.query || {};
    const list = labelStudents(q);
    const g = labelsHtml.geometry(labelOpts(q));
    res.json({
      ok: true,
      students: list.length,
      labelW: g.labelW, labelH: g.labelH, qrMm: g.qrMm, qrBox: g.qrBox,
      quietMm: g.quietMm, pageMargin: g.pageMargin, gap: g.gap,
      cols: g.cols, rows: g.rows, perPage: g.perPage,
      requested: g.requested, grown: g.grown
    });
  } catch (e) {
    const ar = arError(e, 'حصل خطأ غير متوقع في البرنامج'); res.status(500).json({ error: ar.error, code: ar.code });
  }
});

app.get('/api/labels.html', async (req, res) => {
  try {
    const list = labelStudents(req.query || {});
    if (!list.length) return res.status(400).type('html').send('<!doctype html><meta charset="utf-8"><div style="font:16px Tahoma;padding:30px;direction:rtl">مفيش طلاب مطابقين للاختيار ده.</div>');
    const html = await labelsHtml.buildLabelsHtml(list, labelOpts(req.query || {}));
    res.type('html').send(html);
  } catch (e) {
    const ar = arError(e, 'حصل خطأ غير متوقع في البرنامج'); res.status(500).json({ error: ar.error, code: ar.code });
  }
});

app.get('/api/labels.pdf', async (req, res) => {
  try {
    const q = req.query || {};
    const list = labelStudents(q);
    if (!list.length) return res.status(400).json({ error: 'مفيش طلاب مطابقين للاختيار ده' });
    const html = await labelsHtml.buildLabelsHtml(list, labelOpts(q));
    const pdf = await pdfprint.htmlToPdf(html);
    if (!pdf) return res.redirect('/api/labels.html?' + new URLSearchParams(q).toString());
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="qr-labels.pdf"');
    res.send(pdf);
  } catch (e) {
    const ar = arError(e, 'حصل خطأ غير متوقع في البرنامج'); res.status(500).json({ error: ar.error, code: ar.code });
  }
});

// ---------- أكواد QR ----------
// ورقة A4 فيها كارت لكل طالب: QR + الكود + الاسم — تتطبع مرة واحدة قبل الموسم
app.get('/api/qr/sheet', async (req, res) => {
  try {
    const grade = String(req.query.grade || '');
    const group = String(req.query.group || '');
    let list = store.students();
    if (grade) list = list.filter(s => s.grade === grade);
    if (group) list = list.filter(s => s.group === group);
    if (!list.length) {
      return res.status(400).type('html').send('<!doctype html><meta charset="utf-8"><div style="font:16px Tahoma,Arial;padding:34px;direction:rtl">مفيش طلاب مطابقين للاختيار ده. ارفع ملف الطلاب الأول من تبويب البيانات.</div>');
    }
    const title = req.query.title
      || (grade ? `كروت أكواد — ${grade}${group ? ' / ' + group : ''}` : 'كروت أكواد الطلاب');
    const html = await qr.buildPrintSheet({
      students: list.map(s => ({ code: s.code, name: s.name, grade: s.grade, group: s.group })),
      cols: req.query.cols,
      rows: req.query.rows,
      qrSize: req.query.qrSize,
      title
    });
    res.type('html').send(html);
  } catch (e) {
    const ar = arError(e, 'حصل خطأ أثناء تجهيز الورقة');
    res.status(500).type('html').send('<!doctype html><meta charset="utf-8"><div style="font:16px Tahoma;padding:30px;direction:rtl">حصل خطأ أثناء تجهيز الورقة: ' + ar.error + '</div>');
  }
});

// صورة QR لكود واحد (للمعاينة أو للطبع لوحده)
app.get('/api/qr/code/:code', async (req, res) => {
  try {
    const dataUrl = await qr.qrDataUrl(String(req.params.code || ''), 320);
    res.type('png').send(Buffer.from(dataUrl.split(',')[1], 'base64'));
  } catch (e) {
    const ar = arError(e, 'حصل خطأ غير متوقع في البرنامج'); res.status(500).json({ error: ar.error, code: ar.code });
  }
});

// مسح ورق الإجابة: بيقرا الـQR من كل صفحة بالترتيب ويربط الصفحات بالطلاب
// أول صفحة فيها QR = طالب جديد، والصفحات اللي بعدها من غير QR بتتحسب على نفس الطالب.

// بند السرعة (2.19.x): المستخدم لما بيدوس «تستبدل؟» كانت الواجهة بترفع الملف تاني
// والباك اند بيمسحه من الأول — يعني نفس الشغل مرتين + رفع تاني للملف.
// دلوقتي نتيجة المسح الأول بتتحفظ هنا، والتأكيد بيكمّل منها على طول.
const scanSessions = new Map();
const SCAN_SESSION_MS = 15 * 60 * 1000;
// بند 2.19.6-د: جلسة المسح بتحتفظ بمجلد مؤقت لحين التأكيد. لما الجلسة تنتهي
// (أو تتأكد) بننضّف المجلد بتاعها — وإلا كل مسح بيسيب نسخ صفحات في data/uploads.
function dropScanSession(id) {
  const v = scanSessions.get(id);
  if (!v) return;
  scanSessions.delete(id);
  for (const d of (v.deferred || [])) { try { fs.rmSync(d.tmp, { recursive: true, force: true }); } catch (e) {} }
}
function sweepScanSessions() {
  for (const [k, v] of scanSessions) if (Date.now() - v.at > SCAN_SESSION_MS) dropScanSession(k);
}

// حفظ صفحات طالب من مجلد المسح المؤقت فوق صوره القديمة — بترجع أسماء الملفات اللي فشلت
function saveScannedGroup(entry, tmp) {
  for (const old of fs.readdirSync(IMAGES)) {
    const b = old.replace(/\.[^.]+$/, '');
    if (b === entry.code || b.indexOf(entry.code + '__p') === 0) {
      try { fs.unlinkSync(path.join(IMAGES, old)); } catch (e) {}
    }
  }
  const failed = [];
  for (const name of entry.files) {
    try { fs.copyFileSync(path.join(tmp, name), path.join(IMAGES, name)); } catch (e) { failed.push(name); }
  }
  return failed;
}

// تقدّم المسح — الواجهة بتسأل عليه عشان تعرض شريط تقدم حقيقي
// بند 2.19.13: الشريط بقى لكل مسح لوحده — بنديله الهوية اللي طلبها الواجهة،
// ومن غير هوية بيرجّع المسح النشط الأقدم (زي قاعدة الإلغاء).
app.get('/api/qr/scan/progress', (req, res) => res.json(scanner.progressState(String(req.query.scanId || ''))));

// بند 2.19.6: إلغاء حقيقي — بيوقف الحلقة جوه السيرفر، مش بيقطع الطلب من الواجهة بس
// بند 2.19.11: كل مسح ليه هوية (id) ومرحلة (phase)، والإلغاء بيخص مسح واحد بالظبط.
// زمان كان فيه متغير واحد scanJob، فمسحين في نفس الوقت كانوا بيدوسوا على بعض،
// وإلغاء أثناء الرفع كان بيضيع لأن المتغير ما كانش بيتعمل غير بعد ما الرفع يخلص.
const scanJobs = new Map();     // id -> { id, at, phase, cancelled, finished }
// بند 2.19.13: إلغاء ممكن يوصل قبل ما طلب المسح نفسه يوصل (الشبكة بتسبق بعضها).
// بنحتفظ بيه بالهوية وننفّذه أول ما المسح يتسجل — بدل ما يضيع.
const pendingCancels = new Map();   // id -> وقت الوصول
const PENDING_CANCEL_MS = 15000;
const REPLACE_MAX_MS = 24 * 60 * 60 * 1000;   // بند 2.19.15: البديل ينتهي بعد 24 ساعة   // بند 2.19.14: 15 ثانية بس — مايسمّمش إعادة استخدام الهوية
let scanJobSeq = 0;

function newScanJob(req) {
  const hint = String((req && req.get && req.get('X-Scan-Id')) || '').slice(0, 40);
  let id = hint && /^[\w-]+$/.test(hint) ? hint : '';
  if (!id) id = 'j' + (++scanJobSeq).toString(36) + Date.now().toString(36).slice(-5);
  const job = { id, at: Date.now(), phase: 'upload', cancelled: false, finished: false };
  // إلغاء وصل قبل الطلب بنفس الهوية → بيتنفّذ على طول
  // بند 2.19.15: لازم نتأكد من العمر وقت الاستهلاك نفسه، مش بس وقت التنظيف —
  // قبل كده الهوية كانت تفضل مسمومة لحد ما حد يستهلكها.
  if (pendingCancels.has(id)) {
    const t = pendingCancels.get(id);
    pendingCancels.delete(id);
    if (Date.now() - t <= PENDING_CANCEL_MS) job.cancelled = true;
  }
  for (const [k, v] of pendingCancels) if (Date.now() - v > PENDING_CANCEL_MS) pendingCancels.delete(k);
  scanJobs.set(id, job);
  if (req) req.scanJob = job;
  return job;
}
function finishScanJob(job) {
  if (!job) return;
  job.finished = true;
  scanJobs.delete(job.id);
  pendingCancels.delete(job.id);      // بند 2.19.14: الهوية بقت حرة ونضيفة
}
function oldestActiveJob() {
  let best = null;
  for (const j of scanJobs.values()) {
    if (j.finished) continue;
    if (!best || j.at < best.at) best = j;
  }
  return best;
}

app.post('/api/qr/scan/cancel', (req, res) => {
  const want = String((req.body && req.body.scanId) || req.query.scanId || '');
  if (want) {
    // بند 2.19.13: بهوية صريحة — بتروح للمسح ده بالظبط. لو مش موجود، الإلغاء
    // بيترفض وما بيلمسش أي مسح تاني (قبل كده كان بيروح للأقدم بالغلط).
    const job = scanJobs.get(want);
    if (job) {
      job.cancelled = true;
      return res.json({ ok: true, cancelled: true, scanId: job.id, phase: job.phase, byId: true, active: scanJobs.size });
    }
    // بند 2.19.14: «id غلط» رفض صريح من غير أي أثر. الاستثناء الوحيد: لو مفيش
    // أي مسح شغال خالص، فده إلغاء سبق طلبه (الشبكة بسبق بعضها) — بنحتفظ بيه
    // لثواني معدودة عشان الطلب اللي في السكة يلاقيه.
    for (const [k, v] of pendingCancels) if (Date.now() - v > PENDING_CANCEL_MS) pendingCancels.delete(k);
    if (scanJobs.size === 0) {
      pendingCancels.set(want, Date.now());
      return res.json({ ok: true, cancelled: false, pending: true, notFound: true, scanId: want, phase: '', byId: true, active: 0 });
    }
    return res.json({ ok: true, cancelled: false, rejected: true, notFound: true, scanId: want, phase: '', byId: true, active: scanJobs.size });
  }
  // من غير هوية (عميل قديم): الأقدم هو اللي المستخدم شايفه
  const job = oldestActiveJob();
  if (job) job.cancelled = true;
  res.json({
    ok: true,
    cancelled: !!job,
    scanId: job ? job.id : '',
    phase: job ? job.phase : '',
    byId: false,
    active: scanJobs.size
  });
});

app.post('/api/qr/scan',
  // بند 2.19.11: بنسجّل المسح قبل ما الرفع يبدأ، عشان «إلغاء» أثناء الرفع يبقى له هدف
  (req, res, next) => {
    // بند 2.19.14: هوية المسح لازم تكون فريدة بين المسحات الشغالة. قبل كده لو
    // اتبعتت نفس الهوية مرتين كان التاني بيدوس على الأول في الخريطة، فالإلغاء
    // بيصيب الأحدث بس والأول مابقاش قابل للإلغاء وتقدمه بيختفي.
    const want = String(req.get('X-Scan-Id') || '');
    // بند 2.19.15: الهوية كانت بتتقصّ لـ40 حرف عند التسجيل، فالحماية من التكرار
    // كانت بتتقارن بهوية أطول وماتشتغلش. بقى الرفض صريح بدل القص.
    if (want && want.length > 40) {
      return res.status(400).json({ ok: false, badScanId: true, error: 'هوية المسح طويلة أوي — الحد 40 حرف (' + want.length + ')' });
    }
    if (want && scanJobs.has(want)) {
      return res.status(409).json({
        ok: false,
        duplicateScanId: true,
        error: 'فيه مسح شغال بنفس الهوية (' + want + ') — استخدم هوية تانية أو استنى المسح الحالي يخلص',
        activeScanId: want
      });
    }
    const job = newScanJob(req);
    res.setHeader('X-Scan-Id', job.id);
    res.on('close', () => finishScanJob(job));
    next();
  },
  uploadLimit(UP_MAX), ensureUploadDirs, up.array('files', 200), async (req, res) => {
  const job = req.scanJob || newScanJob(req);
  job.phase = 'scan';
  const files = req.files || [];
  // إلغاء جه وهو بيرفع: مفيش أي حاجة اتلمست، بنرد بصراحة
  if (job.cancelled) {
    // بند 2.19.13: الإلغاء أثناء الرفع بيسيب ملف الرفع كامل في data/uploads —
    // بنشيله هنا بدل ما يفضل محجوز على القرص.
    for (const f of files) { try { fs.unlinkSync(f.path); } catch (e) {} }
    finishScanJob(job);
    return res.json({ ok: false, cancelled: true, saved: 0, scanId: job.id, error: 'اتلغى أثناء الرفع — مفيش أي حاجة اتغيرت' });
  }
  if (!files.length) { finishScanJob(job); return res.status(400).json({ error: 'مفيش ملفات' }); }
  const shouldStop = () => job.cancelled;
  // رسالة الإلغاء لازم تقول اللي حصل فعلًا، مش «مفيش حاجة اتغيرت» على طول
  // بند 2.19.13: الرسالة بتقول اللي اتحفظ فعلًا — ملفات طلبة و«غير معروف» على حدة.
  // قبل كده كانت بتقول «مفيش حاجة اتغيرت» لو المحفوظ كله «غير معروف»، وعدد
  // الصفحات كان شامل صفحات مالها علاقة باللي اتحفظ.
  const cancelReply = () => {
    const savedN = groups.filter(g => g.saved).length;
    const parts = [];
    if (savedN > 0) parts.push('اتحفظ ' + savedN + ' طالب (' + savedPages + ' صفحة)');
    if (savedUnknownPages > 0) parts.push(savedUnknownPages + ' صفحة في «غير معروف»');
    const msg = parts.length
      ? ('اتلغى بعد ما ' + parts.join(' و') + ' — اللي اتحفظ فضل مكانه')
      : 'القراءة اتلغت — مفيش أي حاجة اتغيرت';
    finishScanJob(job);
    return res.json({
      ok: false, cancelled: true,
      saved: savedN, savedPages: savedPages, savedUnknownPages: savedUnknownPages,
      scanId: job.id, error: msg
    });
  };
  const dry = String((req.body && req.body.dry) || '') === '1';
  const byCode = new Map(store.students().map(s => [s.code, s]));
  const knownCodes = new Set(byCode.keys());

  const REPLACE = store.dataDir('replace');
  const UNKNOWN = store.dataDir('unknown');
  // بند 2.19.9: مابنمسحش مجلدات «البديل» و«غير معروف» في بداية كل مسح.
  // زمان كان أول سطر في أي مسح جديد بيمسح المجلدين، فبدائل مسح لسه شغّال (أو
  // مسح تاني بيرفع في نفس اللحظة) كانت بتضيع قبل ما حد يشوفها. دلوقتي بنعملهم
  // لو مش موجودين بس، وبنمسح مجلد الكود نفسه لحظة ما نكتب فيه (تحت).
  fs.mkdirSync(REPLACE, { recursive: true });
  fs.mkdirSync(UNKNOWN, { recursive: true });
  // «غير معروف» أسماء ملفاته فريدة فمش بتتعارض، بس محتاجة سقف: بنشيل اللي عدّى 7 أيام.
  try {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const f of fs.readdirSync(UNKNOWN)) {
      const fp = path.join(UNKNOWN, f);
      try { if (fs.statSync(fp).mtimeMs < cutoff) fs.rmSync(fp, { recursive: true, force: true }); } catch (e) {}
    }
  } catch (e) {}

  const groups = [], unknowns = [], problems = [];
  // بند 2.19.13: عدادات اللي اتحفظ فعلًا — الرسالة والإحصاء بيتقالوا منها،
  // مش من نية الحفظ.
  let savedPages = 0;          // صفحات اتكتبت في ملفات الطلبة
  let savedUnknownPages = 0;   // صفحات اتكتبت في «غير معروف»
  const deferred = [];        // طلاب محتاجين تأكيد استبدال — بنحفظ مكانهم عشان نكمّل من غير مسح تاني
  const tmpDirs = [];         // بند 2.19.6-د: كل مجلدات المسح المؤقتة — بتتنضف في الآخر
  let totalPages = 0;

  // الصور المنفصلة بتتعامل كدفعة واحدة بترتيب الرفع (زي الـPDF بالحرف)، وكل PDF لوحده.
  const imageFiles = files.filter(f => !isPdf(f.path));
  const pdfFiles = files.filter(f => isPdf(f.path));
  const batches = [];
  if (imageFiles.length) batches.push({ kind: 'images', list: imageFiles });
  for (const f of pdfFiles) batches.push({ kind: 'pdf', list: [f] });

  try {
    for (const b of batches) {
      const tmp = fs.mkdtempSync(path.join(UPLOADS, 'scan-'));
      tmpDirs.push(tmp);
      let r;
      try {
        if (b.kind === 'pdf') r = await scanner.scanBatch({ pdfBuffer: fs.readFileSync(b.list[0].path) }, { knownCodes, outDir: tmp, shouldStop, scanId: job.id });
        else r = await scanner.scanBatch({ files: b.list.map(f => f.path) }, { knownCodes, outDir: tmp, shouldStop, scanId: job.id });
      } catch (e) {
        problems.push(prettyProblem(b.list[0].originalname, String(e.message || e)));
        continue;
      }
      if (r && r.cancelled) {
        // المستخدم لغى: منحفظش ولا نلمّس حاجة. بننضّف مجلدات المسح المؤقتة بتاعتنا
        // بس — مجلدات «البديل»/«غير معروف» مش بنلمسها، ممكن يكون مسح تاني شغال
        // أو لسه بدأ وبيكتب فيها (كان بيمسح بدائل مسح جديد).
        for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
        return cancelReply();
      }
      if (!r.ok) { problems.push(prettyProblem(b.list[0].originalname, r.error || 'الملف مش مقروء')); continue; }
      totalPages += r.stats.pages;
      problems.push(...r.problems.map(x => prettyProblem(b.list.length === 1 ? b.list[0].originalname : '', x)));

      for (const g of r.groups) {
        // بند 2.19.15: الحفظ كان متزامن بالكامل، فمعالج طلب الإلغاء نفسه ما كانش
        // بياخد فرصة يشتغل لحد ما الحفظ يخلص — الإلغاء كان بيوصل بعد الرد.
        // بنتنازل عن الدور بين كل طالب، وبعدها بنفحص.
        await new Promise(r2 => setImmediate(r2));
        // بند 2.19.11: الإلغاء بيشتغل في مرحلة الحفظ كمان، بين طالب وطالب
        if (job.cancelled) {
          for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
          return cancelReply();
        }
        const st = byCode.get(g.code);
        const entry = {
          code: g.code, name: st ? st.name : '', grade: st ? st.grade : '', group: st ? st.group : '',
          pages: g.pages.length, files: g.files, duplicates: g.duplicates.length, saved: false
        };
        if (g.duplicates.length) {
          const dst = path.join(REPLACE, g.code.replace(/[^\w\u0600-\u06FF\-.]/g, '_'));
          // بنمسح مجلد الكود ده بس قبل ما نكتب فيه: يمنع إن صفحات من مسح قديم
          // تفضل جنب الصفحات الجديدة، ومن غير ما نلمس بدائل أي كود تاني.
          try { fs.rmSync(dst, { recursive: true, force: true }); } catch (e) {}
          fs.mkdirSync(dst, { recursive: true });
          // الملف الجديد اللي اتقرا (مش صفحات النسخة القديمة)
          const srcs = (g.dupFiles && g.dupFiles.length) ? g.dupFiles : g.files;
          for (let k = 0; k < srcs.length; k++) {
            const target = srcs.length > 1 ? g.code + '__p' + (k + 1) + '.jpg' : g.code + '.jpg';
            try { fs.copyFileSync(path.join(tmp, srcs[k]), path.join(dst, target)); } catch (e) {}
          }
          // بند 2.19.6: الكود اللي ظهر مرتين في نفس الملف مش «بديل» إلا لو الطالب
          // عنده صور محفوظة فعلًا. لو معندوش، دي أول نسخة بتتحفظ عادي — قبل كده
          // كانت بتستنى «استبدل» وماتتحفظش خالص لو المستخدم ماداسش.
          const existingNow = require('./lib/engine').imagePages(g.code);
          if (existingNow.length) {
            entry.replacement = true;
          } else {
            entry.duplicateInFile = g.duplicates.length;
            problems.push(g.code + ': ظهر أكتر من مرة في نفس الملف — اتحفظت أول نسخة، والنسخة التانية محفوظة في «البديل» لو حبيت تستبدلها');
          }
        }
        if (!dry && !entry.replacement) {
          const existing = require('./lib/engine').imagePages(g.code);
          if (existing.length && String((req.body && req.body.replace) || '') !== '1') {
            entry.needsConfirm = true;
            entry.existing = existing.length;
            groups.push(entry);
            deferred.push({ entry, tmp });
            continue;
          }
          const failedSave = saveScannedGroup(entry, tmp);
          for (const name of failedSave) problems.push(g.code + ': فشل حفظ الصفحة ' + name);
          // بند 2.19.13: ممنوع أي مسح يقول saved:true وهو مش حافظ. بنتأكد إن كل
          // صفحة ادّعينا إنها اتحفظت موجودة فعلًا في مجلد الطلبة.
          const missingNow = (entry.files || []).filter(n => { try { return !fs.existsSync(path.join(IMAGES, n)); } catch (e) { return true; } });
          if (missingNow.length || !(entry.files || []).length) {
            entry.saved = false;
            problems.push(g.code + ': الصفحات اتقرت بس ماتحفظتش في مجلد الطلبة (' + missingNow.length + ' من ' + (entry.files || []).length + ') — جرّب تمسح الملف تاني');
          } else {
            entry.saved = true;
            savedPages += entry.files.length;
          }
        }
        groups.push(entry);
      }

      for (const u of r.unknowns) {
        await new Promise(r2 => setImmediate(r2));   // بند 2.19.15: تنازل عشان طلب الإلغاء يتنفّذ
        // بند 2.19.14: الإلغاء كان ليه فجوة في الحلقة الأخيرة دي — إلغاء في نافذة
        // النسخ دي كان بيتم والمسح بيرجع ناجح. بقى بيتفحص قبل كل حزمة.
        if (job.cancelled) {
          for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
          return cancelReply();
        }
        // بند 2.17.9 (تقرير معاينة أحمد): حزمة «غير معروف» = الصفحة نفسها + الصفحات
        // اللي بعدها اللي مالهاش ملصق. كلهم بيتحفظوا في نفس الحزمة باسم <base>__x1, __x2
        // عشان يتربطوا مع بعض في خطوة واحدة وماتضيعش صفحة.
        const base = 'u' + Date.now().toString(36) + '_' + u.index;
        const ext = u.file ? path.extname(u.file) : '.jpg';
        const name = base + ext;
        if (u.file) {
          try { fs.copyFileSync(path.join(tmp, u.file), path.join(UNKNOWN, name)); savedUnknownPages++; } catch (e) {}
        }
        const extraNames = [];
        for (let k = 0; k < (u.extraFiles || []).length; k++) {
          const en = base + '__x' + (k + 1) + ext;
          try { fs.copyFileSync(path.join(tmp, u.extraFiles[k]), path.join(UNKNOWN, en)); extraNames.push(en); savedUnknownPages++; } catch (e) {}
        }
        const pkgPages = (u.pages && u.pages.length ? u.pages : [u.index]).map(x => x + 1);
        unknowns.push({
          id: u.file ? name : '',
          page: u.index + 1,
          pages: pkgPages,
          count: pkgPages.length,
          files: u.file ? [name].concat(extraNames) : extraNames,
          extraImgs: extraNames.map(n => '/api/qr/unknown/' + encodeURIComponent(n)),
          reason: u.reason,
          hint: u.hint || '',
          code: u.code || '',
          img: u.file ? ('/api/qr/unknown/' + encodeURIComponent(name)) : ''
        });
      }
    }
  } finally {
    for (const f of files) { try { fs.unlinkSync(f.path); } catch (e) {} }
  }

  // بند 2.19.14: حارس أخير — لو الإلغاء وصل في أي لحظة قبل السطر ده، ممنوع
  // نرجع نجاح. الرسالة بتقول اللي اتحفظ فعلًا.
  if (job.cancelled) {
    for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
    return cancelReply();
  }

  // نتيجة المسح بتتحفظ لو فيه طلاب مستنيين تأكيد الاستبدال — عشان التأكيد يكمّل من غير رفع ولا مسح تاني
  let scanId = '';
  if (deferred.length && !dry) {
    sweepScanSessions();
    scanId = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    scanSessions.set(scanId, { at: Date.now(), deferred, groups, unknowns, problems, totalPages });
  }

  finishScanJob(job);
  // بند 2.19.6-د: تنضيف مجلدات المسح المؤقتة — اللي محفوظة لجلسة تأكيد بس هي اللي بتفضل
  const keepTmp = new Set(deferred.map(d => d.tmp));
  for (const d of tmpDirs) {
    if (keepTmp.has(d)) continue;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {}
  }
  res.json({
    ok: true, dry, pages: totalPages, groups,
    scanId,
    unknowns: unknowns.slice(0, 400),
    problems: problems.slice(0, 60),
    stats: {
      students: groups.filter(g => !g.replacement).length,
      pagesMatched: groups.filter(g => !g.replacement).reduce((a, g) => a + g.pages, 0),
      replacements: groups.filter(g => g.replacement).length,
      unknown: unknowns.length,
      unknownPages: unknowns.reduce((a, u) => a + (u.count || 1), 0)
    }
  });
});

// تأكيد الاستبدال من غير ما نرفع الملف ونمسحه تاني
app.post('/api/qr/scan/confirm', (req, res) => {
  const id = String((req.body && req.body.scanId) || '');
  const sess = id ? scanSessions.get(id) : null;
  if (!sess || Date.now() - sess.at > SCAN_SESSION_MS) {
    if (id) dropScanSession(id);
    return res.status(410).json({ error: 'نتيجة المسح دي انتهت — ارفع الملف تاني', gone: true });
  }
  for (const d of sess.deferred) {
    for (const name of saveScannedGroup(d.entry, d.tmp)) sess.problems.push(d.entry.code + ': فشل حفظ الصفحة ' + name);
    d.entry.saved = true;
    d.entry.needsConfirm = false;
  }
  const groups = sess.groups, unknowns = sess.unknowns, problems = sess.problems;
  dropScanSession(id);   // بند 2.19.6-د: بيتولى تنضيف المجلدات المؤقتة كمان
  res.json({
    ok: true, dry: false, pages: sess.totalPages, groups, scanId: '',
    unknowns: unknowns.slice(0, 400),
    problems: problems.slice(0, 60),
    stats: {
      students: groups.filter(g => !g.replacement).length,
      pagesMatched: groups.filter(g => !g.replacement).reduce((a, g) => a + g.pages, 0),
      replacements: groups.filter(g => g.replacement).length,
      unknown: unknowns.length,
      unknownPages: unknowns.reduce((a, u) => a + (u.count || 1), 0)
    }
  });
});

// استبدال صور طالب بالملف الجديد اللي اتقرا في آخر مسح
app.post('/api/qr/replace', (req, res) => {
  const code = String((req.body && req.body.code) || '');
  if (!code) return res.status(400).json({ error: 'اكتب الكود' });
  const src = path.join(store.dataDir('replace'), code.replace(/[^\w\u0600-\u06FF\-.]/g, '_'));
  if (!fs.existsSync(src)) return res.status(404).json({ error: 'مفيش ملف بديل محفوظ للكود ده' });
  // بند 2.19.15: البديل مالهوش صلاحية، فبديل قديم من مسح قديم كان ممكن يطمس
  // شيتات أحدث. بقى له سقف زمني واضح.
  try {
    const st = fs.statSync(src);
    if (Date.now() - st.mtimeMs > REPLACE_MAX_MS) {
      return res.status(410).json({ error: 'البديل ده قديم (أكتر من ' + Math.round(REPLACE_MAX_MS / 3600000) + ' ساعة) — امسح الورقة تاني عشان يتجدد' });
    }
  } catch (e) {}
  for (const old of fs.readdirSync(IMAGES)) {
    const b = old.replace(/\.[^.]+$/, '');
    if (b === code || b.indexOf(code + '__p') === 0) {
      try { fs.unlinkSync(path.join(IMAGES, old)); } catch (e) {}
    }
  }
  let n = 0;
  for (const f of fs.readdirSync(src)) {
    try { fs.copyFileSync(path.join(src, f), path.join(IMAGES, f)); n++; } catch (e) {}
  }
  res.json({ ok: true, code, files: n });
});

// ربط صفحة «غير معروف» بطالب بإيد المستخدم
// بند 2.15: صورة صفحة «غير معروف» — بتتعرض في القايمة عشان تتأكد بعينك قبل الربط
app.get('/api/qr/unknown/:id', (req, res) => {
  const src = path.join(store.dataDir('unknown'), path.basename(req.params.id));
  if (!fs.existsSync(src)) return res.status(404).send('مش موجودة');
  res.sendFile(src);
});

// بند 2.17.9 (تقرير معاينة أحمد): نفس صفحة «غير معروف» كانت بتتربط مرتين لو الزر
// اتضرب مرتين (نقر مزدوج) أو Enter اتضرب مرتين — صفحة مكررة في شيت الطالب.
// الحل: سجل ربط لكل حزمة + مطابقة بصمة الصورة (md5) قبل أي نسخ. الربط التاني
// بيرجع «متربطة قبل كده» ومابيضيفش أي صفحة.
function unknownDir() { return store.dataDir('unknown'); }
function linkedFile() { return path.join(unknownDir(), '_linked.json'); }
function readLinked() {
  try {
    const doc = JSON.parse(fs.readFileSync(linkedFile(), 'utf8'));
    return doc && typeof doc === 'object' ? doc : {};
  } catch (e) { return {}; }
}
function writeLinked(doc) {
  try {
    const f = linkedFile();
    fs.writeFileSync(f + '.tmp', JSON.stringify(doc, null, 1));
    fs.renameSync(f + '.tmp', f);
  } catch (e) { /* السجل مساعد بس — لو فشل، بصمة الصورة لسه بتمنع التكرار */ }
}
function md5Of(file) {
  try { return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex'); } catch (e) { return ''; }
}
function reEsc(x) { return String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// كل صفحات الحزمة: الصفحة الأساسية + الصفحات الإضافية اللي بعدها (__x1, __x2 ...)
function unknownPackageFiles(id) {
  const dir = unknownDir();
  const base = path.basename(String(id || ''));
  if (!base || !fs.existsSync(path.join(dir, base))) return [];
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let all = [];
  try { all = fs.readdirSync(dir); } catch (e) { all = []; }
  const rx = new RegExp('^' + reEsc(stem) + '__x(\\d+)' + reEsc(ext) + '$');
  const extras = all
    .filter(f => rx.test(f))
    .sort((a, b) => Number(a.match(/__x(\d+)/)[1]) - Number(b.match(/__x(\d+)/)[1]));
  return [base].concat(extras);
}

app.post('/api/qr/assign', (req, res) => {
  const id = String((req.body && req.body.id) || '');
  const code = String((req.body && req.body.code) || '').trim();
  if (!id || !code) return res.status(400).json({ error: 'محتاج الصفحة والكود' });
  const st = store.students().find(s => s.code === code);
  if (!st) return res.status(404).json({ error: 'الكود مش موجود في قايمة الطلاب' });
  const base = path.basename(id);
  if (!fs.existsSync(path.join(unknownDir(), base))) return res.status(404).json({ error: 'الصفحة مش موجودة' });

  const pkgKey = base.replace(/\.[^.]+$/, '');
  const linked = readLinked();
  if (linked[pkgKey]) {
    const prev = linked[pkgKey];
    // لو صفحات الربط القديم لسه موجودة عند الطالب، ده تكرار ومابنضيفش حاجة.
    // لو اتشالت (استبدال صور الطالب أو مسح الصور)، بنسمح بالربط من جديد
    // عشان غلطة الربط تبقى قابلة للتصحيح من غير ما نعمل طريق مسدود.
    const stillThere = (prev.files || []).some(f => { try { return fs.existsSync(path.join(IMAGES, f)); } catch (e) { return false; } });
    if (stillThere) {
      return res.json({
        ok: true, already: true, code: prev.code, files: prev.files || [],
        pages: (prev.files || []).length,
        note: 'الصفحة دي كانت اتربطت بالطالب ' + prev.code + ' — مفيش حاجة اتضافت'
      });
    }
  }

  // بصمات صفحات الطالب المحفوظة — عشان نفس الصورة ماتتحفظش مرتين
  let images = [];
  try { images = fs.readdirSync(IMAGES); } catch (e) { images = []; }
  const seen = new Set();
  const pageNo = { max: 0 };
  const rxP = new RegExp('^' + reEsc(st.code) + '__p(\\d+)$');
  for (const f of images) {
    const b = f.replace(/\.[^.]+$/, '');
    if (b === st.code) { pageNo.max = Math.max(pageNo.max, 1); const h = md5Of(path.join(IMAGES, f)); if (h) seen.add(h); }
    else {
      const m = rxP.exec(b);
      if (m) { pageNo.max = Math.max(pageNo.max, Number(m[1])); const h = md5Of(path.join(IMAGES, f)); if (h) seen.add(h); }
    }
  }

  const srcs = unknownPackageFiles(base);
  const saved = [];
  for (const s of srcs) {
    const full = path.join(unknownDir(), s);
    const h = md5Of(full);
    if (h && seen.has(h)) continue;          // نفس الصورة موجودة عند الطالب بالفعل
    const ext = path.extname(full) || '.jpg';
    pageNo.max += 1;
    const name = pageNo.max <= 1 ? st.code + ext : st.code + '__p' + pageNo.max + ext;
    try { fs.copyFileSync(full, path.join(IMAGES, name)); } catch (e) {
      const ar = arError(e, 'حصل خطأ غير متوقع في البرنامج');
      return res.status(500).json({ error: ar.error, code: ar.code });
    }
    if (h) seen.add(h);
    saved.push(name);
  }

  linked[pkgKey] = { code: st.code, files: saved, at: Date.now() };
  writeLinked(linked);
  if (!saved.length) {
    return res.json({ ok: true, already: true, code: st.code, files: [], pages: 0, note: 'الصفحة دي محفوظة عند الطالب بالفعل — مفيش حاجة اتضافت' });
  }
  res.json({ ok: true, code: st.code, file: saved[0], files: saved, pages: saved.length });
});

// بند 2.17.5 (شكوى أحمد): أسماء الملفات الداخلية زي «pdf00000000-00000000-1»
// مش مفيدة في الشاشة. بنحوّلها لكلام مفهوم، وبنعيد صياغة التحذيرات بشكل
// «صفحة 1 من الملف المرفوع: ...» بدل «pdf...-1: صفحة 1: ...».
// بند 2.17.7 (ملاحظة أحمد): اسم الملف العربي بيوصل من multer بترميز latin1،
// فيظهر «Ø§ÙØªØÙØ§Ù». بنصلّحه: بنعيد تفسير البايتات كـUTF-8 لو النص مش سليم.
function fixUploadName(n) {
  let s = String(n == null ? '' : n);
  // ممكن الاسم يوصل مشوّه مرة أو مرتين (حسب مين قرا الاسم قبله) — بنصلّح لحد ما يبقى سليم
  for (let i = 0; i < 3; i++) {
    if (!/[^\x00-\x7F]/.test(s)) break;                 // إنجليزي عادي
    if (/[\u0600-\u06FF]/.test(s)) break;               // عربي سليم
    // لو فيه حرف فوق U+00FF يبقى النص يونيكود سليم مش مشوّه. من غير الشرط ده،
    // الإيموجي في أول الاسم (زوج surrogate) كان بيتقصّ لبايت واحد: «😀5.jpg» ← «=\x005.jpg»
    if (/[^\x00-\xFF]/.test(s)) break;
    let dec = null;
    try { dec = Buffer.from(s, 'latin1').toString('utf8'); } catch (e) { break; }
    if (!dec || dec === s || dec.indexOf('\uFFFD') !== -1) break;
    s = dec;
  }
  return s;
}

function prettyName(n) {
  const s = fixUploadName(n).trim();
  if (!s) return 'الملف المرفوع';
  if (/^pdf[0-9a-z]{4,}(-\d+)*(\.\w+)?$/i.test(s)) return 'الملف المرفوع';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(s)) return 'الملف المرفوع';
  if (/^\d{10,}/.test(s)) return 'الملف المرفوع';
  return s;
}
function prettyProblem(name, text) {
  const nm = prettyName(name);
  const t = String(text == null ? '' : text);
  const m = /^صفحة\s*(\d+)\s*:\s*([\s\S]*)$/.exec(t);
  if (m) return 'صفحة ' + m[1] + ' من ' + nm + ': ' + m[2];
  return nm + ': ' + t;
}

// بند 2.17.7 (شكوى أحمد: الفولدر لسه فيه ملفات كتير): التنضيف بقى بيحصل عند
// تشغيل البرنامج كمان، مش بس بعد التحديث — لأن اللي بينفّذ التحديث نسخة قديمة
// من update.js، فأي تنضيف جديد فيها بيبدأ يشتغل من التحديث اللي بعده.
try {
  const upd = require('./lib/update');
  if (upd && typeof upd.tidyUpdateNotes === 'function') upd.tidyUpdateNotes(path.join(__dirname, '..'));
} catch (e) { /* التنضيف مش حرج — البرنامج بيفتح عادي */ }

// ---------- أخطاء الرفع والمسارات: رسالة عربية بحجم الملف والحد الأقصى ----------
// قبل كده أي ملف أكبر من الحد كان بيرجع صفحة خطأ إنجليزي فيها stack trace.
function mbText(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return '';
  const mb = n / (1024 * 1024);
  const rounded = Math.abs(mb - Math.round(mb)) < 0.05 ? Math.round(mb) : Math.round(mb * 10) / 10;
  return String(rounded) + ' ميجا';
}

// ---------- مسارات التصحيح ----------
// ===================== التصحيح =====================
// جزء التصحيح: نموذج الإجابة ودرجات الأسئلة، ورق الطلبة، حزمة التصحيح،
// استيراد الدرجات والصور المصححة، والكشف النهائي.

function gradingSession(id) {
  const s = grading.getSession(String(id || ''));
  if (!s) { const e = new Error('الامتحان مش موجود — يمكن اتمسح'); e.status = 404; throw e; }
  return s;
}

function gradingSummary(s) {
  const imported = s.students.filter(x => x.result);
  const warn = imported.filter(x => x.result.warnings && x.result.warnings.length);
  return {
    id: s.id, title: s.title, grade: s.grade, group: s.group,
    active: !!s.activeForSend,
    students: s.students.length,
    withPages: s.students.filter(x => (x.pages || []).length).length,
    imported: imported.length,
    warnings: warn.length,
    questions: s.questions.length,
    max: grading.totalMax(s),
    packageAt: s.package ? s.package.at : 0,
    parts: s.package ? s.package.parts : []
  };
}

// ورقة الإجابة القابلة للتصحيح التلقائي (اختيارية): قالب جاهز + تصحيح محلي للموضوعي
app.get('/api/answersheet/template', (req, res) => {
  res.sendFile(path.join(__dirname, 'assets', 'answer-sheet-template.png'));
});
app.post('/api/answersheet/grade', uploadLimit(UP_MAX), ensureUploadDirs, up.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: 'مفيش صورة ورقة' });
    let key = {};
    try { key = JSON.parse(req.body.key || '{}'); } catch (e) { return res.status(400).json({ ok: false, error: 'نموذج الإجابة مش JSON سليم' }); }
    const cropDir = store.dataDir('answersheet-crops');
    const result = await answerSheet.gradeSheet(req.file.path, key,
      { code: req.body.code, session: req.body.session, cropDir });
    res.json({ ok: true, result });
  } catch (e) { next(e); }
});

// كشف علامات ورقة الامتحان + هوية الطالب (اختيارية 2.20.13)
app.get('/api/markdetect/sheet', async (req, res, next) => {
  try {
    const exam = String(req.query.exam || ''), student = String(req.query.student || '');
    const page = parseInt(req.query.page || '1', 10);
    if (!exam || !student || ![1, 2].includes(page)) {
      return res.status(400).json({ ok: false, error: 'محتاج exam وstudent وpage (1 أو 2)' });
    }
    const buf = await markDetect.stampSheet(exam, student, page);
    res.type('png').send(buf);
  } catch (e) { next(e); }
});
const markSessions = new Map();
app.post('/api/markdetect/grade', uploadLimit(UP_MAX), ensureUploadDirs, up.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: 'مفيش صورة ورقة' });
    const exam = String(req.body.exam || '');
    if (!exam) return res.status(400).json({ ok: false, error: 'محتاج كود الامتحان exam' });
    let registry = {};
    try { registry = JSON.parse(req.body.registry || '{}'); } catch (e) {
      return res.status(400).json({ ok: false, error: 'سجل الطلاب مش JSON سليم' });
    }
    if (!markSessions.has(exam)) markSessions.set(exam, new markDetect.MarkSession(exam, registry));
    const session = markSessions.get(exam);
    Object.assign(session.registry, registry);
    const result = await session.submit(req.file.path, {
      expectedStudent: req.body.expectedStudent || null,
      expectedPage: req.body.expectedPage ? parseInt(req.body.expectedPage, 10) : null,
      cropDir: store.dataDir('markdetect-crops')
    });
    res.json({ ok: true, result });
  } catch (e) { next(e); }
});

app.get('/api/grading/list', (req, res) => {
  res.json({ ok: true, sessions: grading.listSessions(), activeId: grading.indexDoc().activeId || '' });
});

app.post('/api/grading/create', (req, res, next) => {
  try {
    const b = req.body || {};
    const s = grading.createSession({ title: b.title, grade: b.grade, group: b.group });
    res.json({ ok: true, session: s, summary: gradingSummary(s) });
  } catch (e) { next(e); }
});

app.post('/api/grading/delete', (req, res, next) => {
  try {
    const id = String((req.body || {}).id || '');
    gradingSession(id);
    databackup.before('grading-delete');
    grading.deleteSession(id);
    res.json({ ok: true, sessions: grading.listSessions() });
  } catch (e) { next(e); }
});

app.post('/api/grading/activate', (req, res, next) => {
  try {
    const id = String((req.body || {}).id || '');
    const s = grading.setActiveForSend(id);
    res.json({ ok: true, summary: gradingSummary(s) });
  } catch (e) { next(e); }
});

app.post('/api/grading/deactivate', (req, res, next) => {
  try { grading.deactivateAll(); res.json({ ok: true }); } catch (e) { next(e); }
});

app.get('/api/grading/session', (req, res, next) => {
  try {
    const s = gradingSession(req.query.id);
    const rows = gradingExport.rowsOf(s);
    const index = imageops.pageIndex();
    const stale = (st) => st.result && !grading.resultCurrent(st, index);
    res.json({
      ok: true,
      session: {
        id: s.id, title: s.title, grade: s.grade, group: s.group, activeForSend: !!s.activeForSend,
        sections: s.sections, questions: s.questions, keyFiles: s.keyFiles,
        package: s.package || null, lastImport: s.lastImport || null,
        max: grading.totalMax(s), createdAt: s.createdAt
      },
      students: s.students.map((st, i) => ({
        code: st.code, name: st.name, grade: st.grade, group: st.group,
        pages: (st.pages || []).length, status: st.status,
        error: stale(st) ? 'الورق اتغيّر بعد التصحيح — الدرجة دي مش هتتبعت معاه' : (st.error || ''),
        graded: (st.gradedPages || []).length,
        total: rows[i].total, max: rows[i].max, percent: rows[i].percent, state: rows[i].state,
        warnings: st.result ? (st.result.warnings || []) : []
      })),
      job: gradingPkg.jobState(s.id),
      summary: gradingSummary(s)
    });
  } catch (e) { next(e); }
});

app.post('/api/grading/sections', (req, res, next) => {
  try {
    const b = req.body || {};
    const s = grading.setSections(String(b.id || ''), b.sections || []);
    res.json({ ok: true, session: { sections: s.sections, questions: s.questions, max: grading.totalMax(s) }, dropped: s.droppedResults || 0 });
  } catch (e) { next(e); }
});

app.post('/api/grading/question', (req, res, next) => {
  try {
    const b = req.body || {};
    const s = grading.setQuestion(String(b.id || ''), b.no, { mark: b.mark, correct: b.correct, label: b.label });
    const regraded = b.mark !== undefined || b.correct !== undefined ? gradingImport.regrade(s.id) : 0;
    res.json({ ok: true, questions: s.questions, max: grading.totalMax(s), regraded });
  } catch (e) { next(e); }
});

app.post('/api/grading/approve', (req, res, next) => {
  try {
    const id = String((req.body || {}).id || '');
    gradingSession(id);
    res.json({ ok: true, approved: gradingImport.approve(id) });
  } catch (e) { next(e); }
});

// ورق الطلبة: بييجي من نتيجة المسح اللي المسار /api/qr/scan حفظها
app.post('/api/grading/add-students', (req, res, next) => {
  try {
    const b = req.body || {};
    const id = String(b.id || '');
    gradingSession(id);
    const out = grading.addStudents(id, b.codes || []);
    res.json(Object.assign({ ok: true }, out));
  } catch (e) { next(e); }
});

app.post('/api/grading/refresh-pages', (req, res, next) => {
  try {
    const id = String((req.body || {}).id || '');
    const s = grading.refreshPages(id);
    res.json({ ok: true, students: s.students.length, withPages: s.students.filter(x => (x.pages || []).length).length });
  } catch (e) { next(e); }
});

app.post('/api/grading/remove-student', (req, res, next) => {
  try {
    const b = req.body || {};
    const s = grading.removeStudent(String(b.id || ''), String(b.code || ''));
    res.json({ ok: true, students: s.students.length });
  } catch (e) { next(e); }
});

// نموذج الإجابة (PDF أو صور) — بيتحفظ مع الحزمة عشان Instinct يشوفه
app.post('/api/grading/key', uploadLimit(EXAM_MAX), ensureUploadDirs, examUp.single('file'), (req, res, next) => {
  try {
    const id = String((req.body || {}).id || '');
    gradingSession(id);
    if (!req.file) return res.status(400).json({ error: 'مفيش ملف' });
    const buf = fs.readFileSync(req.file.path);
    try { fs.unlinkSync(req.file.path); } catch (e) {}
    const files = gradingPkg.saveKeyFile(id, req.file.originalname || 'answer-key', buf);
    res.json({ ok: true, keyFiles: files });
  } catch (e) { next(e); }
});

app.get('/api/grading/key', (req, res, next) => {
  try {
    const id = String(req.query.id || '');
    const p = gradingPkg.keyFilePath(id, String(req.query.name || ''));
    if (!p) return res.status(404).send('الملف مش موجود');
    res.sendFile(p);
  } catch (e) { next(e); }
});

app.post('/api/grading/key/delete', (req, res, next) => {
  try {
    const b = req.body || {};
    const files = gradingPkg.removeKeyFile(String(b.id || ''), String(b.name || ''));
    res.json({ ok: true, keyFiles: files });
  } catch (e) { next(e); }
});

// حزمة التصحيح: الشغل بيبدأ في الخلفية والواجهة بتسأل عن الحالة (شريط الحالة)
app.post('/api/grading/package', (req, res, next) => {
  try {
    const id = String((req.body || {}).id || '');
    gradingSession(id);
    const s = grading.refreshPages(id);   // الورق ممكن يكون اترفع بعد إضافة الطلاب للامتحان
    if (!s.questions.length) return res.status(400).json({ error: 'لسه مفيش أسئلة — حدّد عدد الأسئلة ودرجاتها الأول' });
    if (!s.students.some(st => (st.pages || []).length)) return res.status(400).json({ error: 'لسه مفيش أوراق طلبة — ارفع ورق الطلبة الأول' });
    const cur = gradingPkg.jobState(id);
    if (cur && cur.phase === 'work') return res.status(409).json({ error: 'فيه شغل شغال على نفس الامتحان (' + (cur.message || cur.kind) + ') — استنى يخلص' });
    res.json({ ok: true, started: true });
    gradingPkg.buildPackage(id).catch(e => {
      startlog.write('حزمة التصحيح فشلت: ' + ((e && e.message) || e));
    });
  } catch (e) { next(e); }
});

app.get('/api/grading/download', (req, res, next) => {
  try {
    const id = String(req.query.id || '');
    const p = gradingPkg.packagePath(id, String(req.query.name || ''));
    if (!p) return res.status(404).send('الملف مش موجود — ابني الحزمة تاني');
    res.download(p);
  } catch (e) { next(e); }
});

app.get('/api/grading/template', (req, res, next) => {
  try {
    const s = gradingSession(req.query.id);
    const body = JSON.stringify(gradingPkg.returnTemplate(s, s.students), null, 1);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="grades-return-' + s.id + '.json"');
    res.send(body);
  } catch (e) { next(e); }
});

app.get('/api/grading/status', (req, res, next) => {
  try {
    const s = gradingSession(req.query.id);
    res.json({ ok: true, job: gradingPkg.jobState(s.id), summary: gradingSummary(s) });
  } catch (e) { next(e); }
});

// استيراد ملف الرجوع (JSON) — الدرجات والعلامات، والحساب هنا
app.post('/api/grading/import', uploadLimit(UP_MAX), ensureUploadDirs, up.array('files', 30), fixNames, async (req, res, next) => {
  try {
    const id = String((req.body || {}).id || '');
    gradingSession(id);
    const files = (req.files || []).map(f => {
      let text = '';
      try { text = fs.readFileSync(f.path, 'utf8'); } catch (e) { text = ''; }
      try { fs.unlinkSync(f.path); } catch (e) {}
      return { name: f.originalname || 'return.json', text };
    });
    if (!files.length && (req.body || {}).text) files.push({ name: 'لصق', text: String(req.body.text) });
    if (!files.length) return res.status(400).json({ error: 'مفيش ملف رجوع' });
    const out = await gradingImport.importResults(id, files);
    res.json(out);
  } catch (e) { next(e); }
});

// مكان العلامات على الورق (الواجهة بترسمها على canvas)
app.get('/api/grading/overlay', (req, res, next) => {
  try {
    const id = String(req.query.id || '');
    gradingSession(id);
    res.json({ ok: true, tasks: gradingImport.overlayTasks(id) });
  } catch (e) { next(e); }
});

// الصفحة الأصلية للطالب (الواجهة بتحمّلها وترسم عليها)
app.get('/api/grading/page', (req, res, next) => {
  try {
    const id = String(req.query.id || '');
    const s = gradingSession(id);
    const st = s.students.find(x => x.code === String(req.query.code || ''));
    if (!st) return res.status(404).send('الطالب مش في الامتحان');
    const n = Math.max(1, Number(req.query.page) || 1);
    const file = (st.pages || [])[n - 1];
    if (!file) return res.status(404).send('الصفحة مش موجودة');
    res.sendFile(path.join(IMAGES, file));
  } catch (e) { next(e); }
});

// الصورة المصححة (بعد الرسم) — دي اللي بتتعرض وبتتبعت
app.get('/api/grading/graded', (req, res, next) => {
  try {
    const id = String(req.query.id || '');
    const p = gradingImport.gradedPath(id, String(req.query.code || ''), req.query.page);
    if (!p) return res.status(404).send('مفيش صورة مصححة');
    res.sendFile(p);
  } catch (e) { next(e); }
});

app.post('/api/grading/graded', uploadLimit(UP_MAX), ensureUploadDirs, up.single('image'), (req, res, next) => {
  try {
    const b = req.body || {};
    const id = String(b.id || '');
    gradingSession(id);
    if (!req.file) return res.status(400).json({ error: 'مفيش صورة' });
    const buf = fs.readFileSync(req.file.path);
    try { fs.unlinkSync(req.file.path); } catch (e) {}
    const out = gradingImport.saveGraded(id, String(b.code || ''), b.page, buf, req.file.mimetype, String(b.rev || ''));
    res.json(out);
  } catch (e) { next(e); }
});

// تقدم الرسم — الواجهة بتقول اللي خلص فعلًا (العداد في شريط الحالة)
app.post('/api/grading/render-progress', (req, res, next) => {
  try {
    const b = req.body || {};
    const id = String(b.id || '');
    gradingSession(id);
    const done = Number(b.done) || 0;
    const total = Number(b.total) || 0;
    let job = gradingPkg.jobState(id);
    if (b.start || !job || job.kind !== 'render' || job.phase !== 'work') {
      job = gradingPkg.jobStart(id, 'render', total, 'جاري رسم العلامات');
    }
    gradingPkg.jobStep(id, done, 'جاري التصحيح ' + done + ' من ' + total);
    if (done >= total && total > 0) gradingPkg.jobEnd(id, '', 'تم التصحيح');
    res.json({ ok: true, job: gradingPkg.jobState(id) });
  } catch (e) { next(e); }
});

// تعديل يدوي لطالب واحد (لو حصلت مشكلة في ورقة)
app.post('/api/grading/manual', (req, res, next) => {
  try {
    const b = req.body || {};
    const id = String(b.id || '');
    const s = gradingSession(id);
    const st = s.students.find(x => x.code === String(b.code || ''));
    if (!st) return res.status(404).json({ error: 'الطالب مش في الامتحان' });
    const out = gradingImport.importResults(id, [{ name: 'تعديل يدوي', text: JSON.stringify({ schema: grading.SCHEMA, session: id, students: [{ code: st.code, answers: b.answers || {}, essays: b.essays || {}, marks: b.marks || [] }] }) }]);
    res.json(out);
  } catch (e) { next(e); }
});

app.post('/api/grading/export', async (req, res, next) => {
  try {
    const b = req.body || {};
    const id = String(b.id || '');
    const s = gradingSession(id);
    if (!s.students.some(x => x.result)) return res.status(400).json({ error: 'لسه مفيش درجات — استورد ملف الرجوع الأول' });
    const kind = String(b.kind || 'excel');
    const file = kind === 'pdf' ? await gradingExport.buildPdf(id) : gradingExport.buildExcel(id);
    res.json({ ok: true, file: path.basename(file), url: '/download/' + encodeURIComponent(path.basename(file)) });
  } catch (e) { next(e); }
});

// الكشف النهائي
app.get('/api/grading/sheet', (req, res, next) => {
  try {
    const s = gradingSession(req.query.id);
    res.json({ ok: true, rows: gradingExport.rowsOf(s), questions: s.questions, max: grading.totalMax(s), title: s.title });
  } catch (e) { next(e); }
});

app.use((err, req, res, next) => {
  const code = String((err && err.code) || '');
  const type = String((err && err.type) || '');
  const maxBytes = Number(req.zakaUploadLimit) || 0;
  const received = Number((req.headers && req.headers['content-length']) || 0);
  let status = 500;
  let msg = '';
  if (code === 'LIMIT_FILE_SIZE') {
    status = 413;
    msg = 'الملف أكبر من الحد الأقصى' + (maxBytes ? ' (' + mbText(maxBytes) + ')' : '') +
      (received ? '، وحجم الملف اللي بتحاول ترفعه ' + mbText(received) : '') +
      '. صغّر الملف أو ارفعه على دفعات.';
  } else if (code === 'LIMIT_FILE_COUNT') {
    status = 413;
    msg = 'عدد الملفات أكبر من الحد المسموح في المرة الواحدة. ارفعهم على دفعات أصغر.';
  } else if (code === 'LIMIT_PART_COUNT' || code === 'LIMIT_FIELD_COUNT' || code === 'LIMIT_FIELD_KEY' || code === 'LIMIT_FIELD_VALUE') {
    status = 413;
    msg = 'بيانات الرفع أكبر من المسموح. جرّب ترفع ملفات أقل في المرة الواحدة.';
  } else if (code === 'LIMIT_UNEXPECTED_FILE') {
    status = 400;
    msg = 'فيه ملف وصل في خانة مش متوقعة — جرّب ترفعه تاني من نفس الزرار.';
  } else if (type === 'entity.too.large') {
    status = 413;
    msg = 'البيانات المرسلة أكبر من الحد الأقصى' + (err.limit ? ' (' + mbText(err.limit) + ')' : '') +
      (err.length ? '، وحجم اللي وصل ' + mbText(err.length) : '') + '. صغّر الطلب أو اعمله على خطوات.';
  } else if (type === 'entity.parse.failed') {
    status = 400;
    msg = 'البيانات المرسلة مش صحيحة (JSON) — جرّب تاني.';
  } else {
    const ar = arError(err, 'حصل خطأ غير متوقع في البرنامج');
    status = (Number(err && err.status) >= 400 && Number(err && err.status) < 600) ? Number(err.status) : 500;
    msg = ar.error;
    // التفاصيل التقنية (stack) بتتكتب في الكونسول بس، مش على الشاشة
    console.error('[route-error]', (err && err.stack) || err);
  }
  if (res.headersSent) return next(err);
  res.status(status).json({ error: msg, code: code || type || 'ERR' });
});

// ---------- بدء السيرفر ----------
// بند 2.19.3: السيرفر بقى يعلن إنه جاهز أول ما يرد، والمهام التقيلة (مكتبة واتساب،
// استرجاع الجلسات، منع النوم، الاختصار) بتتنفّذ بعد كده بشوية — قبل كده كانت بتتنفّذ
// في نفس اللحظة، وأول فتح للصفحة كان ممكن يتعلّق (خصوصًا أول تشغيل بعد تحديث).
let heavyStarted = false;
function heavyStart() {
  if (heavyStarted) return;
  heavyStarted = true;
  (async () => {
    // تحميل مكتبة واتساب الأول (7.x ESM — بنحمّلها بـimport)، ولو فشلت بنرجع لنسخة 6
    try { await require('./lib/sessions').initBaileys(); }
    catch (e) { console.error('baileys: ' + e.message); startlog.write('مكتبة واتساب ماحملتش: ' + ((e && e.message) || e)); }
    try { require('./lib/engine').checkFlights(); } catch (e) { startlog.write('مراجعة الرسايل المعلقة فشلت: ' + ((e && e.message) || e)); }
    try { await autoRestore(store.config().senders); }
    catch (e) { startlog.write('استرجاع جلسات واتساب فشل: ' + ((e && e.message) || e)); }
    // منع النوم: البرنامج هو اللي بيشغّله وبيقفله، مش ملف START
    try { if (store.config().keepAwake !== false) keepawake.start(); } catch (e) {}
    // الاختصار بيتظبط في عملية لوحده: spawnSync هنا كان بيوقف السيرفر عن الرد لحد 30 ثانية
    try {
      const { spawn } = require('child_process');
      const c = spawn(process.execPath, [path.join(__dirname, 'lib', 'shortcut-cli.js')], { detached: true, stdio: 'ignore', windowsHide: true });
      c.on('error', () => {});
      if (c.unref) c.unref();
    } catch (e) {}
  })();
}

const server = app.listen(PORT, '127.0.0.1', () => {
  startlog.setReady();
  startlog.write('السيرفر رد على http://127.0.0.1:' + PORT + ' — جاهز');
  console.log('بوسطجي running on http://127.0.0.1:' + PORT);
  // تأخير بسيط: أول فتح للصفحة يبقى فورًا
  setTimeout(heavyStart, 1200);
  databackup.start((m) => startlog.write(m));
  // بند 2.20.1: مؤقت الترحيب التاني — بيبعت لوحده للي مردش بعد الأيام
  try { require('./lib/welcomeauto').start((m) => startlog.write(m)); } catch (e) { startlog.write('مؤقت الترحيب ماشتغلش: ' + ((e && e.message) || e)); }
});

// لو النافذة السودة اتقفلت، البرنامج يقفل معاها (مايفضلش شغال في الخفاء واخد البورت)
const PARENT_PID = Number(process.env.ZAKA_PARENT_PID || 0);
if (PARENT_PID > 0) {
  const t = setInterval(() => {
    try { process.kill(PARENT_PID, 0); }
    catch (e) { startlog.write('النافذة اتقفلت — البرنامج بيقفل معاها'); process.exit(0); }
  }, 4000);
  if (t.unref) t.unref();
}

// لما البرنامج يقفل، مساعد منع النوم يقفل معاه
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { keepawake.stop(); } catch (e) {}
}
process.on('exit', shutdown);
process.on('SIGINT', () => { shutdown(); process.exit(0); });
process.on('SIGTERM', () => { shutdown(); process.exit(0); });
process.on('SIGHUP', () => { shutdown(); process.exit(0); });

// لو المنفذ مستخدم: رسالة عربية واضحة في النافذة السودة والسجل، وكود خروج مميز
// عشان START.bat يقول للمستخدم السبب بدل شاشة بيضا في المتصفح
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    const msg = 'البورت ' + PORT + ' مشغول — فيه نسخة تانية من البرنامج شغالة (أو برنامج تاني واخد البورت). اقفلها وجرّب تاني.';
    startlog.write('فشل التشغيل: ' + msg);
    console.error('');
    console.error('  ' + msg);
    console.error('  Port ' + PORT + ' is already in use.');
    console.error('');
    process.exit(3);
  }
  if (e && e.code === 'EACCES') {
    const msg = 'الويندوز رافض يفتح البورت ' + PORT + ' — شوف برنامج الحماية (Firewall) أو شغّل البرنامج كمسؤول.';
    startlog.write('فشل التشغيل: ' + msg);
    console.error('');
    console.error('  ' + msg);
    console.error('');
    process.exit(4);
  }
  const msg = 'البرنامج مش عارف يبدأ السيرفر: ' + ((e && e.message) || e);
  startlog.write('فشل التشغيل: ' + msg);
  console.error('');
  console.error('  ' + msg);
  console.error('');
  process.exit(4);
});

// وقوع قبل ما السيرفر يرد = رسالة عربية + خروج بكود واضح (بدل ما يفضل مفتوح ومش بيرد)
function crash(kind, e) {
  const msg = (kind === 'uncaught' ? 'البرنامج وقع: ' : 'خطأ غير متوقع: ') + ((e && e.message) || e);
  startlog.write(msg);
  if (e && e.stack) startlog.write('تفاصيل تقنية: ' + e.stack);
  console.error(kind, (e && e.message) || e);
  if (!startlog.isReady()) process.exit(5);
}
process.on('uncaughtException', (e) => crash('uncaught', e));
process.on('unhandledRejection', (e) => crash('unhandled', e));

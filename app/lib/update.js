// التحديث التلقائي — بيقرأ ملف الإصدارات (latest.json)، بينزّل التحديث،
// بيتأكد من البصمة (SHA256)، بياخد نسخة احتياطية من الملفات القديمة، وبعدين يركّبه.
// فولدر data (الطلاب والصور والسجل والجلسات) مابيتلمسش خالص.
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'app');
const DATA = path.join(ROOT, 'data');
const TMP = path.join(DATA, 'tmp');
const BACKUPS = path.join(DATA, 'backups');

// رابط ملف الإصدارات الافتراضي: آخر إصدار منشور على GitHub (رابط ثابت دايمًا)
// ولو احتاج يتغيّر: data\update-url.txt
const DEFAULT_MANIFEST = 'https://github.com/ahmed27112000/zaka-updates/releases/latest/download/latest.json';

const args = process.argv.slice(2);
const has = f => args.indexOf(f) !== -1;
const val = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : ''; };
const CHECK_ONLY = has('--check');
const AUTO_YES = has('--yes') || has('-y');
const FORCE = has('--force');
const MANIFEST = val('--manifest') || readUrlFile() || DEFAULT_MANIFEST;
const MAX_BYTES = 60 * 1024 * 1024; // أقصى حجم للتحديث (بند 2.9-5)

// https بس (وبنسمح بـhttp على الجهاز نفسه للتجارب المحلية)
function urlAllowed(u) {
  try {
    const x = new URL(String(u));
    if (x.protocol === 'https:') return true;
    if (x.protocol === 'http:' && (x.hostname === '127.0.0.1' || x.hostname === 'localhost')) return true;
    return false;
  } catch (e) { return false; }
}

function readUrlFile() {
  try {
    const s = fs.readFileSync(path.join(DATA, 'update-url.txt'), 'utf8').trim();
    return s || '';
  } catch (e) { return ''; }
}

// بند 2.17.4 (قرار أحمد): الكونسول إنجليزي قصير (مفيش عربي في cmd)،
// والتقرير الكامل بالعربي بيتكتب في «آخر-تحديث.txt» ويفتح في Notepad في الآخر.
const REPORT = [];
function say(s) { REPORT.push(s == null ? '' : String(s)); }

// بند 2.17.5 (شكوى أحمد: «رموز غريبة في الكونسول»): كل اللي بيتطبع في cmd لازم
// يكون إنجليزي بسيط. العربي بيروح لملف «آخر-تحديث.txt» بس. وده حزام أمان أخير:
// أي حرف غير إنجليزي بيتشال قبل الطباعة، فمستحيل يظهر عربي أو رموز غريبة في cmd.
function asciiOnly(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
function sayEn(s) {
  const line = asciiOnly(s);
  if (line) process.stdout.write(line + '\n');
}

const REPORT_NAME = 'آخر-تحديث.txt';
function reportPath() { return path.join(ROOT, REPORT_NAME); }

function writeReport(status, extra) {
  const head = [
    'تقرير تحديث البرنامج',
    '====================',
    'التاريخ: ' + new Date().toLocaleString('ar-EG'),
    'الحالة: ' + status,
    extra ? '' : null,
    extra || null,
    '',
    'التفاصيل:',
    '----------'
  ].filter(x => x !== null).join('\r\n');
  const body = head + '\r\n' + REPORT.join('\r\n') + '\r\n';
  try { fs.writeFileSync(reportPath(), '\ufeff' + body, 'utf8'); } catch (e) {}
}

function openReport() {
  try {
    if (process.platform === 'win32') {
      const { spawn } = require('child_process');
      spawn('notepad.exe', [reportPath()], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (e) {}
}

function die(msg, code) {
  say(msg);
  writeReport('فشل ❌');
  sayEn('Error. The full Arabic report is in the report file, opened in Notepad.');
  openReport();
  process.exit(code || 1);
}

// بند 2.17.1: تحقق إن الملفات المهمة اتحدّثت فعلًا بعد التثبيت
function verifyInstalled(remoteVersion) {
  const bad = [];
  const must = [
    'public/index.html', 'public/app.js', 'lib/examcopy.js', 'lib/pageink.js',
    'lib/proxy.js', 'assets/fonts/Cairo-700.ttf', 'assets/fonts/Cairo-400.ttf'
  ];
  for (const rel of must) {
    const f = path.join(APP, rel);
    if (!fs.existsSync(f)) bad.push(rel);
  }
  try {
    const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
    if (remoteVersion && html.indexOf('app.js?v=' + remoteVersion) === -1) bad.push('public/index.html (بصمة الإصدار قديمة)');
    if (html.indexOf('verBadge') === -1) bad.push('public/index.html (شارة الإصدار ناقصة)');
  } catch (e) { bad.push('public/index.html'); }
  // ملفات الجذر (README / CHANGELOG / ملف التحديث) — عشان الكل يوصل مش app بس
  for (const rel of ['README.txt', 'CHANGELOG.txt', 'UPDATE.bat']) {
    if (!fs.existsSync(path.join(ROOT, rel))) bad.push(rel);
  }
  try {
    // بند 2.18: التنضيف عند الإقلاع ممكن يكون نقل الملفات لـ«سجل-التحديثات»،
    // فبنقبل وجود ملف التحديث في الجذر أو في الأرشيف.
    const arch = path.join(ROOT, 'سجل-التحديثات');
    const has = (dir) => { try { return fs.readdirSync(dir).some(n => n.indexOf('تحديث-الإصدار-') === 0); } catch (e) { return false; } };
    // ملف التحديث النصي مش شرط يفشّل التحديث — ممكن يكون اتنقل للأرشيف أو اسمه
    // اتغيّر؛ المهم إن ملفات البرنامج نفسها اتحدّثت (اللي فوق).
    if (!has(ROOT) && !has(arch)) say('(ملاحظة: مفيش ملف تحديث نصي في الجذر — مش مشكلة)');
  } catch (e) { bad.push('ملفات التحديث في فولدر البرنامج'); }
  return { ok: bad.length === 0, bad: bad };
}

// بند 2.17.1: لو البرنامج شغال، التحديث ممكن يفشل بسبب ملفات مقفولة — ننبه الأول
function programRunning() {
  return new Promise(resolve => {
    const port = Number(process.env.PORT) || 3210;
    const req = http.get({ host: '127.0.0.1', port: port, path: '/api/state', timeout: 800 }, res => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

// بند 2.17.1: نقفل البرنامج لوحده لو المستخدم وافق (مش محتاج Task Manager)
// بنسأل البرنامج نفسه عن رقم عمليته، فمستحيل نقفل برنامج Node تاني على الجهاز.
function closeProgram() {
  const port = Number(process.env.PORT) || 3210;
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: port, path: '/api/ping', timeout: 3000 }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          if (j.app === 'zaka-school-sender' && Number(j.pid) > 0) process.kill(Number(j.pid));
        } catch (e) { /* waitClosed هي اللي بتقول لو ماتقفلش */ }
        resolve();
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.on('error', () => resolve());
  });
}

function waitClosed(ms) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const tick = async () => {
      if (!(await programRunning())) return resolve(true);
      if (Date.now() - t0 > ms) return resolve(false);
      setTimeout(tick, 300);
    };
    tick();
  });
}

// رابط GitHub API لآخر إصدار — مشتق من رابط المانيفست (أو من ZAKA_GH_API للاختبار)
function apiLatestUrl(manifestUrl) {
  const u = String(manifestUrl || '');
  const m = u.match(/\/([^\/]+)\/([^\/]+)\/(?:releases|download)\//);
  if (!m) return '';
  const repo = m[2].replace(/\.git$/, '');
  const base = (process.env.ZAKA_GH_API || 'https://api.github.com').replace(/\/$/, '');
  return base + '/repos/' + m[1] + '/' + repo + '/releases/latest';
}

// بند 2.17.4 (طلب أحمد): تنضيف الجذر — ملفات «تحديث-الإصدار-*.txt» القديمة
// بتتنقل لفولدر «سجل-التحديثات»، وآخر ملف بس بيفضل في الجذر.
function tidyUpdateNotes(rootDir) {
  const dir = rootDir || ROOT;
  const archive = path.join(dir, 'سجل-التحديثات');
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return { moved: 0, kept: '' }; }
  // بند 2.17.7: أسماء الملفات ممكن تيجي بشرطة مختلفة (‐ ‑ – —) أو بألف/همزة
  // مختلفة حسب لوحة المفاتيح، فبنوحّد الاسم (هو والقاعدة) قبل المطابقة.
  const norm = n => String(n)
    .normalize('NFC')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/[أإآ]/g, 'ا')
    .replace(/\s+/g, ' ');
  const PREFIX = norm('تحديث-الإصدار-');
  const isNote = n => {
    const x = norm(n);
    return x.indexOf(PREFIX) === 0 && /\.txt$/i.test(x);
  };
  const notes = names.filter(isNote);
  if (notes.length <= 1) return { moved: 0, kept: notes[0] || '' };
  const verOf = n => {
    const x = norm(n);
    const m = x.slice(PREFIX.length).match(/^([0-9]+(?:\.[0-9]+)*)\.txt$/i);
    return m ? m[1].split('.').map(y => parseInt(y, 10) || 0) : [0];
  };
  const cmp = (a, b) => {
    const va = verOf(a), vb = verOf(b);
    for (let k = 0; k < Math.max(va.length, vb.length); k++) {
      const x = va[k] || 0, y = vb[k] || 0;
      if (x !== y) return x - y;
    }
    return 0;
  };
  notes.sort(cmp);
  const keep = notes[notes.length - 1];
  let moved = 0;
  try { fs.mkdirSync(archive, { recursive: true }); } catch (e) {}
  for (const n of notes) {
    if (n === keep) continue;
    try { fs.renameSync(path.join(dir, n), path.join(archive, n)); moved++; } catch (e) {}
  }
  return { moved: moved, kept: keep };
}

function localVersion() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
    return String(p.version || '0.0.0');
  } catch (e) { return '0.0.0'; }
}

function cmpVer(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// ---------- تنزيل مع متابعة التحويلات (GitHub بيحوّل على سيرفر تاني) ----------
function download(url, dest, redirects) {
  redirects = redirects || 0;
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('تحويلات كتير أوي في الرابط'));
    const lib = url.indexOf('https:') === 0 ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'Zaka-Updater' }, timeout: 30000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = res.headers.location.indexOf('http') === 0
          ? res.headers.location
          : new URL(res.headers.location, url).toString();
        return resolve(download(next, dest, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('السيرفر رد بكود ' + res.statusCode));
      }
      const ctype = String(res.headers['content-type'] || '');
      if (ctype.indexOf('text/html') !== 0 === false) {
        res.resume();
        return reject(new Error('الرابط رجّع صفحة ويب مش ملف — اتأكد إن المشاركة (anyone with the link) شغالة'));
      }
      const total = Number(res.headers['content-length'] || 0);
      if (total > MAX_BYTES) { res.resume(); return reject(new Error('حجم التحديث أكبر من المسموح (' + Math.round(total / 1048576) + ' ميجا)')); }
      let got = 0, lastPct = -10;
      const out = fs.createWriteStream(dest);
      res.on('data', c => {
        got += c.length;
        if (got > MAX_BYTES) { try { req.destroy(); } catch (e) {} return reject(new Error('التحديث أكبر من المسموح — وقفت التنزيل')); }
        if (total) {
          const pct = Math.floor(got * 100 / total);
          if (pct >= lastPct + 20) { lastPct = pct; say('  نزّل ' + pct + '%'); sayEn('Downloading ' + pct + '%'); }
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve({ size: got })));
      out.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(new Error('النت واقف — مافيش رد من السيرفر')); });
    req.on('error', reject);
  });
}

function getJson(url, redirects) {
  redirects = redirects || 0;
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('تحويلات كتير أوي في الرابط'));
    const lib = url.indexOf('https:') === 0 ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'Zaka-Updater', 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' }, timeout: 30000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = res.headers.location.indexOf('http') === 0
          ? res.headers.location
          : new URL(res.headers.location, url).toString();
        return resolve(getJson(next, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('السيرفر رد بكود ' + res.statusCode)); }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('ملف الإصدارات مش سليم (مش JSON)')); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('النت واقف — مافيش رد من السيرفر')); });
    req.on('error', reject);
  });
}

function sha256(file) {
  try {
    const h = crypto.createHash('sha256');
    h.update(fs.readFileSync(file));
    return h.digest('hex');
  } catch (e) { return ''; }
}

// البرنامج شغال؟ بنحاول نوصل للمنفذ
function programRunning() {
  return new Promise(resolve => {
    const net = require('net');
    const s = net.connect({ host: '127.0.0.1', port: Number(process.env.PORT) || 3210 });
    let done = false;
    const fin = v => { if (!done) { done = true; try { s.destroy(); } catch (e) {} resolve(v); } };
    s.setTimeout(1200);
    s.on('connect', () => fin(true));
    s.on('timeout', () => fin(false));
    s.on('error', () => fin(false));
  });
}

function copyTree(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const a = path.join(src, name), b = path.join(dst, name);
    const st = fs.statSync(a);
    if (st.isDirectory()) copyTree(a, b);
    else fs.copyFileSync(a, b);
  }
}

// الملفات اللي مش بتتحفظ في النسخة الاحتياطية
const SKIP_DIRS = ['data', 'releases'];
const SKIP_FILES = /^(ROLLBACK\.txt|files\.json|big\.json|added\.json)$/i;
const BIG_BYTES = 20 * 1024 * 1024; // الملفات الكبيرة (زي node.exe) بتتحفظ مرة واحدة بالبصمة

function walkProgram(root, base, out) {
  base = base || root;
  out = out || [];
  for (const name of fs.readdirSync(root)) {
    const full = path.join(root, name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    const top = rel.split('/')[0];
    if (SKIP_DIRS.indexOf(top) !== -1) continue;
    if (rel.indexOf('node_modules/') !== -1) continue;
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (st.isDirectory()) walkProgram(full, base, out);
    else if (!SKIP_FILES.test(rel)) out.push({ rel: rel, size: st.size });
  }
  return out;
}

function listTree(root, base, out) {
  base = base || root; out = out || [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) listTree(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function listBackups() {
  try {
    return fs.readdirSync(BACKUPS).filter(d => {
      try { return fs.statSync(path.join(BACKUPS, d)).isDirectory(); } catch (e) { return false; }
    }).sort((a, b) => cmpVer(String(b).split('-')[0], String(a).split('-')[0]) || String(b).localeCompare(String(a)));
  } catch (e) { return []; }
}

// stage = التحديث مفكوك في مجلد مؤقت. بنحفظ كمان ملفات المكتبات اللي هتتغير، وقايمة
// الملفات اللي التحديث هيضيفها — ROLLBACK بيمسح القايمة دي بس.
function backupFiles(ver, stage) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.join(BACKUPS, ver + '-' + stamp);
  fs.mkdirSync(dir, { recursive: true });

  const older = listBackups().filter(d => path.join(BACKUPS, d) !== dir);
  const files = [];
  const big = {};
  for (const f of walkProgram(ROOT)) {
    const src = path.join(ROOT, f.rel);
    const dst = path.join(dir, f.rel);
    const sha = sha256(src);
    files.push({ rel: f.rel, sha: sha, size: f.size });
    if (f.size >= BIG_BYTES) {
      let found = '';
      for (const d of older) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(BACKUPS, d, 'files.json'), 'utf8'));
          if ((j.files || []).some(x => x.rel === f.rel && x.sha === sha)) { found = d; break; }
        } catch (e) {}
      }
      if (found) { big[f.rel] = { sha: sha, from: found }; continue; }
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  if (stage) {
    const added = [];
    for (const rel of listTree(stage)) {
      const live = path.join(ROOT, rel);
      if (!fs.existsSync(live)) { added.push(rel); continue; }
      if (rel.indexOf('node_modules/') === -1) continue;
      const sha = sha256(live);
      if (sha === sha256(path.join(stage, rel))) continue;
      files.push({ rel: rel, sha: sha, size: fs.statSync(live).size });
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.copyFileSync(live, path.join(dir, rel));
    }
    fs.writeFileSync(path.join(dir, 'added.json'), JSON.stringify(added, null, 1), 'utf8');
  }

  fs.writeFileSync(path.join(dir, 'files.json'), JSON.stringify({ version: ver, at: Date.now(), files: files }, null, 1), 'utf8');
  if (Object.keys(big).length) fs.writeFileSync(path.join(dir, 'big.json'), JSON.stringify(big, null, 1), 'utf8');
  fs.writeFileSync(path.join(dir, 'ROLLBACK.txt'),
    'دي نسخة كل ملفات البرنامج قبل تحديث ' + ver + '.\r\n' +
    'ROLLBACK.bat بيرجّعها كاملة (وبيشيل أي ملف ضافه التحديث).\r\n' +
    'فولدر data مابيتلمسش.\r\n', 'utf8');
  return dir;
}

// قائمة ملفات الـZIP (tar موجود في ويندوز 10/11 وبيفهم zip، وunzip على لينكس/ماك)
function listZip(zip) {
  let r = spawnSync('tar', ['-tf', zip], { stdio: 'pipe' });
  let out = String((r && r.stdout) || '');
  if (r.status !== 0 || !out.trim()) {
    r = spawnSync('unzip', ['-Z1', zip], { stdio: 'pipe' });
    out = String((r && r.stdout) || '');
  }
  return out.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
}

// بند 2.9-3: نرفض أي مدخل جوه data أو خارج فولدر البرنامج (.. أو مسار مطلق)
// مسار مرفوض جوه حزمة التحديث؟ بترجّع السبب أو '' — مستقلة عن الـZIP نفسه عشان تتختبر لوحدها
function pathProblem(entry) {
  // المسار بشرطات مايلة زي ما هو — الفحص بيحصل على الأصل قبل أي تطبيع
  const raw = String(entry == null ? '' : entry).replace(/\\/g, '/');
  const parts = raw.split('/');
  // ١) مسار مطلق أو بحرف سواقة
  if (/^([a-zA-Z]:|\/)/.test(raw)) return 'مسار مطلق';
  // ٢) الخروج من فولدر البرنامج: «..» في أي مكان — قبل أي تطبيع، لأن تطبيع اسم
  //    المقطع (شيل النقطة من الآخر) كان بيمسح الدليل من «..» فبيعدي الفحص
  if (parts.indexOf('..') !== -1) return 'خروج من فولدر البرنامج';
  // ٣) فولدر البيانات: ويندوز بيشيل المسافة والنقطة من آخر اسم كل فولدر وقت الكتابة،
  //    فـ«data /x» و«data./x» بيوصلوا لنفس data/x
  const segs = parts.map(p => p.replace(/[ .]+$/, '')).filter(p => p && p !== '.' && p !== '..');
  const low = segs.join('/').toLowerCase();
  if (low === 'data' || low.indexOf('data/') === 0) return 'فولدر البيانات';
  return '';
}

function checkZip(zip) {
  const entries = listZip(zip);
  if (!entries.length) return { ok: false, err: 'مش عارف أقرا محتوى ملف التحديث (مش ZIP سليم؟)' };
  const bad = entries.filter(e => pathProblem(e));
  if (bad.length) return { ok: false, err: 'الملف فيه مسارات مرفوضة: ' + bad.slice(0, 4).join(' ، '), entries: entries };
  return { ok: true, entries: entries };
}

function extract(zip, dest) {
  const landed = () => { try { return fs.existsSync(path.join(dest, 'app', 'package.json')); } catch (e) { return false; } };
  // tar موجود في ويندوز 10/11 وبيفك الـzip
  let r = spawnSync('tar', ['-xf', zip, '-C', dest], { stdio: 'pipe' });
  if (r.status === 0 && landed()) return true;
  // لو tar مش موجود: PowerShell. المسار بين علامات تنصيص مفردة (و«'» جوه المسار بتتكتب «''»)،
  // فمفيش interpolation لـ$ ومفيش كسر لو المسار فيه علامة تنصيص.
  const psq = p => "'" + String(p).replace(/'/g, "''") + "'";
  const ps = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    'Expand-Archive -LiteralPath ' + psq(zip) + ' -DestinationPath ' + psq(dest) + ' -Force'], { stdio: 'pipe' });
  if (ps.status === 0 && landed()) return true;
  // احتياطي أخير (لينكس/ماك). كود 1 عند unzip = تحذير بسيط والملفات اتفكت فعلاً
  const uz = spawnSync('unzip', ['-qo', zip, '-d', dest], { stdio: 'pipe' });
  if ((uz.status === 0 || uz.status === 1) && landed()) return true;
  const msg = (ps.stderr || ps.stdout || uz.stderr || r.stderr || '').toString().slice(0, 400);
  throw new Error('فك الضغط فشل' + (msg ? ': ' + msg : ''));
}

// الموافقة: y أو yes بس (بند 2.9-1). أي رد تاني — n / N / no / فراغ / Enter / أي كلام — إلغاء.
function isYes(answer) {
  const a = String(answer == null ? '' : answer).trim().toLowerCase();
  return a === 'y' || a === 'yes';
}

function ask(q) {
  if (AUTO_YES) return Promise.resolve(true);
  return new Promise(resolve => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question(q, a => { rl.close(); resolve(isYes(a)); });
  });
}

async function main() {
  const cur = localVersion();
  // بند 2.17.5 (شكوى أحمد: «لسه شايف ملفات كتير»): ننضّف فولدر البرنامج من ملفات
  // التحديث القديمة في أول أي تحديث — كده الفولدر بيبقى مرتب حتى لو التحديث فشل.
  try { tidyUpdateNotes(ROOT); } catch (e) {}
  say('برنامج إرسال الشيتات — التحديث التلقائي');
  say('الإصدار اللي عندك: ' + cur);
  say('');

  if (!FORCE && await programRunning()) {
    say('البرنامج شغال دلوقتي (نافذة START.bat مفتوحة).');
    say('التحديث مابيعرفش يستبدل الملفات وهي مفتوحة، فلازم نقفله الأول.');
    say('');
    const closeIt = AUTO_YES ? true : await ask('تحب أقفله وأكمّل لوحدي؟ (y/n) ');
    if (closeIt) {
      say('بيقفل البرنامج...');
      await closeProgram();
      if (!(await waitClosed(10000))) {
        die('مش عارف أقفله لوحده.\nاقفله بإيدك وبعدها دوس UPDATE تاني:\n' +
          '  1) اقفل نافذة START.bat السوداء (أو دوس Ctrl+C جواها).\n' +
          '  2) لو مالقيتها: Ctrl+Shift+Esc → Task Manager → Details → node.exe → End task.\n' +
          '  3) شغّل UPDATE.bat تاني.');
      }
      say('البرنامج اتقفل — بنكمّل التحديث.');
      say('');
    } else {
      die('مفيش تحديث اتعمل.\nاقفل البرنامج الأول وبعدها دوس UPDATE تاني:\n' +
        '  1) اقفل نافذة START.bat السوداء (أو دوس Ctrl+C جواها).\n' +
        '  2) لو مالقيتها: Ctrl+Shift+Esc → Task Manager → Details → node.exe → End task.\n' +
        '  3) شغّل UPDATE.bat تاني.');
    }
  }

  if (!urlAllowed(MANIFEST)) die('رابط التحديث لازم يكون https.\nالرابط: ' + MANIFEST);

  say('بيسأل على آخر إصدار...');
  sayEn('Checking for updates...');
  let man;
  // نمنع الكاش: GitHub بيخزّن تحويلة /releases/latest دقايق، فممكن يرجّع إصدار قديم
  const bust = MANIFEST + (MANIFEST.indexOf('?') === -1 ? '?' : '&') + 't=' + Date.now();
  try { man = await getJson(bust); }
  catch (e) { die('مش عارف أوصل لملف الإصدارات.\nالسبب: ' + e.message + '\nالرابط: ' + MANIFEST); }

  
// بند 2.17.1: لو ملف الإصدارات جاي من كاش قديم، نسأل GitHub API مباشرة
  // (الـAPI مش بيتخزّن زي /releases/latest) ونكمّل بأحدث إصدار لو لقيته.
  try {
    const api = apiLatestUrl(MANIFEST);
    if (api) {
      const rel = await getJson(api);
      const tagVer = String(rel && rel.tag_name || '').replace(/^v/i, '').trim();
      const manVer = String(man.version || '').trim();
      if (tagVer && cmpVer(tagVer, manVer) > 0) {
        say('ملف الإصدارات كان متأخر (' + (manVer || 'فاضي') + ') — GitHub بيقول فيه ' + tagVer);
        const asset = (rel.assets || []).find(a => /(^|\/)latest\.json$/i.test(String(a.name || '')));
        const zipAsset = (rel.assets || []).find(a => /\.zip$/i.test(String(a.name || '')));
        if (asset && asset.browser_download_url) {
          const fresh = await getJson(asset.browser_download_url + (asset.browser_download_url.indexOf('?') === -1 ? '?' : '&') + 't=' + Date.now());
          if (fresh && fresh.version) man = fresh;
        }
        if (!man || cmpVer(String(man.version || '0'), tagVer) < 0) {
          man = { version: tagVer, url: zipAsset ? zipAsset.browser_download_url : (man && man.url), sha256: (man && man.sha256) || '', size: (man && man.size) || 0, notes: (man && man.notes) || '' };
        }
      }
    }
  } catch (e) { say('  (ملاحظة: مش عارف أسأل GitHub API — هكمّل بملف الإصدارات)'); }

  const remote = String(man.version || '').trim();
  if (!remote) die('ملف الإصدارات مش فيه رقم إصدار.');
  // رقم الإصدار بيدخل في اسم ملف على الديسك — لازم يبقى أرقام ونقط بس
  if (!/^\d+\.\d+\.\d+$/.test(remote)) die('رقم الإصدار في ملف الإصدارات مش سليم (' + remote + ') — وقفت وماغيّرتش أي حاجة.');
  say('آخر إصدار متاح: ' + remote);
  if (man.notes) { say(''); say('اللي فيه:'); say('  ' + String(man.notes).replace(/\n/g, '\n  ')); }
  say('');

  if (cmpVer(remote, cur) <= 0) {
    say('إنت على آخر إصدار — مفيش حاجة تتركب.');
    process.exit(0);
  }
  if (!man.url) die('ملف الإصدارات مش فيه رابط تحميل.');
  if (!urlAllowed(man.url)) die('رابط ملف التحديث لازم يكون https.\nالرابط: ' + man.url);
  if (!man.sha256) die('ملف الإصدارات مش فيه بصمة (sha256) — مش هينفع نتحقق من الملف.');

  const sig = require('./updatesig').check(man);
  if (sig === 'bad') die('التحديث مرفوض — التوقيع ناقص أو مش سليم. ماغيّرتش أي حاجة.\nماتحاولش تركّبه بإيدك، وكلّم صاحب البرنامج.');

  if (CHECK_ONLY) { say('فيه تحديث جديد: ' + remote + ' (عندك ' + cur + ').'); process.exit(0); }

  const ok = await ask('ننزّل ونركّب ' + remote + '؟ (y/n) ');
  if (!ok) { say('تمام — ماعملتش حاجة.'); process.exit(0); }

  fs.mkdirSync(TMP, { recursive: true });
  const zip = path.join(TMP, 'Zaka-Update-' + remote + '.zip');
  try { fs.unlinkSync(zip); } catch (e) {}
  say('');
  say('بينزّل التحديث...');
  sayEn('Downloading...');
  try { await download(man.url, zip); }
  catch (e) { die('التنزيل فشل: ' + e.message); }

  const got = sha256(zip);
  const want = String(man.sha256).toLowerCase().trim();
  if (got !== want) {
    try { fs.unlinkSync(zip); } catch (e) {}
    die('الملف اللي نزل مش مطابق للبصمة — وقفت وماغيّرتش أي حاجة.\n' +
      'المتوقع: ' + want + '\nاللي نزل: ' + got);
  }
  say('الملف سليم (البصمة مطابقة).');
  sayEn('Verifying...');

  // فحص محتوى الحزمة قبل أي لمس
  const zc = checkZip(zip);
  if (!zc.ok) {
    try { fs.unlinkSync(zip); } catch (e) {}
    die('التحديث مرفوض — ' + zc.err + '\nماغيّرتش أي حاجة على جهازك.');
  }
  say('محتوى الحزمة سليم (' + zc.entries.length + ' ملف، مفيش مسارات على data).');

  const stage = path.join(TMP, 'update-stage');
  try {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    extract(zip, stage);
  } catch (e) { die('فك الضغط فشل: ' + e.message + '\nماغيّرتش أي حاجة في البرنامج.'); }

  say('بياخد نسخة احتياطية من الملفات القديمة...');
  sayEn('Backing up...');
  let bdir = '';
  try { bdir = backupFiles(cur, stage); say('  النسخة الاحتياطية: ' + bdir); }
  catch (e) { die('مش عارف آخد نسخة احتياطية (' + e.message + ') — وقفت وماغيّرتش أي حاجة.'); }

  say('بيركّب التحديث...');
  sayEn('Installing...');
  try { copyTree(stage, ROOT); fs.rmSync(stage, { recursive: true, force: true }); }
  catch (e) {
    die('نسخ ملفات التحديث فشل: ' + e.message + '\n' +
      'ملفاتك القديمة محفوظة في: ' + bdir + '\nشغّل ROLLBACK.bat عشان ترجع للإصدار القديم كامل.');
  }

  const after = localVersion();

  // بند 2.17.1: تحقق فعلي إن الملفات اتحدّثت — ولو لأ، نقول أسماء الملفات اللي مانزلتش
  const checks = verifyInstalled(remote);

  // بند 2.8: أيقونة الاختصار على الديسكتوب بتتظبط لوحدها بعد التحديث
  // (إعادة كتابة الاختصار + تنضيف كاش الأيقونات في ويندوز، من غير أي خطوة يدوية)
  try {
    const sc = require('./shortcut').apply({ root: ROOT, force: true });
    if (sc.action === 'created') say('  عملت اختصار جديد على الديسكتوب بأيقونة البرنامج.');
    else if (sc.action === 'updated') say('  حدّثت أيقونة الاختصار على الديسكتوب: ' + (sc.lnk || ''));
    else if (sc.action === 'error') say('  (ملاحظة: مش عارف أظبط أيقونة الاختصار — ' + (sc.note || '') + ')');
  } catch (e) {}

  say('');
  if (cmpVer(after, remote) === 0 && checks.ok) {
    say('الإصدار بقى ' + after + ' ✅');
    writeReport('نجح ✅', 'الإصدار الجديد: ' + after);
    sayEn('Done. Version ' + after);
    openReport();
    try {
      const tidy = tidyUpdateNotes(ROOT);
      if (tidy.moved) say('  نضّفت ملفات التحديث القديمة: ' + tidy.moved + ' ملف اتنقلوا لفولدر «سجل-التحديثات».');
    } catch (e) {}
    say('فولدر data زي ما هو — الطلاب والصور والسجل والجلسات مالمسهمش.');
    say('افتح START.bat عادي.');
    try { fs.unlinkSync(zip); } catch (e) {}
    process.exit(0);
  }
  const why = [];
  if (cmpVer(after, remote) !== 0) why.push('رقم الإصدار لسه ' + after + ' مش ' + remote);
  if (!checks.ok) why.push('ملفات ماتحدثتش: ' + checks.bad.join(' · '));
  die('التحديث اتفك بس لسه فيه مشكلة:\n  - ' + why.join('\n  - ') + '\n' +
    'الأسباب الشائعة: البرنامج شغال وملف مقفول، أو البرنامج مفتوح من فولدر تاني، أو صلاحيات الويندوز.\n' +
    'اقفل البرنامج (النافذة السوداء) وجرّب UPDATE تاني.\n' +
    'ملفاتك القديمة محفوظة في: ' + bdir);
}

if (require.main === module) {
  main().catch(e => die('حصل خطأ: ' + (e && e.message ? e.message : e)));
}

module.exports = { tidyUpdateNotes, isYes, checkZip, pathProblem, urlAllowed, listBackups, walkProgram, backupFiles, closeProgram, MAX_BYTES, asciiOnly };

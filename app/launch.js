// مشغّل البرنامج — START.bat بينادي على الملف ده بدل ما يشغّل server.js على طول.
//
// ليه؟ لأن النسخة اللي قبل كده كانت بتستنى 4 ثواني بالظبط وبعدها بتفتح نافذة البرنامج
// وبتقول "Program is RUNNING" مهما كان السيرفر بدأ ولا لأ. على أول تشغيل بعد تحديث
// (5800 ملف جديد + فحص الأنتي فيرس) السيرفر بياخد أكتر من 4 ثواني، فالمتصفح بيطلب
// الصفحة قبل ما السيرفر يسمع على البورت → ERR_CONNECTION_REFUSED، والنافذة بتفضل
// على الصفحة البيضا (متصفح --app مابيعملش إعادة تحميل لوحده).
//
// اللي بيعمله دلوقتي:
//   1) لو البرنامج شغال بالفعل → بيفتح النافذة على طول من غير نسخة تانية.
//   2) لو البورت واخده برنامج تاني → رسالة عربية واضحة (مش شاشة بيضا).
//   3) بيشغّل السيرفر، وبيسأل /api/ping كل نص ثانية لحد ما يرد فعلاً (أو يفشل).
//   4) مابيفتحش نافذة البرنامج غير لما السيرفر يرد 200 — مفيش ERR_CONNECTION_REFUSED.
//   5) لو السيرفر وقع، بيقرا data\last-start.log ويطبع السبب بالعربي.
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3210);
const BASE = 'http://127.0.0.1:' + PORT;
const WAIT_MS = Number(process.env.ZAKA_WAIT_MS || 120000);
const POLL_MS = 400;
const DATA = process.env.ZAKA_DATA
  ? path.resolve(process.env.ZAKA_DATA)
  : path.join(ROOT, 'data');
const LOG = path.join(DATA, 'last-start.log');

const BAR = '============================================================';

function say(t) { console.log('  ' + t); }
function blank() { console.log(''); }
function hr() { console.log(BAR); }

function httpGet(pathname, timeoutMs) {
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (!done) { done = true; resolve(v); } };
    const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname, timeout: timeoutMs || 1500 }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { if (body.length < 200000) body += c; });
      res.on('end', () => fin({ status: res.statusCode, body: body }));
      res.on('error', () => fin({ status: 0, body: '' }));
    });
    req.on('timeout', () => { req.destroy(); fin({ status: 0, body: '' }); });
    req.on('error', () => fin({ status: 0, body: '' }));
  });
}

// البرنامج بتاعنا؟ (بنقبل الإصدارات القديمة اللي مالهاش /api/ping)
async function isOurServer() {
  const ping = await httpGet('/api/ping', 1200);
  if (ping.status === 200 && /zaka/i.test(ping.body)) return true;
  const st = await httpGet('/api/state', 2500);
  if (st.status === 200 && /"version"/.test(st.body)) return true;
  return false;
}

function portOpen() {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port: PORT });
    let done = false;
    const fin = v => { if (!done) { done = true; try { s.destroy(); } catch (e) {} resolve(v); } };
    s.setTimeout(1200);
    s.on('connect', () => fin(true));
    s.on('timeout', () => fin(false));
    s.on('error', () => fin(false));
  });
}

// سطور التشغيل الحالي من السجل (بعد آخر "تشغيل جديد") من غير سطور الـstack الطويلة
function tailLog(maxLines) {
  let lines = [];
  try {
    const all = fs.readFileSync(LOG, 'utf8').split(/\r?\n/);
    let start = 0;
    for (let i = all.length - 1; i >= 0; i--) {
      if (/^-+ تشغيل جديد -+$/.test(all[i].trim())) { start = i + 1; break; }
    }
    lines = all.slice(start).filter(l => l.trim());
  } catch (e) { return []; }
  const keep = lines.filter(l => !/^\s+(at |Require stack|- \/)/.test(l) && !/^\s*at /.test(l));
  return (keep.length ? keep : lines).slice(0, maxLines || 6);
}

function findBrowser() {
  // ZAKA_BROWSER: مسار جاهز (بيتحدد يدوي أو في الاختبارات)
  const explicit = process.env.ZAKA_BROWSER || '';
  if (explicit && fs.existsSync(explicit)) return explicit;
  if (process.platform !== 'win32') return '';
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const lad = process.env.LOCALAPPDATA || '';
  const list = [
    path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
    lad ? path.join(lad, 'Google\\Chrome\\Application\\chrome.exe') : '',
    path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe')
  ].filter(Boolean);
  for (const p of list) { try { if (fs.existsSync(p)) return p; } catch (e) {} }
  return '';
}

// نافذة البرنامج (وضع --app) بأيقونة زكا في شريط المهام:
// --user-data-dir مخصص جوه فولدر البرنامج = بروفايل منفصل، فالنافذة بتطلع مجموعة
// لوحدها في شريط المهام (مش متجمعة مع كروم) وبتاخد أيقونة الموقع (/favicon.ico = Zaka.ico)
// بدل أيقونة كروم. البروفايل في data\browser-profile فمابيتأثرش بالتحديث.
function appProfileDir() {
  const dir = path.join(DATA, 'browser-profile');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
  return dir;
}

function appArgs() {
  return [
    '--app=' + BASE,
    '--window-size=1280,860',
    '--user-data-dir=' + appProfileDir(),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    '--hide-crash-restore-bubble'
  ];
}

function openWindow() {
  const cmdOverride = process.env.ZAKA_OPEN_CMD || '';
  try {
    if (cmdOverride) {
      const parts = cmdOverride.split(' ').filter(Boolean);
      spawn(parts[0], parts.slice(1), { detached: true, stdio: 'ignore' });
      return true;
    }
    const browser = findBrowser();
    if (browser) {
      spawn(browser, appArgs(), { detached: true, stdio: 'ignore' });
      return true;
    }
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', BASE], { detached: true, stdio: 'ignore', windowsHide: true });
      return true;
    }
    say('افتح المتصفح على: ' + BASE);
    return false;
  } catch (e) {
    say('مش قادر أفتح المتصفح لوحده — افتحه على: ' + BASE);
    return false;
  }
}

function waitForExit(child) {
  return new Promise(resolve => {
    child.on('exit', (code, signal) => resolve({ code: code, signal: signal }));
    child.on('error', e => resolve({ code: -1, signal: '', error: e }));
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// سبب الوقوع بالعربي من السجل (السجل نفسه بيتكتب عربي من start.js/server.js)
function failureReport(exitCode) {
  blank();
  say('البرنامج مافتحش.');
  blank();
  if (exitCode === 3) {
    say('السبب: البورت ' + PORT + ' مشغول — فيه نسخة تانية من البرنامج شغالة.');
    say('الحل: اقفل النافذة السودة التانية، أو Task Manager ← node.exe ← End task، وبعدها شغّل START.bat تاني.');
  } else if (exitCode === 4) {
    say('السبب: ملف أو مكتبة ناقصة/مش مقروءة — غالبًا التحديث ماتفكّش كامل.');
    say('الحل: فك ضغط ملف التحديث تاني فوق فولدر البرنامج ووافق على الاستبدال، وبعدها START.bat.');
  } else if (exitCode === 5) {
    say('السبب: البرنامج وقع بعد ما بدأ.');
  } else if (exitCode === 0 || exitCode === null) {
    say('السيرفر قفل قبل ما يبدأ يرد.');
  } else {
    say('السيرفر قفل بكود ' + exitCode + ' قبل ما يبدأ يرد.');
  }
  const lines = tailLog(6);
  if (lines.length) {
    blank();
    say('آخر اللي كتبه البرنامج في data\\last-start.log:');
    for (const l of lines) console.log('    ' + l);
  } else {
    blank();
    say('مفيش سجل — يعني node.exe نفسه ماشتغلش. شوف إن node.exe موجود جنب START.bat.');
  }
  blank();
  say('السجل الكامل: ' + LOG);
}

async function main() {
  hr();
  say('برنامج بوسطجي');
  hr();
  blank();

  // 1) شغال بالفعل؟
  if (await isOurServer()) {
    say('البرنامج شغال بالفعل على ' + BASE + ' — بفتح النافذة.');
    openWindow();
    return 10;
  }

  // 2) البورت واخده حاجة تانية
  if (await portOpen()) {
    say('البورت ' + PORT + ' مشغول، بس اللي واخده مش بيرد على البرنامج.');
    say('يعني فيه برنامج تاني واخد البورت، أو نسخة قديمة من البرنامج واقفة ومش بترد.');
    blank();
    say('الحل:');
    say('  1) Ctrl+Shift+Esc ← Details ← node.exe ← End task (لو موجود)');
    say('  2) اقفل أي برنامج تاني بيستخدم البورت ' + PORT);
    say('  3) شغّل START.bat تاني');
    blank();
    return 2;
  }

  // 3) تشغيل السيرفر
  say('بشغّل السيرفر...');
  const child = spawn(process.execPath, [path.join(__dirname, 'start.js')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: Object.assign({}, process.env, { ZAKA_PARENT_PID: String(process.pid) })
  });

  const t0 = Date.now();
  let exited = null;
  child.on('exit', (code, signal) => { exited = { code: code, signal: signal }; });

  // 4) استنى لحد ما السيرفر يرد فعلاً
  let ready = false;
  let lastNote = 0;
  while (Date.now() - t0 < WAIT_MS) {
    if (exited) break;
    if (await isOurServer()) { ready = true; break; }
    const secs = Math.round((Date.now() - t0) / 1000);
    if (secs >= 5 && secs - lastNote >= 5) {
      lastNote = secs;
      say('لسه بيبدأ... (' + secs + ' ثانية) — أول تشغيل بعد تحديث ممكن ياخد وقت أطول.');
    }
    await sleep(POLL_MS);
  }

  if (!ready && !exited) {
    // خلص الوقت والسيرفر لسه ماردش
    blank();
    say('السيرفر ماردش خلال ' + Math.round(WAIT_MS / 1000) + ' ثانية.');
    failureReport(null);
    try { child.kill(); } catch (e) {}
    return 1;
  }

  if (!ready && exited) {
    failureReport(exited.code);
    return 1;
  }

  // 5) السيرفر رد فعلاً — دلوقتي بس نفتح النافذة
  blank();
  say('السيرفر جاهز على ' + BASE);
  hr();
  say('البرنامج شغال. سيب النافذة دي مفتوحة أثناء الإرسال.');
  say('عشان تقفل البرنامج: اقفل النافذة دي (أو Ctrl+C).');
  hr();
  blank();
  openWindow();

  const res = await waitForExit(child);
  blank();
  if (res.code === 0 || res.code === null) {
    say('البرنامج اتقفل.');
  } else {
    say('البرنامج اتقفل بكود ' + res.code + '.');
    const lines = tailLog(6);
    if (lines.length) {
      blank();
      say('آخر اللي كتبه في السجل:');
      for (const l of lines) console.log('    ' + l);
    }
  }
  return 0;
}

main().then(code => {
  process.exitCode = code;
  // لو فشلنا، النافذة بتفضل مفتوحة (START.bat بيعمل pause) عشان المستخدم يقرا السبب
}).catch(e => {
  console.error('');
  console.error('  حصل خطأ في مشغّل البرنامج: ' + ((e && e.message) || e));
  console.error('');
  process.exitCode = 1;
});

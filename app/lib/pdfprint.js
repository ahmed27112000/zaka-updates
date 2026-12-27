// بيحوّل صفحة HTML لـPDF باستخدام Chrome/Edge الموجود على جهاز المستخدم (headless).
// أوفلاين بالكامل — مفيش أي إنترنت، ولو المتصفح مش موجود بنرجّع null عشان نفتح صفحة الطباعة.
//
// بند السرعة (2.19.2): قبل كده كنا بنستنى المتصفح بـspawnSync — يعني البرنامج كله
// (والواجهة) كان بيتجمّد لحد ما المتصفح يخلص، وكان بيستخدم بروفايل كروم الافتراضي
// بتاع المستخدم (لو كروم مفتوح عنده ممكن يتلخبط أو يستنى). دلوقتي:
//  • بنشغّله من غير ما نجمّد البرنامج (spawn عادي + Promise).
//  • بروفايل مؤقت خاص بالبرنامج، مش بروفايل المستخدم.
//  • طلبات الطباعة بتتصفّ في طابور واحد، فمش بيبقى فيه كذا متصفح بيتخانقوا على نفس البروفايل.
//  • لو المتصفح خرج من غير ما يطلّع ملف، بنجرّب مرة تانية قبل ما نقول إنه فشل.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PRINT_TIMEOUT_MS = 45000;

function candidates() {
  const list = [];
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']].filter(Boolean);
    for (const r of roots) {
      list.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      list.push(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      list.push(path.join(r, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    list.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  return list;
}

function findBrowser() {
  if (process.env.ZAKA_BROWSER && fs.existsSync(process.env.ZAKA_BROWSER)) return process.env.ZAKA_BROWSER;
  for (const c of candidates()) {
    try { if (c && fs.existsSync(c)) return c; } catch (e) { /* ignore */ }
  }
  return null;
}

// بروفايل مؤقت خاص بالبرنامج — مش بروفايل كروم اللي المستخدم فاتحه
let profilePath = null;
function printProfile() {
  if (profilePath) return profilePath;
  try {
    profilePath = path.join(os.tmpdir(), 'zaka-print-profile');
    fs.mkdirSync(profilePath, { recursive: true });
  } catch (e) { profilePath = null; }
  return profilePath;
}

// طابور واحد: مفيش أكتر من متصفح بيطبع في نفس الوقت
let printQueue = Promise.resolve();
function inQueue(job) {
  const run = printQueue.then(job, job);
  printQueue = run.then(() => {}, () => {});
  return run;
}

function printOnce(exe, html) {
  return new Promise(resolve => {
    let dir = null, inFile = null, outFile = null;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaka-pdf-'));
      inFile = path.join(dir, 'labels.html');
      outFile = path.join(dir, 'labels.pdf');
      fs.writeFileSync(inFile, html, 'utf8');
    } catch (e) { resolve(null); return; }

    const args = [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--virtual-time-budget=8000'
    ];
    const prof = printProfile();
    if (prof) args.push('--user-data-dir=' + prof);
    args.push('--print-to-pdf=' + outFile, '--no-pdf-header-footer', 'file://' + inFile.split(path.sep).join('/'));

    let settled = false;
    let child = null;
    const finish = (buf, timedOut) => {
      if (settled) return;
      settled = true;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
      resolve({ buf: buf || null, timedOut: !!timedOut });
    };
    const timer = setTimeout(() => {
      try { if (child) child.kill('SIGKILL'); } catch (e) {}
      finish(null, true);
    }, PRINT_TIMEOUT_MS);
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: 'ignore' });
    } catch (e) { clearTimeout(timer); finish(null, false); return; }
    child.on('error', () => { clearTimeout(timer); finish(null, false); });
    child.on('exit', () => {
      clearTimeout(timer);
      let buf = null;
      try { buf = fs.readFileSync(outFile); } catch (e) { buf = null; }
      if (!buf || buf.slice(0, 4).toString() !== '%PDF') return finish(null, false);
      finish(buf, false);
    });
  });
}

/**
 * @param {string} html
 * @returns {Promise<Buffer|null>} PDF أو null لو مفيش متصفح
 */
async function htmlToPdf(html) {
  const exe = findBrowser();
  if (!exe) return null;
  return inQueue(async () => {
    const first = await printOnce(exe, html);
    if (first.buf) return first.buf;
    // محاولة تانية بس لو المتصفح خرج بسرعة من غير ملف (لفّة عابرة) —
    // مش بعد مهلة كاملة، عشان ما نضاعفش وقت الانتظار في حالة الفشل الحقيقي
    if (first.timedOut) return null;
    const second = await printOnce(exe, html);
    return second.buf;
  });
}

module.exports = { htmlToPdf, findBrowser };

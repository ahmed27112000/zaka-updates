// الرجوع لإصدار قديم — بيرجّع كل ملفات البرنامج من النسخة الاحتياطية، وبيشيل أي ملف
// ضافه التحديث (عدا فولدر data)، عشان مايبقاش فيه خليط إصدارات.
// الاستخدام:
//   ROLLBACK.bat              → بيعرض النسخ ويختار منها
//   ROLLBACK.bat --list       → يعرض النسخ بس
//   ROLLBACK.bat --to 2.8.0   → يرجع لأحدث نسخة احتياطية بالإصدار ده
const fs = require('fs');
const path = require('path');
const net = require('net');

const ROOT = path.resolve(__dirname, '..', '..');
const BACKUPS = path.join(ROOT, 'data', 'backups');
const SKIP_DIRS = ['data', 'releases'];

const args = process.argv.slice(2);
const has = f => args.indexOf(f) !== -1;
const val = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : ''; };

function say(s) { console.log(s == null ? '' : String(s)); }

function cmpVer(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// النسخ مرتبة رقميًا (2.10 بعد 2.9) وبعدين بالتاريخ
function listBackups() {
  try {
    return fs.readdirSync(BACKUPS).filter(d => {
      try { return fs.statSync(path.join(BACKUPS, d)).isDirectory(); } catch (e) { return false; }
    }).sort((a, b) => {
      const va = String(a).split('-')[0], vb = String(b).split('-')[0];
      return cmpVer(vb, va) || String(b).localeCompare(String(a));
    });
  } catch (e) { return []; }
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

function walk(root, base, out) {
  base = base || root;
  out = out || [];
  for (const name of fs.readdirSync(root)) {
    const full = path.join(root, name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (SKIP_DIRS.indexOf(rel.split('/')[0]) !== -1) continue;
    if (rel.indexOf('node_modules/') !== -1) continue;
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (st.isDirectory()) walk(full, base, out);
    else out.push(rel);
  }
  return out;
}

function walkDir(root, base) {
  const out = [];
  for (const name of fs.readdirSync(root)) {
    const full = path.join(root, name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (st.isDirectory()) out.push.apply(out, walkDir(full, base));
    else out.push(rel);
  }
  return out;
}

function copyOne(dir, rel) {
  const src = path.join(dir, rel);
  const dst = path.join(ROOT, rel);
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function swapBaileysIfNeeded(version) {
  const v = String(version || '').split('.').map(n => parseInt(n, 10) || 0);
  const older = (v[0] < 2) || (v[0] === 2 && (v[1] || 0) < 10);
  if (!older) return;
  const nm = path.join(ROOT, 'app', 'node_modules', '@whiskeysockets');
  const cur = path.join(nm, 'baileys');
  const legacy = path.join(nm, 'baileys-legacy6');
  let curMajor = '';
  try { curMajor = String(JSON.parse(fs.readFileSync(path.join(cur, 'package.json'), 'utf8')).version).split('.')[0]; } catch (e) {}
  if (curMajor !== '7' || !fs.existsSync(legacy)) return;
  const park = path.join(nm, 'baileys-v7-parked');
  try { fs.rmSync(park, { recursive: true, force: true }); } catch (e) {}
  fs.renameSync(cur, park);
  fs.renameSync(legacy, cur);
  say('(رجّعت مكتبة واتساب 6 كمان، عشان الإصدار القديم ده بيشتغل بيها)');
}

function programRunning() {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port: 3210 });
    let done = false;
    const fin = v => { if (!done) { done = true; try { s.destroy(); } catch (e) {} resolve(v); } };
    s.setTimeout(1200);
    s.on('connect', () => fin(true));
    s.on('timeout', () => fin(false));
    s.on('error', () => fin(false));
  });
}

function restore(dirName) {
  const dir = path.join(BACKUPS, dirName);
  if (!fs.existsSync(dir)) { say('مفيش نسخة احتياطية بالاسم ده: ' + dirName); process.exit(1); }

  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'files.json'), 'utf8')); } catch (e) {}
  let big = {};
  try { big = JSON.parse(fs.readFileSync(path.join(dir, 'big.json'), 'utf8')) || {}; } catch (e) {}

  // نسخة احتياطية قديمة (اتعملت بإصدار قبل 2.9): مفيش فيها قايمة ملفات،
  // فبنرجّع اللي موجود فيها بس ومابنمسحش أي حاجة.
  if (!meta || !Array.isArray(meta.files) || !meta.files.length) {
    let n = 0;
    for (const sub of ['app/lib', 'app/public']) {
      const from = path.join(dir, sub);
      if (!fs.existsSync(from)) continue;
      for (const rel of walkDir(from, sub)) { copyOne(dir, rel); n++; }
    }
    if (fs.existsSync(path.join(dir, 'app/package.json'))) { copyOne(dir, 'app/package.json'); n++; }
    for (const f of fs.readdirSync(dir)) {
      if (/\.txt$/i.test(f) && f !== 'ROLLBACK.txt') { try { fs.copyFileSync(path.join(dir, f), path.join(ROOT, f)); n++; } catch (e) {} }
    }
    let v0 = '؟';
    try { v0 = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'package.json'), 'utf8')).version; } catch (e) {}
    say('');
    say('تم ✅ رجعت لإصدار ' + v0 + ' من نسخة احتياطية قديمة (' + dirName + ').');
    say('اترجّع ' + n + ' ملف. النسخة دي قديمة ومفيهاش قايمة كاملة، فماحذفتش أي ملف تاني.');
    say('فولدر data زي ما هو.');
    return;
  }

  const want = new Set((meta.files || []).map(f => f.rel));

  // 1) نرجّع كل ملف في النسخة الاحتياطية
  for (const rel of want) {
    const dst = path.join(ROOT, rel);
    const src = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
    } else if (big[rel]) {
      const from = path.join(BACKUPS, big[rel].from, rel);
      if (fs.existsSync(from)) fs.copyFileSync(from, dst);
    }
  }

  // 2) نشيل الملفات اللي التحديث ضافها بس. النسخ القديمة مالهاش قايمة (added.json)،
  // فبننضّف ملفات الكود جوه app بس — ملفات المستخدم في الفولدر مابتتلمسش.
  let removed = 0;
  let added = null;
  try { added = JSON.parse(fs.readFileSync(path.join(dir, 'added.json'), 'utf8')); } catch (e) {}
  if (!Array.isArray(added)) added = walk(ROOT).filter(r => /^app\/(lib|public)\//.test(r));
  for (const rel of added) {
    const full = path.resolve(ROOT, rel);
    if (want.has(rel) || full.indexOf(ROOT + path.sep) !== 0 || rel.split('/')[0] === 'data') continue;
    if (rel === 'files.json' || rel === 'big.json' || rel === 'ROLLBACK.txt') continue;
    try { fs.unlinkSync(full); removed++; } catch (e) {}
  }

  let now = '؟';
  try { now = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'package.json'), 'utf8')).version; } catch (e) {}

  // الإصدارات قبل 2.10 كانت بتستخدم مكتبة واتساب 6 (CommonJS). لو رجعنا لإصدار قديم
  // والمكتبة الحالية 7 (ESM)، بنبدّل المكتبتين مكان بعض عشان البرنامج يشتغل زي ما كان.
  try { swapBaileysIfNeeded(now); } catch (e) {}
  say('');
  say('تم ✅ رجعت لإصدار ' + now + ' (نسخة ' + dirName + ').');
  say('اترجّع ' + want.size + ' ملف' + (removed ? '، واتشال ' + removed + ' ملف ضافه التحديث' : '') + '.');
  say('فولدر data زي ما هو — الطلاب والصور والسجل والجلسات مالمسهمش.');
  say('افتح START.bat عادي.');
}

async function main() {
  const all = listBackups();
  say('برنامج إرسال الشيتات — الرجوع لإصدار قديم');
  say('');

  if (!all.length) {
    say('مفيش نسخ احتياطية لسه. النسخ بتتعمل لوحدها مع كل تحديث في data\\backups.');
    return;
  }

  if (has('--list')) {
    say('النسخ الاحتياطية المتاحة (الأحدث الأول):');
    all.forEach((d, i) => say('  ' + (i + 1) + ') ' + d));
    return;
  }

  if (await programRunning()) {
    say('البرنامج شغال دلوقتي. اقفل نافذة START.bat الأول وبعدين جرّب تاني.');
    process.exit(1);
  }

  const want = val('--to');
  let pick = '';
  if (want) {
    const hit = all.filter(d => String(d).split('-')[0] === String(want).replace(/^v/, ''));
    if (!hit.length) { say('مفيش نسخة احتياطية بالإصدار ' + want + '. المتاح: ' + all.map(d => String(d).split('-')[0]).join(', ')); process.exit(1); }
    pick = hit[0];
  } else {
    say('النسخ الاحتياطية المتاحة (الأحدث الأول):');
    all.forEach((d, i) => say('  ' + (i + 1) + ') ' + d));
    say('');
    const ans = await new Promise(resolve => {
      const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
      rl.question('اكتب رقم النسخة اللي عايز ترجع لها (أو Enter للخروج): ', a => { rl.close(); resolve(String(a).trim()); });
    });
    if (!ans) { say('ماعملتش حاجة.'); return; }
    const idx = parseInt(ans, 10);
    if (!idx || idx < 1 || idx > all.length) { say('رقم غلط.'); process.exit(1); }
    pick = all[idx - 1];
  }

  // تأكيد قبل الرجوع (بند 2.9-5): y/yes بس
  say('');
  say('هترجع لنسخة: ' + pick + ' (الإصدار ' + String(pick).split('-')[0] + ')');
  const ok = await new Promise(resolve => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question('متأكد؟ اكتب y للموافقة (أي حاجة تانية = إلغاء): ', a => {
      rl.close();
      const x = String(a == null ? '' : a).trim().toLowerCase();
      resolve(x === 'y' || x === 'yes');
    });
  });
  if (!ok) { say('تمام — ماعملتش حاجة.'); return; }
  restore(pick);
}

module.exports = { listBackups, restore, walk, cmpVer };

if (require.main === module) {
  main().catch(e => { say('حصل خطأ: ' + (e && e.message ? e.message : e)); process.exit(1); });
}

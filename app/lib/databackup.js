// نسخ احتياطي لبيانات المستخدم (الطلاب، الإعدادات، السجل، الردود، درجات التصحيح).
// data/backups فيها نسخ ملفات البرنامج بس، فالبيانات ليها مجلد لوحدها: data/backups-data.
// جلسات واتساب والصور مش جوه النسخة: الجلسة القديمة بتبوّظ الربط، والصور حجمها كبير.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const KEEP = { daily: 14, before: 20 };
const root = () => path.join(store.DATA, 'backups-data');
const p2 = n => String(n).padStart(2, '0');

function stamp(d) {
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '_' +
    p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()) + '-' + String(d.getMilliseconds()).padStart(3, '0');
}

function list(kind) {
  try { return fs.readdirSync(root()).filter(n => n.indexOf(kind + '_') === 0).sort(); } catch (e) { return []; }
}

// kind: daily (كل يوم) أو before (قبل عملية بتمسح). النسخة بتتكتب في مجلد مؤقت
// وبعدها بتتسمّى، فالنسخة اللي اسمها كامل محتواها كامل.
function snapshot(kind, reason) {
  const name = kind + '_' + stamp(new Date()) + (reason ? '_' + reason : '');
  const tmp = path.join(root(), '.tmp-' + name);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    for (const f of fs.readdirSync(store.DATA)) {
      if (/\.(json|jsonl)$/i.test(f)) fs.copyFileSync(path.join(store.DATA, f), path.join(tmp, f));
    }
    const g = path.join(store.DATA, 'grading');
    if (fs.existsSync(g)) {
      for (const id of fs.readdirSync(g)) {
        const src = path.join(g, id, 'session.json');
        if (!fs.existsSync(src)) continue;
        fs.mkdirSync(path.join(tmp, 'grading', id), { recursive: true });
        fs.copyFileSync(src, path.join(tmp, 'grading', id, 'session.json'));
      }
    }
    fs.renameSync(tmp, path.join(root(), name));
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) {}
    throw e;
  }
  const all = list(kind);
  for (const old of all.slice(0, Math.max(0, all.length - KEEP[kind]))) {
    try { fs.rmSync(path.join(root(), old), { recursive: true, force: true }); } catch (e) {}
  }
  return name;
}

function daily() {
  const day = stamp(new Date()).slice(0, 10);
  if (list('daily').some(n => n.indexOf('daily_' + day) === 0)) return '';
  return snapshot('daily');
}

// قبل أي مسح. بترمي خطأ لو النسخة فشلت، فالمسح مايحصلش من غير نسخة.
function before(reason) { return snapshot('before', reason); }

function start(log) {
  const run = () => { try { const n = daily(); if (n) log('نسخة احتياطية يومية: ' + n); } catch (e) { log('النسخة الاحتياطية فشلت: ' + ((e && e.message) || e)); } };
  run();
  const t = setInterval(run, 60 * 60 * 1000);
  if (t.unref) t.unref();
}

module.exports = { snapshot, daily, before, start, list, root };

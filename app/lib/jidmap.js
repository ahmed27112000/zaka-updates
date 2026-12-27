// خريطة رقم الموبايل <-> معرّف واتساب الداخلي (LID)
// واتساب بقى بيستخدم LID في العناوين، والإرسال لرقم الموبايل مباشرة بيرجع bad-request
// فبنحوّل الرقم لـ LID مرة واحدة ونحفظه ونستخدمه بعد كده.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const FILE = () => path.join(store.DATA, 'jidmap.json');
const MAX_AGE = 7 * 24 * 60 * 60 * 1000; // نعيد الفحص كل أسبوع

let cache = null;

function load() {
  if (cache) return cache;
  let raw = '';
  try {
    raw = fs.readFileSync(FILE(), 'utf8');
    cache = JSON.parse(raw) || {};
  } catch (e) {
    if (e.code !== 'ENOENT') store.keepCorruptCopy('jidmap', raw);   // نسخة من التالف + تحذير في الشاشة
    cache = {};
  }
  return cache;
}

function save() {
  try {
    const tmp = FILE() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 1));
    fs.renameSync(tmp, FILE());
  } catch (e) {
    try { fs.writeFileSync(FILE(), JSON.stringify(cache, null, 1)); } catch (e2) {}
  }
}

function norm(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function get(phone) {
  return load()[norm(phone)] || null;
}

// lid ممكن يرجع "123456" أو "123456@lid" — نوحّده
function lidJid(lid) {
  if (!lid) return null;
  const s = String(lid);
  return s.includes('@') ? s : s + '@lid';
}

function set(phone, data) {
  const p = norm(phone);
  if (!p) return null;
  const all = load();
  const prev = all[p] || {};
  all[p] = {
    lid: data.lid !== undefined ? lidJid(data.lid) : (prev.lid || null),
    exists: data.exists !== undefined ? !!data.exists : (prev.exists !== undefined ? prev.exists : null),
    at: Date.now()
  };
  save();
  return all[p];
}

// بنتعلم الربط لما نشوف رسالة فيها الرقم والـ LID مع بعض
function learn(phone, lid) {
  const p = norm(phone);
  const l = lidJid(lid);
  if (!p || !l) return;
  const all = load();
  if (all[p] && all[p].lid === l) return;
  all[p] = Object.assign({}, all[p] || {}, { lid: l, exists: true, at: Date.now() });
  save();
}

// LID -> رقم موبايل (للرسايل الجاية)
function phoneForLid(lid) {
  const l = lidJid(lid);
  if (!l) return '';
  const all = load();
  for (const p of Object.keys(all)) {
    if (all[p] && all[p].lid === l) return p;
  }
  return '';
}

function isFresh(rec) {
  return !!(rec && rec.at && (Date.now() - rec.at) < MAX_AGE);
}

function clear() {
  cache = {};
  save();
  return true;
}

function stats() {
  const all = load();
  const keys = Object.keys(all);
  return {
    total: keys.length,
    withLid: keys.filter(k => all[k] && all[k].lid).length,
    missing: keys.filter(k => all[k] && all[k].exists === false).length
  };
}

module.exports = { get, set, learn, phoneForLid, lidJid, isFresh, clear, stats };

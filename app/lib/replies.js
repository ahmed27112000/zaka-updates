// سجل ردود أولياء الأمور — بيتسجّل من الرسائل الجاية على أرقام البرنامج
const fs = require('fs');
const path = require('path');
const store = require('./store');

const FILE = () => path.join(store.DATA, 'replies.json');

let cache = null;

function load() {
  if (cache) return cache;
  let raw = '';
  try {
    raw = fs.readFileSync(FILE(), 'utf8');
    cache = JSON.parse(raw) || {};
  } catch (e) {
    if (e.code !== 'ENOENT') store.keepCorruptCopy('replies', raw);   // نسخة من التالف + تحذير في الشاشة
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

// phone = أرقام ولي الأمر بصيغة دولية (201012345678)
function record(phone, ts, text, senderId) {
  const p = String(phone || '').replace(/\D/g, '');
  if (!p) return;
  const all = load();
  const cur = all[p] || { first: ts, last: ts, count: 0 };
  cur.count = (cur.count || 0) + 1;
  if (!cur.first || ts < cur.first) cur.first = ts;
  if (!cur.last || ts > cur.last) cur.last = ts;
  if (text) cur.lastText = String(text).slice(0, 300);
  if (senderId) cur.senderId = senderId;
  all[p] = cur;
  save();
  return cur;
}

function get(phone) {
  return load()[String(phone || '').replace(/\D/g, '')] || null;
}

function all() {
  return load();
}

function count() {
  return Object.keys(load()).length;
}

function remove(phone) {
  const p = String(phone || '').replace(/\D/g, '');
  const all = load();
  if (all[p]) { delete all[p]; save(); return true; }
  return false;
}

function clear() {
  cache = {};
  save();
  return true;
}

module.exports = { record, get, all, count, clear, remove };

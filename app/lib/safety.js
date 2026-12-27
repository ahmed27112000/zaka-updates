// قواعد تقليل خطر الحظر: ساعات الإرسال، تسخين الأرقام الجديدة، وطلبات وقف الرسايل.
const store = require('./store');
const DAY = 86400000;

// ---------- ساعات الإرسال ----------
function outsideHours(cfg, now) {
  if (!cfg || cfg.hoursOn === false) return false;
  const from = Number(cfg.hourFrom), to = Number(cfg.hourTo);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return false;
  const h = new Date(Number(now) || Date.now()).getHours();
  return from < to ? (h < from || h >= to) : (h < from && h >= to);
}

// الإرسال اللي بات مستني للصبح: كل رقم يبدأ في دقيقة مختلفة (لحد 20 دقيقة بعد الفتح)
function openingWait(cfg, sid, startedAt, now) {
  if (!cfg || cfg.hoursOn === false) return false;
  const t = Number(now) || Date.now();
  const open = new Date(t).setHours(Number(cfg.hourFrom) || 0, 0, 0, 0);
  if (t < open || startedAt >= open) return false;
  let h = 0;
  for (const c of sid + '|' + open) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return t < open + (h % (20 * 60)) * 1000;
}

// ---------- تسخين الرقم الجديد ----------
// أول يوم 15 رسالة، وبعدها 5 زيادة بعد كل يوم الرقم بعت فيه فعلًا، لحد الحد اليومي بتاعه.
// الرقم اللي يقف أكتر من 3 أيام بيرجع خطوة عن كل يوم زيادة، فمابيرجعش يبعت كتير مرة واحدة.
const dayOf = t => Math.round(new Date(t).setHours(12, 0, 0, 0) / DAY);
function useDays() { return store.get('sender-days', {}) || {}; }
function stepsOn(rec, day, top) {
  if (!rec) return 0;
  const gap = day - rec.last;
  if (gap <= 0) return Math.min(rec.n, top);
  return Math.max(0, Math.min(rec.n + 1, top) - Math.max(0, gap - 3));
}
function noteUse(sid, ts) {
  const d = useDays(), day = dayOf(Number(ts) || Date.now()), rec = d[sid];
  if (rec && rec.last >= day) return;
  d[sid] = { n: stepsOn(rec, day, 40), last: day };
  store.set('sender-days', d);
}
function capOf(sender, cfg, now) {
  const cap = Number(sender.dailyCap) || Number(cfg.dailyCap) || 50;
  if (cfg.warmup === false) return cap;
  const top = Math.max(0, Math.ceil((cap - 15) / 5));
  return Math.min(cap, 15 + 5 * stepsOn(useDays()[sender.id], dayOf(Number(now) || Date.now()), top));
}

// ---------- وقف الرسايل ----------
const digits = p => String(p || '').replace(/\D/g, '');
function optouts() { return store.get('optout', {}) || {}; }
function isOut(phone) { return !!optouts()[digits(phone)]; }
function setOut(phone, on, text) {
  const p = digits(phone), d = optouts();
  if (!p) return;
  if (on) d[p] = d[p] || { at: Date.now(), text: String(text || '').slice(0, 200) };
  else delete d[p];
  store.set('optout', d);
}
// الرسالة كلها لازم تبقى طلب وقف صريح — كلمة «وقف» جوه كلام عادي مابتتحسبش
const STOP = new Set(['وقف', 'اوقف', 'توقف', 'ايقاف', 'الغاء', 'الغاء الاشتراك', 'وقف الرسايل', 'وقف الرسائل', 'اوقف الرسايل',
  'اوقف الرسائل', 'مش عايز رسايل', 'مش عايزه رسايل', 'بلاش رسايل', 'متبعتش تاني', 'ماتبعتش تاني', 'متبعتليش تاني', 'stop', 'unsubscribe']);
function isStopText(text) {
  const t = String(text || '').toLowerCase().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')
    .replace(/[^a-z\u0600-\u06FF ]/g, ' ').replace(/[؟،؛]/g, ' ').replace(/\s+/g, ' ').trim();
  return STOP.has(t) || STOP.has(t.replace(/^(لو سمحت|من فضلك) | (لو سمحت|من فضلك)$/g, ''));
}
const STOP_LINE = 'لو مش حابب تستلم رسايل على الرقم ده، ابعت: وقف';
function withStopLine(text) { return /وقف/.test(text) ? text : text + '\n\n' + STOP_LINE; }

module.exports = { outsideHours, openingWait, noteUse, capOf, optouts, isOut, setOut, isStopText, withStopLine };

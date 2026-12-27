// قفل الأمان الأخير: كل رسالة لازم تعدّي من هنا قبل ما تروح لواتساب.
// باقي البرنامج بيحسب الفواصل والحدود؛ القفل ده بيمنع الدفعة المفاجئة حتى لو الحساب ده غلط.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const safety = require('./safety');

const SENDER_DAY_MAX = 200;      // سقف الرقم في اليوم، حتى مع «تجاوز الحد اليومي»
const SWITCH_MS = 4000;          // أقل وقت بين وليّين مختلفين من نفس الرقم (المحرك أقل حاجة عنده 5 ثواني)
const WELCOME_MS = 24 * 3600000; // ترحيب واحد لولي الأمر في اليوم، من أي رقم
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SEND_LIMIT_MS = 5 * 60000; // رسالة ماخلصتش في 5 دقايق = «مش مؤكدة»، والرقم مايفضلش محجوز

// ساعة البرنامج مابترجعش لورا: آخر وقت شافه البرنامج بيتحفظ على الديسك (clockfloor.json)،
// والساعة المنطقية = max(ساعة الجهاز، آخر وقت محفوظ). من غير كده، ساعة الويندوز لما ترجع
// يومين كانت بتصفّر عدّاد اليوم وتفتح سقف الـ200 من جديد، وإرسال واحد وانت راجع بيضيّع عدّاد النهاردة.
const FLOOR_WRITE_MS = 60000;   // مش بنكتب على الديسك مع كل نداء — اليوم الجديد أو كل دقيقة
// لو المحفوظ سابق ساعة الجهاز بأكتر من كده، يبقى الساعة اتلخبطت (مش رجوع بسيط).
// من غير الحد ده، ساعة غلط طلعت 2028 كانت بتجمّد العدّاد والترحيب لسنين.
const FLOOR_MAX_AHEAD_MS = 3 * 86400000;
const RESET_FILE = 'clockfloor.reset';   // ملف في data/ بيصفّر الساعة المحفوظة (بإيد المستخدم)
let floor = null;               // آخر وقت شفناه (في الذاكرة)
let floorSavedAt = 0;           // آخر مرة كتبناه على الديسك
let lastReset = null;           // آخر إعادة ضبط (للعرض في الإعدادات)
const dayOf = ms => new Date(ms).toLocaleDateString('en-CA');
function resetPath() { return path.join(store.DATA, RESET_FILE); }

// إعادة ضبط الساعة المحفوظة: من زر في الإعدادات أو ملف data/clockfloor.reset.
// بعدها «النهاردة» بتبقى من ساعة الجهاز من جديد (والعدّاد بيبدأ يوم جديد).
function resetClock(reason) {
  floor = 0;
  floorSavedAt = 0;
  try { store.set('clockfloor', 0); } catch (e) { console.error('clockfloor: ' + e.message); }
  try { fs.unlinkSync(resetPath()); } catch (e) { /* مفيش ملف — عادي */ }
  lastReset = { at: Date.now(), reason: String(reason || 'manual') };
  return Object.assign({}, lastReset, { day: today() });
}
function clockInfo() {
  const now = Date.now();
  const stored = floor === null ? (() => { try { return Number(store.get('clockfloor', 0)) || 0; } catch (e) { return 0; } })() : floor;
  return { stored: stored, now: now, aheadMs: Math.max(0, stored - now), maxAheadMs: FLOOR_MAX_AHEAD_MS, reset: lastReset, day: today() };
}

function floorNow() {
  if (floor === null) {
    try { floor = Number(store.get('clockfloor', 0)) || 0; } catch (e) { floor = 0; }
    // ملف إعادة الضبط، أو فرق كبير لقدام = الساعة المحفوظة مش موثوقة، منصدّقهاش
    let hasReset = false;
    try { hasReset = fs.existsSync(resetPath()); } catch (e) { hasReset = false; }
    if (hasReset || (floor && floor - Date.now() > FLOOR_MAX_AHEAD_MS)) {
      floor = 0;
      try { store.set('clockfloor', 0); } catch (e) { console.error('clockfloor: ' + e.message); }
      try { fs.unlinkSync(resetPath()); } catch (e) { /* اتمسح خلاص */ }
      lastReset = { at: Date.now(), reason: hasReset ? 'reset-file' : 'skew' };
    }
  }
  const dev = Date.now();
  if (dev > floor) {
    floor = dev;
    if (dayOf(dev) !== dayOf(floorSavedAt) || dev - floorSavedAt > FLOOR_WRITE_MS) {
      floorSavedAt = dev;
      try { store.set('clockfloor', dev); } catch (e) { console.error('clockfloor: ' + e.message); }
    }
  }
  return dev > floor ? dev : floor;
}
// «النهاردة» من الساعة اللي مابترجعش لورا — مش من ساعة الجهاز على طول
const today = () => dayOf(floorNow());

// الوقت من آخر رسالة بساعة ثابتة، عشان تغيير ساعة الويندوز مايوقفش الإرسال ولا يلغي الفاصل
const mono = new Map();
function since(sid, last) {
  const m = mono.get(sid);
  const ms = m && m.at === last.at ? performance.now() - m.mono : Date.now() - last.at;
  return ms >= 0 ? ms : null;    // null = الساعة رجعت لورا ومانعرفش
}
function stamp(sid, phone) { const at = Date.now(); mono.set(sid, { at, mono: performance.now() }); return { phone, at }; }
// تسجيل بعد ما الرسالة خرجت: لو القرص رفض، الرسالة تفضل محسوبة وصلت (الذاكرة اتحدّثت)
function keep(d) { try { store.set('sendguard', d); } catch (e) { console.error('sendguard: ' + e.message); } }

function book() {
  const d = store.get('sendguard', null) || {};
  // اليوم من الساعة اللي مابترجعش لورا: رجوع ساعة الجهاز مايصفّرش العدّاد ولا يفتح السقف
  if (d.day !== today()) return { day: today(), phones: {}, senders: {}, last: d.last || {}, welcome: d.welcome || {} };
  for (const k of ['phones', 'senders', 'last', 'welcome']) if (!d[k] || typeof d[k] !== 'object') d[k] = {};
  return d;
}
const parentMax = cfg => Math.min(50, Math.max(1, Math.round(Number(cfg.parentDayMax)) || 15));
// الترحيب اليومي كمان على الساعة اللي مابترجعش لورا: رجوع الساعة مايفتحش ترحيب تاني
function welcomeRecent(phone) { return floorNow() - (Number(book().welcome[phone]) || 0) < WELCOME_MS; }
function phoneLeft(phone, cfg) { return Math.max(0, parentMax(cfg) - (Number(book().phones[phone]) || 0)); }
function senderLeft(sid) { return Math.max(0, SENDER_DAY_MAX - (Number(book().senders[sid]) || 0)); }

// stop = نوقف الإرسال كله: القاعدة دي مابتتكسرش غير لو فيه غلطة في البرنامج
function refuse(text, stop) { const e = new Error('قفل الأمان: ' + text); e.guard = true; e.stopAll = !!stop; return e; }

const queue = new Map();         // رسالة واحدة في المرة لكل رقم مرسل
async function send(m, go) {
  const prev = queue.get(m.senderId) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => sendOne(m, go));
  queue.set(m.senderId, run.catch(() => {}));
  return run;
}

async function sendOne(m, go) {
  const cfg = store.config();
  const phone = String(m.phone);
  const last = book().last[m.senderId];
  if (last && last.phone === phone) {
    // سقف الفاصل 10 ثواني — الواجهة بتسمح 2 لـ10، وكان مكتوب 1000ms (ثانية واحدة) فالإعداد فوق ثانية كان بيتقص
    const need = Math.min(10000, Math.max(0, Number(cfg.sameNumberGap) || 0) * 1000), gone = since(m.senderId, last);
    const gap = gone === null ? need : need - gone;
    if (gap > 0) await sleep(gap);
  }
  let gone = last ? since(m.senderId, last) : Infinity;
  if (gone === null) { await sleep(SWITCH_MS); gone = SWITCH_MS; }
  const d = book();
  if (!m.test) {
    if (safety.isOut(phone)) throw refuse('ولي الأمر طلب وقف الرسايل');
    if (m.code !== undefined) {
      const st = store.students().find(s => s.code === m.code);
      if (!st || String(st.phone) !== phone) throw refuse('رقم ولي أمر الطالب ' + m.code + ' اتغيّر أثناء الإرسال — الورقة مااتبعتتش للرقم القديم');
    }
    if ((Number(d.phones[phone]) || 0) >= parentMax(cfg)) throw refuse('ولي الأمر وصل أقصى عدد رسايل في اليوم (' + parentMax(cfg) + ')');
    if (m.welcome && welcomeRecent(phone)) throw refuse('ولي الأمر استلم ترحيب خلال آخر 24 ساعة');
  }
  if ((Number(d.senders[m.senderId]) || 0) >= SENDER_DAY_MAX) throw refuse('الرقم وصل ' + SENDER_DAY_MAX + ' رسالة النهاردة');
  if (last && last.phone !== phone && gone < SWITCH_MS) throw refuse('رسالتين لاتنين مختلفين ورا بعض من نفس الرقم من غير فاصل — الإرسال كله وقف', true);

  // بنسجّل قبل ما الرسالة تطلع: لو البرنامج اتقفل في اللحظة دي، العدّاد والترحيب مايضيعوش
  const oldWelcome = d.welcome[phone];
  d.senders[m.senderId] = (Number(d.senders[m.senderId]) || 0) + 1;
  if (!m.test) d.phones[phone] = (Number(d.phones[phone]) || 0) + 1;
  if (m.welcome && !m.test) d.welcome[phone] = floorNow();
  d.last[m.senderId] = stamp(m.senderId, phone);
  const nowMs = floorNow();
  for (const p of Object.keys(d.welcome)) if (nowMs - d.welcome[p] > WELCOME_MS) delete d.welcome[p];
  store.set('sendguard', d);
  let timer;
  try {
    return await Promise.race([go(), new Promise((_, no) => { timer = setTimeout(() => { const e = new Error('مش مؤكد إنها وصلت — واتساب ماردّش. اسأل ولي الأمر قبل ما تعيدها'); e.unsure = true; no(e); }, SEND_LIMIT_MS); })]);
  }
  catch (e) {
    if (!(e && e.unsure)) {       // أكيد ماوصلتش: مابتتحسبش
      const n = book();
      if (n.senders[m.senderId]) n.senders[m.senderId]--;
      if (!m.test && n.phones[phone]) n.phones[phone]--;
      if (m.welcome && !m.test) { if (oldWelcome) n.welcome[phone] = oldWelcome; else delete n.welcome[phone]; }
      keep(n);
    }
    throw e;
  } finally {
    clearTimeout(timer);
    const n = book(); n.last[m.senderId] = stamp(m.senderId, phone); keep(n);
  }
}
module.exports = { send, welcomeRecent, phoneLeft, senderLeft, parentMax, SENDER_DAY_MAX, today, floorNow, resetClock, clockInfo, FLOOR_MAX_AHEAD_MS };

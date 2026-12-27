// بند 2.20.1 (طلب أحمد): الترحيب التاني بعد الأيام المحددة بيتبعت تلقائيًا،
// من غير ما حد يضغط حاجة، طول ما البرنامج شغال.
// القاعدة: استلم ترحيب واحد بالظبط + عدّت الأيام + ماردّش + لسه مجالهوش شيتات.
// مابيبعتش ترحيب أول لأرقام جديدة — ده بيبقى بزر «الترحيب فقط» بس.
const store = require('./store');
const engine = require('./engine');
const safety = require('./safety');

const EVERY_MS = 30 * 60 * 1000;          // فحص كل نص ساعة
const QUIET_FROM = 9;                     // مابيبعتش قبل ٩ الصبح
const QUIET_TO = 22;                      // ولا بعد ١٠ بالليل
const RETRY_MS = 12 * 60 * 60 * 1000;     // نفس الرقم مايتحاولش أكتر من مرة كل ١٢ ساعة

function dueList(now) {
  const t = Number(now) || Date.now();
  const cfg = store.config();
  const w = (cfg && cfg.welcome) || {};
  if (!String(w.text || '').trim() && !engine.welcomeVariants(cfg).length) return [];
  const rep = w.repeat || {};
  if (rep.enabled === false) return [];
  const log = store.readLog();
  const { sent: codesSent } = engine.codesState(log);
  const guardians = engine.buildGuardians(store.students());
  const assign = engine.resolveAssign();
  const tries = store.autoWelcomeTries();
  return guardians.filter(g => engine.welcomeRepeatDue(g, cfg, { codesSent }, assign[g.phone])
    && t - (Number(tries[g.phone]) || 0) > RETRY_MS);
}

function inQuietHours(now) {
  const h = new Date(Number(now) || Date.now()).getHours();
  return h < QUIET_FROM || h >= QUIET_TO;
}

// فحصة واحدة. opts: {now, log, ignoreQuiet}
function tick(opts) {
  opts = opts || {};
  const now = Number(opts.now) || Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  if ((inQuietHours(now) || safety.outsideHours(store.config(), now)) && !opts.ignoreQuiet) return { started: false, reason: 'quiet', count: 0 };
  if (engine.engine && engine.engine.running) return { started: false, reason: 'busy', count: 0 };
  const due = dueList(now);
  if (!due.length) return { started: false, reason: 'none', count: 0 };
  store.markAutoWelcomeTries(due.map(g => g.phone));
  try { log('ترحيب تاني تلقائي: ' + due.length + ' ولي أمر'); } catch (e) {}
  Promise.resolve(engine.engine.start({ welcomeOnly: true, repeatOnly: true })).catch(() => {});
  return { started: true, reason: 'sent', count: due.length, phones: due.map(g => g.phone) };
}

// بيشتغل مع البرنامج: فحص كل نص ساعة، وأول فحص بعد ٥ دقايق من الفتح
// (بنسيب وقت لجلسات واتساب ترجع قبل أي إرسال).
function start(log) {
  const run = () => { try { tick({ log }); } catch (e) {} };
  const every = setInterval(run, EVERY_MS);
  if (every.unref) every.unref();
  const first = setTimeout(run, 5 * 60 * 1000);
  if (first.unref) first.unref();
  return every;
}

module.exports = { tick, start, dueList, inQuietHours, EVERY_MS, QUIET_FROM, QUIET_TO, RETRY_MS };

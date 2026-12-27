// تطبيع أرقام الموبايل (مصر افتراضياً) + تحويلها لصيغة واتساب
//
// القاعدة: مفيش تخمين. لو الرقم ناقص خانة أو زيادة، بنرفضه ونقول السبب
// بدل ما نحوّله لرقم تاني غلط (كان بيحصل قبل كده مع أرقام الـ10 خانات).

// الأرقام العربي-هندية (٠١٢) والفارسية (۰۱۲) والكاملة العرض (０１２) بتتحوّل لإنجليزي
// قبل التنضيف. قبل كده «٠١٠١٢٣٤٥٦٧٨» كان بيتشال كله والرقم يترفض وهو مكتوب صح.
const FOREIGN_DIGIT = /[\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g;
function toLatinDigits(raw) {
  return String(raw == null ? '' : raw).replace(FOREIGN_DIGIT, ch => {
    const c = ch.codePointAt(0);
    if (c >= 0x0660 && c <= 0x0669) return String(c - 0x0660);
    if (c >= 0x06F0 && c <= 0x06F9) return String(c - 0x06F0);
    return String(c - 0xFF10);
  });
}

function digitsOf(raw) {
  return toLatinDigits(raw).replace(/[^\d]/g, '');
}

function ccOf(cc) {
  const c = String(cc || '20').replace(/\D/g, '');
  return c || '20';
}

// تحقق صارم: بادئات الموبايل المصري المسموحة 010 / 011 / 012 / 015 بس
// (قبل كده كان بيقبل أي رقم ويدي "ملاحظة" — والنتيجة أرقام غلط بتتبعت وبتتحرق)
function strictCheck(num, cc) {
  if (cc !== '20') return { number: num, ok: true };
  if (/^201[0125]\d{8}$/.test(num)) return { number: num, ok: true };
  let why = 'الرقم مش مكتوب صح — لازم 11 خانة تبدأ بـ 010 أو 011 أو 012 أو 015';
  if (/^2013\d{8}$/.test(num)) why = 'البادئة 013 مش بادئة موبايل مصري (المسموح: 010 و011 و012 و015)';
  else if (!/^20/.test(num)) why = 'الرقم مش رقم مصري';
  return { number: '', ok: false, reason: why };
}

// بيرجّع { number, ok, reason }
// number = الرقم النهائي بصيغة دولية بدون + (مثال 201012345678)
function explain(raw, cc) {
  cc = ccOf(cc);
  let d = digitsOf(raw);
  if (!d) return { number: '', ok: false, reason: 'مفيش رقم' };
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length > 15) return { number: '', ok: false, reason: 'الرقم أطول من 15 خانة' };

  // 1) دولي بيبدأ بكود الدولة (201012345678)
  if (d.startsWith(cc)) {
    const rest = d.slice(cc.length);
    if (rest.length === 10) return strictCheck(d, cc);
    if (rest.length > 10) return { number: '', ok: false, reason: 'الرقم أطول من المتوقع (' + d.length + ' خانة)' };
    return { number: '', ok: false, reason: 'ناقص خانات (' + d.length + ' خانة)' };
  }

  // 2) محلي بيبدأ بصفر (01012345678)
  if (d.startsWith('0')) {
    const local = d.slice(1);
    if (local.length === 10) return strictCheck(cc + local, cc);
    return {
      number: '', ok: false,
      reason: 'الرقم ' + d.length + ' خانة والمفروض 11 خانة تبدأ بـ 01'
    };
  }

  // 3) موبايل مصري من غير الصفر (1012345678)
  if (d.length === 10 && d.startsWith('1')) return strictCheck(cc + d, cc);

  // 4) رقم دولة تانية بصيغته الدولية — البرنامج بيبعت لأرقام موبايل مصرية بس
  if (d.length >= 11) {
    return { number: '', ok: false, reason: 'الرقم مش مصري — المسموح أرقام موبايل مصرية (010 / 011 / 012 / 015)' };
  }

  return { number: '', ok: false, reason: 'الرقم ' + d.length + ' خانة بس — ناقص' };
}

function normalize(raw, cc) {
  return explain(raw, cc).number;
}

function toJid(phone) {
  return String(phone).replace(/[^\d]/g, '') + '@s.whatsapp.net';
}

function pretty(phone) {
  const d = String(phone || '');
  if (d.startsWith('20') && d.length === 12) return '0' + d.slice(2);
  return d;
}

function isValid(phone) {
  const d = String(phone || '');
  if (!/^\d{11,15}$/.test(d)) return false;
  if (d.startsWith('0')) return false;
  return true;
}

module.exports = { normalize, explain, toJid, pretty, isValid, toLatinDigits };

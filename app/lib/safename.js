// اسم ملف آمن من كود الطالب — من غير ما كودين مختلفين ياخدوا نفس الاسم.
// العربي والحروف والأرقام بيفضلوا زي ما هم، وأي رمز تاني بيتحوّل لـ%XX.
const crypto = require('crypto');

// أقصى طول لاسم الملف الجاي من الكود: مسار الويندوز بيكسر بعد 260 حرف،
// والكود الطويل كان بيعدّي الاستيراد وبعدها الصورة بتفشل في الحفظ.
const MAX = 64;

// أسماء محجوزة في الويندوز حتى لو معاها امتداد (CON.txt ملف مش مسموح)
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

const enc = ch => Array.from(Buffer.from(ch, 'utf8')).map(b => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
const hash = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function safeCode(code) {
  const raw = String(code == null ? '' : code);
  // حرف حرف بالكود بوينت (مش بالـcode unit): الإيموجي بيتحوّل لبايتاته كاملة،
  // فأي إيموجي مختلف بيطلع اسم مختلف. قبل كده نصّين من إيموجي كانوا بيبقوا %EF%BF%BD واحد.
  let out = '';
  for (const ch of raw) out += /^[\w\u0600-\u06FF\-.]$/u.test(ch) ? ch : enc(ch);
  // «.» و« » في آخر الاسم بيتشالوا في الويندوز، فـ«A.» و«A » كانوا هيبقوا نفس الملف
  out = out.replace(/[. ]+$/, m => m.split('').map(c => (c === '.' ? '%2E' : '%20')).join(''));
  // «.» و«..» أسماء خاصة في الويندوز، ماينفعش تبقى اسم ملف أو مجلد
  if (/^\.+$/.test(out)) out = out.replace(/\./g, '%2E');
  // الاسم المحجوز بيتزوّد قدامه %5F — حرف «_» في الكود بيفضل «_»، فمفيش كودين هيتلخبطوا
  if (RESERVED.test(out.split('.')[0])) out = '%5F' + out;
  // الكود الطويل: أول جزء + هاش الباقي، عشان يفضل فريد ومحدود الطول
  if (out.length > MAX) out = out.slice(0, MAX - 11) + '~' + hash(out).slice(0, 10);
  return out;
}

// من 2.20.8: كل حاجة بتستخدم safeCode — الحفظ والمطابقة. قبل كده imageops كانت
// بتستخدم fileBase (الكود زي ما هو إلا لو طويل)، فـCON.jpg كان بيتحفظ باسمه
// (ويفشل على ويندوز) ومطابقة الصور كانت بترجع فاضية، ونفس الحكاية مع الإيموجي القصير.
function fileBase(code) { return safeCode(code); }

// الاسم القديم اللي ممكن يكون الكود اتحفظ بيه قبل 2.20.8 (زي ما هو لو قصير).
// محتاجينه بس عشان نلاقي الصور اللي على الديسك من الإصدارات القديمة.
function legacyBase(code) {
  const s = String(code == null ? '' : code);
  return s.length > MAX ? safeCode(s) : s;
}

// كل الأسماء اللي ممكن الكود يبقى متخزّن بيها على الديسك — الجديد الأول
function baseNames(code) {
  const c = safeCode(code), l = legacyBase(code);
  return c === l ? [c] : [c, l];
}

// اسم مختصر جاي من كود طويل (فيه ~ + ١٠ حروف هاش في الآخر)
function isCapped(base) { return /~[0-9a-f]{10}(__p\d+)?$/.test(String(base == null ? '' : base)); }

// ويندوز مابيفرّقش بين A1 وa1 في أسماء الملفات، فالكودين دول نفس الكود عندنا
function codeKey(code) { return String(code == null ? '' : code).normalize('NFC').toLowerCase(); }
module.exports = { safeCode, fileBase, legacyBase, baseNames, isCapped, codeKey, MAX_SAFE: MAX };

// جزء «التصحيح» — من نموذج الإجابة لحد الكشف النهائي.
//
// الفكرة: البرنامج بيجهّز الحزمة (صور الأوراق + بيان الطلبة والأسئلة ودرجاتها +
// مكان رسم العلامات)، وInstinct بيرجّع ملف JSON فيه إجابات الطلبة وتقدير المقالي
// وعلامة كل سؤال ومكانها وسبب الغلط. البرنامج بيحسب الدرجات بنفسه (صح/غلط للموضوعي،
// وصفر/نص/كامل للمقالي — ممنوع أي كسر تاني)، وبيرسم العلامات على صورة الورقة.
//
// كل حاجة أوفلاين: مفيش أي موديل مدفوع ولا إنترنت. الملفات كلها في data/grading.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const imageops = require('./imageops');

// ---------- أنواع الأسئلة ----------
// الموضوعي بيتصحح صح/غلط بس، والمقالي بيتقيّم بتلات درجات: صفر، نص، كامل.
const TYPES = { mcq: 'اختيار من متعدد', tf: 'صح/خطأ', fill: 'كمّل', essay: 'مقالي' };
const OBJECTIVE = { mcq: true, tf: true, fill: true, essay: false };
const TYPE_ORDER = ['mcq', 'tf', 'fill', 'essay'];

const SCHEMA = 'bostagy-grading-v1';

// ---------- أدوات نصية ----------
// توحيد النص للمقارنة: تشكيل وتطويل وألف/همزة وى/ي وتاء مربوطة وأرقام عربية وعلامات ترقيم.
function normalize(s) {
  let x = String(s == null ? '' : s);
  x = x.replace(/[\u064B-\u0652\u0670\u0640\u06D6-\u06ED]/g, '');
  x = x.replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627');
  x = x.replace(/\u0649/g, '\u064A');
  x = x.replace(/\u0629/g, '\u0647');
  x = x.replace(/[\u0660-\u0669]/g, ch => String(ch.charCodeAt(0) - 0x0660));
  x = x.replace(/[\u06F0-\u06F9]/g, ch => String(ch.charCodeAt(0) - 0x06F0));
  x = x.replace(/[^\u0600-\u06FF0-9A-Za-z]+/g, ' ');
  x = x.replace(/\s+/g, ' ').trim().toLowerCase();
  return x;
}

// صح/خطأ: بنقبل الرموز والكلمات — عشان الملف اللي راجع من أي حد يتقري بنفس المعنى.
const TRUE_TOKENS = ['✓', '✔', 'صح', 'صحصح', 'ص', 'true', 't', '1', 'yes', 'نعم'];
const FALSE_TOKENS = ['✗', '✘', 'x', 'خطا', 'خطأ', 'غلط', 'غ', 'false', 'f', '0', 'no', 'لا'];
function tfValue(s) {
  // الرموز الأول: ✓ و✗ بيتشالوا في التوحيد (مش حروف عربية ولا أرقام)، فلازم نتشيك عليهم قبل أي حاجة
  const raw = String(s == null ? '' : s).trim();
  if (/^[✓✔✅]$/.test(raw)) return 'true';
  if (/^[✗✘❌xX]$/.test(raw)) return 'false';
  const n = normalize(s);
  if (!n) return '';
  if (TRUE_TOKENS.some(t => normalize(t) === n)) return 'true';
  if (FALSE_TOKENS.some(t => normalize(t) === n)) return 'false';
  return '';
}

// إجابة الاختيار من متعدد: بنقبل أ/ب/ج/د أو 1/2/3/4 — وبنوحّد الاتنين لرقم.
const MCQ_LETTERS = { 'ا': 1, 'أ': 1, 'a': 1, '1': 1, 'ب': 2, 'b': 2, '2': 2, 'ج': 3, 'c': 3, '3': 3, 'د': 4, 'd': 4, '4': 4 };
function mcqValue(s) {
  const n = normalize(s);
  if (!n) return '';
  if (MCQ_LETTERS[n]) return String(MCQ_LETTERS[n]);
  return n;
}

// بدائل الإجابة الصحيحة: بتتكتب في نموذج الإجابة مفصولة بـ |
function keyList(q) {
  return String((q && q.correct) || '').split('|').map(x => x.trim()).filter(Boolean);
}

// قيمة رقمية صريحة (بالإشارة والعلامة العشرية والكسر)، أو null لو مش رقم
function numOf(v) {
  const x = String(v == null ? '' : v).trim()
    .replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, c => String(c.charCodeAt(0) - 0x06F0))
    .replace(/\u066B/g, '.').replace(/[\u2212\u2013]/g, '-').replace(/\s+/g, '');
  const f = /^([-+]?\d+)\/(\d+)$/.exec(x);
  if (f) return Number(f[2]) ? Number(f[1]) / Number(f[2]) : null;
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(x) ? Number(x) : null;
}

function sameAnswer(q, answer) {
  const list = keyList(q);
  if (!list.length) return null;                     // مفيش إجابة صحيحة مسجلة
  const norm = (v) => {
    if (q.type === 'tf') return tfValue(v);
    if (q.type === 'mcq') return mcqValue(v);
    const n = numOf(v);           // -5 مش 5، و1.5 مش 1/5
    if (n !== null) return 'رقم:' + n;
    return normalize(v);
  };
  const a = norm(answer);
  if (!a) return false;
  return list.some(k => norm(k) === a);
}

// ---------- الدرجات ----------
function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// تقدير المقالي: صفر / نص / كامل بس. أي حاجة تانية بترجع null = مرفوضة برسالة.
const ESSAY_TOKENS = {
  zero: ['0', 'zero', 'صفر', 'صفر ', 'none', 'لا شيء', 'لا'],
  half: ['half', '0.5', 'نص', 'نصف', 'نصف الدرجة', 'نص الدرجة', '.5'],
  full: ['full', '1', 'كامل', 'كاملة', 'الدرجة كاملة', 'الدرجة كاملة', 'تمام']
};
function essayVerdict(v) {
  const n = normalize(v);
  if (!n) return '';
  for (const k of Object.keys(ESSAY_TOKENS)) {
    if (ESSAY_TOKENS[k].some(t => normalize(t) === n)) return k;
  }
  return '';
}

// درجة السؤال من التقدير — والتحقق إنها من التلات درجات المسموحة بالحرف
function essayScore(q, verdict) {
  const mark = round2(q.mark);
  // رقم؟ لازم يساوي صفر أو نص درجة السؤال أو درجته كاملة. «5» كانت بتتقري «.5» يعني نص،
  // و«1» كانت بتتحسب كامل مهما كانت درجة السؤال.
  const num = numOf(verdict);
  const v = num === null ? essayVerdict(verdict)
    : num === 0 ? 'zero' : num === mark ? 'full' : num === round2(mark / 2) ? 'half' : '';
  if (!v) return null;
  const score = v === 'zero' ? 0 : (v === 'half' ? round2(mark / 2) : mark);
  return { score, verdict: v };
}

// أسماء الملفات اللي جاية من الرفع ممكن توصل UTF-8 متقري كـlatin1 (ويندوز/متصفحات قديمة)
// فبتظهر «حروف ملخبطة» في الواجهة. بنرجّعها عربي، وبنجرّب الترميز المزدوج كمان.
// الاسم للعرض بس — الملف جوه الحزمة اسمه لاتيني.
function fixFileName(name) {
  let raw = String(name == null ? '' : name).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  if (!raw) return raw;
  const hasAr = s => /[\u0600-\u06FF]/.test(s);
  const high = s => /[\u00C0-\u00FF]/.test(s);
  if (hasAr(raw) || !high(raw)) return raw;
  try {
    const once = Buffer.from(raw, 'latin1').toString('utf8');
    if (hasAr(once) && !/\uFFFD/.test(once)) return once;
    if (high(once)) {
      const twice = Buffer.from(once, 'latin1').toString('utf8');
      if (hasAr(twice) && !/\uFFFD/.test(twice)) return twice;
    }
  } catch (e) { /* الاسم بيفضل زي ما هو */ }
  return raw;
}

// ---------- تخزين ----------
function rootDir() { return store.dataDir('grading'); }
function sessionDir(id) { return path.join(rootDir(), String(id)); }
function writeJsonAtomic(file, val) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(val, null, 1));
  fs.renameSync(tmp, file);
}

function indexDoc() {
  const d = store.get('grading-index', null);
  if (!d || typeof d !== 'object' || !Array.isArray(d.sessions)) return { sessions: [], activeId: '' };
  return d;
}
function saveIndex(d) { store.set('grading-index', d); }

function nextId() {
  const idx = indexDoc();
  let n = 0;
  for (const s of idx.sessions) {
    const m = String(s.id || '').match(/(\d+)$/);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return 'GR-' + String(n + 1).padStart(4, '0');
}

function getSession(id) {
  if (!id) return null;
  try {
    const raw = fs.readFileSync(path.join(sessionDir(id), 'session.json'), 'utf8');
    const s = JSON.parse(raw);
    if (!s || s.id !== id) return null;
    s.questions = Array.isArray(s.questions) ? s.questions : [];
    s.students = Array.isArray(s.students) ? s.students : [];
    s.sections = Array.isArray(s.sections) ? s.sections : [];
    s.keyFiles = Array.isArray(s.keyFiles) ? s.keyFiles : [];
    // أسماء اتحفظت زمان بترميز بايظ بتتصلح هنا وقت القراءة (من غير ما تترفع تاني)
    s.keyFiles = s.keyFiles.map(f => {
      const raw = String(f.original || f.name || '');
      const original = fixFileName(raw) || raw;
      return Object.assign({}, f, { original });
    });
    return s;
  } catch (e) { return null; }
}

function saveSession(s) {
  s.updatedAt = Date.now();
  const dir = sessionDir(s.id);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonAtomic(path.join(dir, 'session.json'), s);
  const idx = indexDoc();
  const row = {
    id: s.id, title: s.title, grade: s.grade, group: s.group,
    createdAt: s.createdAt, updatedAt: s.updatedAt,
    students: s.students.length, imported: s.students.filter(x => x.result).length,
    questions: s.questions.length, max: totalMax(s)
  };
  const i = idx.sessions.findIndex(x => x.id === s.id);
  if (i >= 0) idx.sessions[i] = row; else idx.sessions.unshift(row);
  if (s.activeForSend) idx.activeId = s.id;
  saveIndex(idx);
  return s;
}

function createSession(opts) {
  const o = opts || {};
  const id = nextId();
  const s = {
    id,
    title: String(o.title || '').trim() || 'امتحان بدون اسم',
    grade: String(o.grade || '').trim(),
    group: String(o.group || '').trim(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sections: [],
    questions: [],
    students: [],
    keyFiles: [],
    activeForSend: false
  };
  fs.mkdirSync(sessionDir(id), { recursive: true });
  saveSession(s);
  return s;
}

function listSessions() {
  const idx = indexDoc();
  return idx.sessions.map(r => Object.assign({}, r, { active: r.id === idx.activeId }));
}

function setActiveForSend(id) {
  const idx = indexDoc();
  const target = getSession(id);
  if (!target) throw new Error('الامتحان مش موجود');
  for (const r of idx.sessions) {
    const s = getSession(r.id);
    if (!s) continue;
    s.activeForSend = (r.id === id);
    if (s.activeForSend) s.updatedAt = Date.now();
    writeJsonAtomic(path.join(sessionDir(r.id), 'session.json'), s);
  }
  idx.activeId = id;
  saveIndex(idx);
  return getSession(id);
}

// إيقاف استخدام أي امتحان متصحح في الإرسال — الشيتات بتتبعت بالنص العادي
function deactivateAll() {
  const idx = indexDoc();
  for (const r of idx.sessions) {
    const s = getSession(r.id);
    if (!s || !s.activeForSend) continue;
    s.activeForSend = false;
    writeJsonAtomic(path.join(sessionDir(r.id), 'session.json'), s);
  }
  idx.activeId = '';
  saveIndex(idx);
}

function deleteSession(id) {
  const idx = indexDoc();
  idx.sessions = idx.sessions.filter(x => x.id !== id);
  if (idx.activeId === id) idx.activeId = '';   // مابننشّطش امتحان تاني لوحدنا
  saveIndex(idx);
  try { fs.rmSync(sessionDir(id), { recursive: true, force: true }); } catch (e) {}
  return true;
}

// ---------- الأسئلة ----------
function totalMax(s) {
  return round2((s.questions || []).reduce((a, q) => a + (Number(q.mark) || 0), 0));
}

// الأقسام: كل نوع وعدد أسئلته ودرجته. بيعيد بناء الجدول ويحافظ على اللي اتعدّل قبل كده.
function setSections(id, sections) {
  const s = getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const old = new Map((s.questions || []).map(q => [q.type + '#' + q.no, q]));
  const list = (sections || []).map(x => {
    const rawCount = String(x && x.count != null ? x.count : '').trim();
    const n = numOf(rawCount);
    // «٥» كانت بترجع NaN والقسم يختفي من غير رسالة — دلوقتي بتتطبّع، والمرفوض بيقول السبب
    if (rawCount && !(n > 0)) throw new Error('عدد أسئلة القسم «' + String((x && x.type) || '') + '» مش رقم صحيح: ' + rawCount);
    const rawMark = String(x && x.mark != null ? x.mark : '').trim();
    const m = numOf(rawMark);
    return {
      type: TYPES[x.type] ? x.type : 'mcq',
      count: Math.max(0, Math.min(500, n || 0)),
      mark: round2(Math.max(0, Math.min(100, m === null ? 0 : m)))
    };
  }).filter(x => x.count > 0);
  const questions = [];
  let no = 0;
  list.forEach((sec, si) => {
    for (let i = 0; i < sec.count; i++) {
      no++;
      const prev = old.get(sec.type + '#' + no);
      questions.push({
        no, type: sec.type, mark: sec.mark, section: si,
        correct: prev ? prev.correct : '',
        label: prev ? prev.label : ''
      });
    }
  });
  s.sections = list;
  s.questions = questions;
  // أي نتيجة قديمة بقت مش متسقة مع الجدول الجديد — بنشيلها ونقول للمستخدم
  let dropped = 0;
  for (const st of s.students) {
    if (st.result) { st.result = null; st.status = st.pages && st.pages.length ? 'pages' : 'empty'; dropped++; }
  }
  s.rebuiltAt = Date.now();
  s.droppedResults = dropped;
  return saveSession(s);
}

function setQuestion(id, no, patch) {
  const s = getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const q = s.questions.find(x => Number(x.no) === Number(no));
  if (!q) throw new Error('السؤال رقم ' + no + ' مش موجود');
  if (patch && patch.mark !== undefined) { const pm = numOf(patch.mark); q.mark = round2(Math.max(0, Math.min(100, pm === null ? 0 : pm))); }
  if (patch && patch.correct !== undefined) q.correct = String(patch.correct || '').trim();
  if (patch && patch.label !== undefined) q.label = String(patch.label || '').trim();
  return saveSession(s);
}

// ---------- ورق الطلبة ----------
// صفحات الطالب هي نفس ملفات مجلد الصور اللي المسح حفظها (code.jpg / code__p2.jpg ...).
function pagesOf(code, index) {
  return imageops.pagesOf(index, code);
}

// بصمة صفحات الطالب — الدرجة مربوطة بيها. لو الورق اتبدل (امتحان جديد بنفس الكود)
// البصمة بتختلف، فالدرجة والصور المصححة القديمة مايتبعتوش مع الورق الجديد.
const hashCache = new Map();
function pageSig(files) {
  return (files || []).map(f => {
    const p = path.join(store.DATA, 'images', f);
    try {
      const st = fs.statSync(p);
      const c = hashCache.get(p);
      if (c && c.m === st.mtimeMs && c.s === st.size) return c.h;
      // الحجم + أول وآخر 64 كيلو: كفاية للتفرقة بين ورقتين، ومابيقراش كل الصور كاملة
      const n = Math.min(65536, st.size), a = Buffer.alloc(n), b = Buffer.alloc(n);
      const fd = fs.openSync(p, 'r');
      try { fs.readSync(fd, a, 0, n, 0); fs.readSync(fd, b, 0, n, st.size - n); } finally { fs.closeSync(fd); }
      const h = crypto.createHash('sha1').update(st.size + ':').update(a).update(b).digest('hex');
      hashCache.set(p, { m: st.mtimeMs, s: st.size, h });
      return h;
    } catch (e) { return ''; }
  });
}

function paperId(sig) { return crypto.createHash('sha1').update((sig || []).join('|')).digest('hex').slice(0, 16); }

// نتيجة الطالب لسه بتاعة الورق الموجود دلوقتي؟
function resultCurrent(stu, index) {
  if (!stu || !stu.result) return false;
  const now = pagesOf(stu.code, index);
  if (!now.length) return false;
  const sig = stu.result.pageSig;
  if (Array.isArray(sig)) return pageSig(now).join('|') === sig.join('|');
  // نتيجة من إصدار قديم من غير بصمة: مقبولة بس لو الصور ماتغيرتش بعد الاستيراد
  return now.length === (stu.pages || []).length && now.every(f => {
    try { return fs.statSync(path.join(store.DATA, 'images', f)).mtimeMs <= Number(stu.result.importedAt || 0); } catch (e) { return false; }
  });
}

function addStudents(id, codes) {
  const s = getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const byCode = new Map(store.students().map(x => [x.code, x]));
  const have = new Set(s.students.map(x => x.code));
  const index = imageops.pageIndex();
  let added = 0, skipped = 0;
  for (const raw of (codes || [])) {
    const code = String(raw || '').trim();
    if (have.has(code)) {
      // الطالب موجود واترفعله ورق: عدد أوراقه لازم يتحدّث، وإلا التصدير بيقول «مفيش أوراق»
      const old = s.students.find(x => x.code === code), now = pagesOf(code, index);
      if (now.length) { old.pages = now; old.pageSig = pageSig(now); if (old.status === 'empty') old.status = 'pages'; }
    }
    if (!code || have.has(code)) { skipped++; continue; }
    const st = byCode.get(code);
    if (!st) { skipped++; continue; }
    const pages = pagesOf(st.code, index);
    s.students.push({
      code: st.code, name: st.name, grade: st.grade || '', group: st.group || '',
      phone: st.phone || '',
      pages, pageSig: pageSig(pages),
      status: 'pages',
      error: '',
      result: null
    });
    have.add(code);
    added++;
  }
  saveSession(s);
  return { added, skipped, students: s.students.length };
}

function refreshPages(id) {
  const s = getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const index = imageops.pageIndex();
  for (const st of s.students) {
    const now = pagesOf(st.code, index);
    if (now.length) { st.pages = now; st.pageSig = pageSig(now); }
    if (!st.pages || !st.pages.length) st.status = st.result ? 'imported' : 'empty';
  }
  saveSession(s);
  return s;
}

function removeStudent(id, code) {
  const s = getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  s.students = s.students.filter(x => x.code !== code);
  return saveSession(s);
}

module.exports = {
  TYPES, TYPE_ORDER, OBJECTIVE, SCHEMA,
  normalize, tfValue, mcqValue, essayVerdict, essayScore, sameAnswer, keyList, round2, fixFileName,
  rootDir, sessionDir, getSession, saveSession, createSession, listSessions, deleteSession,
  setActiveForSend, deactivateAll, pageSig, paperId, resultCurrent, setSections, setQuestion, totalMax, pagesOf, addStudents, refreshPages, removeStudent,
  indexDoc
};

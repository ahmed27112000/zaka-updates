// عمليات ملفات الصور: مطابقة اسم الملف بالكود، نقل صور الطالب لما الكود يتغيّر،
// وأرشفة صوره لما يتحذف. كل حاجة هنا بتتعامل مع أسماء الملفات بس.
//
// بند 2.18.1 (تقرير المعاينة):
//  - تغيير كود الطالب كان بييتّم صوره (الصورة تفضل بالكود القديم والطالب يبقى «ناقص» بصمت)
//  - حذف الطالب كان بيسيب صوره في data/images تتطابقش مع حد
//  - ملف فيه كودين كان بيتأسند لأول كود فاضي (تخمين) وبيتبعت لحد ممكن ميكونش صاحبه
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { safeCode, fileBase, baseNames, isCapped, codeKey } = require('./safename');

const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;

function imagesDir() { return path.join(store.DATA, 'images'); }
function archiveDir() { return path.join(imagesDir(), '_قديم'); }
function preparedDir() { return path.join(store.DATA, 'prepared'); }

function isImageName(f) { return IMAGE_EXT.test(String(f || '')); }
function baseOf(f) { return String(f).replace(/\.[^.]+$/, ''); }
function extOf(f) { const b = baseOf(f); return String(f).slice(b.length); }

// نفس طريقة البرنامج في تقسيم اسم الملف لأجزاء (S0001__p1 → S0001 , p1)
function tokensOf(base) {
  return String(base).split(/[_\-\s.()[\]]+/).filter(Boolean);
}

function listImages() {
  try { return fs.readdirSync(imagesDir()).filter(isImageName); } catch (e) { return []; }
}

// مطابقة اسم ملف بالأكواد المتاحة:
//   exact = الاسم هو الكود بالظبط (أو صفحة code__pN)
//   codes = كل الأكواد اللي ظاهرة في الاسم كأجزاء مستقلة
function matchName(file, codeSet) {
  const base = baseOf(file);
  if (codeSet.has(base)) return { exact: base, codes: [base] };
  const pageMatch = /^(.+)__p\d+$/.exec(base);
  if (pageMatch && codeSet.has(pageMatch[1])) return { exact: pageMatch[1], codes: [pageMatch[1]] };
  // الكود ممكن يكون متخزّن باسمه الآمن (%5FCON) أو باسمه القديم من إصدار قبل 2.20.8 (CON).
  // من 2.20.8 الحفظ والمطابقة بيستخدموا نفس الدالة (safeCode)، فده بيلاقي الحالتين.
  const stem = pageMatch ? pageMatch[1] : base;
  for (const c of codeSet) {
    if (c === stem) continue;
    if (baseNames(c).indexOf(stem) !== -1) return { exact: c, codes: [c] };
  }
  const codes = Array.from(new Set(tokensOf(base).filter(t => codeSet.has(t))));
  return { exact: '', codes: codes };
}

// اسم الصورة المرفوعة بالشكل اللي البرنامج بيفهمه: a1.jpg لطالب كوده A1 بتبقى A1.jpg،
// و1001_2.jpg أو «1001 (2).jpg» بتبقى الصفحة التانية (كانت بتضيع من غير تحذير).
// بترجع clash لو فيه طالبين أكوادهم متشابهة ومانعرفش الصورة لمين.
function canonicalName(name, students) {
  const byKey = new Map();
  for (const s of students) { const k = codeKey(s.code); byKey.set(k, (byKey.get(k) || []).concat(String(s.code))); }
  const base = baseOf(name), ext = extOf(name);
  const page = /^(.+)__p(\d+)$/.exec(base);
  const loose = /^(.+?)[_\-]+(\d{1,2})_*$/.exec(base);
  let hit = byKey.get(codeKey(base)), tail = '';
  if (!hit && page) { hit = byKey.get(codeKey(page[1])); tail = '__p' + Number(page[2]); }
  else if (!hit && loose && Number(loose[2]) > 0 && !byKey.has(codeKey(loose[2]))) { hit = byKey.get(codeKey(loose[1])); tail = '__p' + Number(loose[2]); }
  if (!hit) return { name };
  if (hit.length > 1) return { name, clash: hit };
  // الكود الطويل بيتخزن باسم مختصر — الاسم الطويل كان بيكسر مسار الويندوز ومايتحفظش
  return { name: fileBase(hit[0]) + tail + ext };
}

// الملفات اللي بتخص كود معيّن بشكل قاطع (من غير تخمين).
// ملف فيه أكتر من كود مش بيتحسب لحد — بيتسجل في «غامض» وبيترفض.
function filesOfCode(code, allFiles) {
  const c = String(code || '');
  if (!c) return [];
  const codeSet = new Set(store.students().map(s => String(s.code)));
  const out = [];
  for (const f of (allFiles || listImages())) {
    const m = matchName(f, codeSet);
    if (m.exact === c) { out.push(f); continue; }
    if (m.codes.length === 1 && m.codes[0] === c) out.push(f);
  }
  return out;
}

// صفحات كل كود من أسماء الملفات: Map(كود -> [ملف صفحة 1، صفحة 2 ...]).
// S1.jpg هي صفحة 1. لو معاها S1__p2.jpg (ربط يدوي) الاتنين بيتبعتوا؛ قبل كده
// صفحة 1 كانت بتختفي. لو S1.jpg و S1__p1.jpg موجودين مع بعض، __p1 هي المعتمدة.
// ولو قايمة الصور زي آخر مرة، بيرجع نفس النتيجة من غير ما يحسبها تاني (للقراية بس).
let indexMemo = { files: null, out: null };
function sameList(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
// صفحات كود من الفهرس: بندوّر بالكود، وبالاسم المخزّن (الآمن أو القديم)
function pagesOf(index, code) {
  const map = index || pageIndex();
  const s = String(code == null ? '' : code);
  for (const n of baseNames(s)) { const hit = map.get(n); if (hit) return hit; }
  return [];
}

function pageIndex(filesNow) {
  const files = filesNow || listImages();
  if (sameList(files, indexMemo.files)) return indexMemo.out;
  const base = new Map(), pages = new Map();
  for (const f of files) {
    const b = baseOf(f);
    const m = /^(.+)__p(\d+)$/.exec(b);
    if (!m) { if (!base.has(b)) base.set(b, f); continue; }
    if (!pages.has(m[1])) pages.set(m[1], new Map());
    const p = pages.get(m[1]);
    if (!p.has(Number(m[2]))) p.set(Number(m[2]), f);
  }
  const out = new Map();
  for (const [c, p] of pages) {
    if (!p.has(1) && base.has(c)) p.set(1, base.get(c));
    out.set(c, Array.from(p.keys()).sort((a, b) => a - b).map(n => p.get(n)));
  }
  for (const [c, f] of base) if (!out.has(c)) out.set(c, [f]);
  indexMemo = { files: files.slice(), out };
  return out;
}

// الصور اللي اتبدلت بتتنقل هنا (برّه مجلد الصور، فزر «رجّع القديم» مايرجعهاش
// فوق الامتحان الجديد). بتتمسح لوحدها بعد 30 يوم.
const REPLACED_DAYS = 30;
function replacedRoot() { return path.join(store.DATA, 'replaced'); }
function newReplacedDir() {
  try {
    for (const d of fs.readdirSync(replacedRoot())) {
      const t = Number(d.split('-')[0]);
      if (t && Date.now() - t > REPLACED_DAYS * 86400000) fs.rmSync(path.join(replacedRoot(), d), { recursive: true, force: true });
    }
  } catch (e) { /* مفيش مجلد لسه */ }
  return path.join(replacedRoot(), Date.now() + '-' + Math.random().toString(36).slice(2, 6));
}
function retire(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(path.join(imagesDir(), file), uniquePath(dir, file));
}

// قبل حفظ ملفات جديدة: أي صورة قديمة هتتلخبط معاها بتتنقل.
// - الدفعة فيها صفحة 1 للكود = ورق جديد، فكل صفحات الكود القديمة بتتنقل.
// - الدفعة فيها صفحة تانية بس = بنبدّل الصفحة دي لوحدها.
function retireReplaced(newNames) {
  const slot = (n) => { const b = baseOf(n); const m = /^(.+)__p(\d+)$/.exec(b); return m ? { code: codeKey(m[1]), page: Number(m[2]) } : { code: codeKey(b), page: 1 }; };
  const incoming = new Map();
  for (const n of newNames) { const s = slot(n); if (!incoming.has(s.code)) incoming.set(s.code, new Set()); incoming.get(s.code).add(s.page); }
  const dir = newReplacedDir();
  let moved = 0;
  for (const f of listImages()) {
    const s = slot(f), inc = incoming.get(s.code);
    if (inc && (inc.has(1) || inc.has(s.page))) { retire(f, dir); moved++; }
  }
  return moved;
}

function uniquePath(dir, name) {
  const ext = extOf(name);
  const base = baseOf(name);
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  for (let i = 2; i < 5000; i++) {
    p = path.join(dir, base + '-' + i + ext);
    if (!fs.existsSync(p)) return p;
  }
  return path.join(dir, base + '-' + Date.now() + ext);
}

// بننقل ملف للأسف بمجلد «_قديم» (الأرشيف) — مفيش مسح هنا
function archiveFile(file) {
  fs.mkdirSync(archiveDir(), { recursive: true });
  const dst = uniquePath(archiveDir(), file);
  fs.renameSync(path.join(imagesDir(), file), dst);
  return path.basename(dst);
}

function deleteFile(file) {
  try { fs.unlinkSync(path.join(imagesDir(), file)); return true; } catch (e) { return false; }
}

// نسخ «المجهزة» (data/prepared) بتتبني من الصور، فبتتمسح لما الكود يتغيّر أو الطالب يتحذف
function clearPrepared(code) {
  const names = baseNames(code || '');
  const c = names[0];
  if (!c) return 0;
  let n = 0;
  try {
    for (const f of fs.readdirSync(preparedDir())) {
      const base = baseOf(f);
      if (names.some(nm => base === nm || base.indexOf(nm + '__p') === 0)) {
        try { fs.unlinkSync(path.join(preparedDir(), f)); n++; } catch (e) {}
      }
    }
  } catch (e) { /* مفيش مجلد مجهزات — عادي */ }
  return n;
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// اسم الملف بعد تغيير الكود: S0001.jpg → S0009.jpg ، S0001__p2.jpg → S0009__p2.jpg
// ولو الاسم فيه الكود بين علامات (IMG_S0001_scan.jpg) بنبدّل الكود بس
function renamedFor(file, oldCode, newCode) {
  const base = baseOf(file);
  const ext = extOf(file);
  if (base === oldCode) return newCode + ext;
  if (base.indexOf(oldCode + '__p') === 0) return newCode + base.slice(String(oldCode).length) + ext;
  // حدود الجزء: «_» فاصل في أسماء الملفات، فمش بنعتبره حرف
  const BOUND = 'A-Za-z0-9\\u0600-\\u06FF';
  const re = new RegExp('(^|[^' + BOUND + '])' + escapeRe(oldCode) + '(?=$|[^' + BOUND + '])', 'g');
  return base.replace(re, (m, p1) => p1 + newCode) + ext;
}

// ملفات غامضة (فيها أكتر من كود) فيها الكود القديم — بنغيّر اسمها هي كمان
// عشان تفضل «غامضة» ومتتحسبش لوحدها للكود التاني بعد ما الكود القديم يختفي.
function ambiguousWith(oldCode) {
  const codeSet = new Set(store.students().map(s => String(s.code)));
  const out = [];
  for (const f of listImages()) {
    const m = matchName(f, codeSet);
    if (m.exact) continue;
    if (m.codes.length > 1 && m.codes.indexOf(String(oldCode)) !== -1) out.push(f);
  }
  return out;
}

// خطة تغيير كود: إيه اللي هيتنقل، وإيه اللي هيتعارض مع ملف موجود بالفعل
function planCodeChange(oldCode, newCode) {
  const files = filesOfCode(oldCode);
  const existing = new Set(listImages());
  const moves = [];
  const conflicts = [];
  const addMove = (f, ambiguous) => {
    const to = renamedFor(f, oldCode, newCode);
    if (to === f) return;
    moves.push({ from: f, to: to, ambiguous: !!ambiguous });
    if (existing.has(to) && files.indexOf(to) === -1) conflicts.push(to);
  };
  for (const f of files) addMove(f, false);
  for (const f of ambiguousWith(oldCode)) addMove(f, true);
  return {
    files: files,
    moves: moves,
    ownedMoves: moves.filter(m => !m.ambiguous).length,
    ambiguousMoves: moves.filter(m => m.ambiguous).length,
    conflicts: Array.from(new Set(conflicts))
  };
}

// تنفيذ خطة النقل. لو فيه تعارض: الملف اللي بالكود الجديد بيتنقل للأرشيف الأول
// (مفيش مسح لأي صورة)، وبعدها صور الطالب تاخد مكانه.
function applyPlan(plan, opts) {
  const o = opts || {};
  const p = plan || { moves: [], conflicts: [], files: [] };
  if (p.conflicts.length && !o.force) {
    return { ok: false, conflicts: p.conflicts, moves: p.moves, moved: 0, archived: [], errors: [] };
  }
  const archived = [];
  for (const c of p.conflicts) {
    try { archived.push(archiveFile(c)); } catch (e) { /* ملف مفتوح؟ نكمّل */ }
  }
  let moved = 0;
  const errors = [];
  for (const m of p.moves) {
    try {
      fs.renameSync(path.join(imagesDir(), m.from), path.join(imagesDir(), m.to));
      moved++;
    } catch (e) { errors.push(m.from + ': ' + ((e && e.message) || e)); }
  }
  if (moved && o.oldCode) clearPrepared(o.oldCode);
  return { ok: true, conflicts: p.conflicts, moves: p.moves, moved: moved, archived: archived, errors: errors };
}

function applyCodeChange(oldCode, newCode, opts) {
  const o = opts || {};
  const plan = planCodeChange(oldCode, newCode);
  return applyPlan(plan, { force: o.force, oldCode: oldCode });
}

// حذف طالب: الصور بتتنقل للأرشيف (افتراضي) أو بتتمسح لو المستخدم أكّد.
// بناخد قايمة الملفات من بره لأن ساعتها الطالب يكون اتشال من القايمة.
function applyRemoval(files, code, mode) {
  const out = { archived: 0, deleted: 0, files: files || [], errors: [] };
  for (const f of out.files) {
    try {
      if (mode === 'delete') { if (deleteFile(f)) out.deleted++; }
      else { archiveFile(f); out.archived++; }
    } catch (e) { out.errors.push(f + ': ' + ((e && e.message) || e)); }
  }
  if (out.files.length) clearPrepared(code);
  return out;
}

function removeStudentImages(code, mode) {
  return applyRemoval(filesOfCode(code), code, mode);
}

// ---------- الملفات الغامضة (فيها أكتر من كود) ----------
// الملف الغامض بيتسجل هنا وبيفضل «غامض» لحد ما اسمه يتغيّر، حتى لو واحد من
// الأكواد اختفى بعدين (تغيير كود أو حذف طالب) — عشان مايتحسبش لوحده بالغلط.
function flagFile() { return path.join(store.DATA, 'image-ambiguous.json'); }
let flagCache = null;

function loadFlags() {
  if (flagCache) return flagCache;
  flagCache = {};
  try {
    const j = JSON.parse(fs.readFileSync(flagFile(), 'utf8'));
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      for (const k of Object.keys(j)) {
        const v = j[k];
        if (!v || typeof v !== 'object') continue;
        if (!fs.existsSync(path.join(imagesDir(), k))) continue;  // الملف اتشال خلاص
        flagCache[k] = { codes: Array.isArray(v.codes) ? v.codes.map(String) : [], at: Number(v.at) || 0 };
      }
    }
  } catch (e) { /* مفيش سجل أو مش مقروء — بنبدأ من الأول */ }
  return flagCache;
}

let flagVer = 0;   // بيزيد مع كل تغيير في سجل الملفات الغامضة
function flagsVersion() { return flagVer; }

function saveFlags() {
  flagVer++;
  try {
    const target = flagFile();
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(loadFlags(), null, 1));
    fs.renameSync(tmp, target);
  } catch (e) { /* السجل مش حرج */ }
}

function flagAmbiguous(file, codes) {
  const all = loadFlags();
  const cs = (codes || []).map(String);
  const cur = all[file];
  if (cur && cur.codes.join('|') === cs.join('|')) return;
  all[file] = { codes: cs, at: Date.now() };
  saveFlags();
}

function flagged() { return loadFlags(); }

// بيدوّر على أي ملف فيه أكتر من كود ويسجّله غامض. لازم يتنفّذ قبل أي تغيير في
// قايمة الطلاب (تغيير كود / حذف)، وإلا الملف اللي فيه كودين ممكن يبقى بكود واحد
// بعد التغيير ويتحسب لوحده بالغلط.
function sweepAmbiguous(filesNow) {
  const codeSet = new Set(store.students().map(s => String(s.code)));
  const flaggedNow = loadFlags();
  let added = 0;
  for (const f of (filesNow || listImages())) {
    if (flaggedNow[f]) continue;
    const m = matchName(f, codeSet);
    if (m.exact) continue;
    if (m.codes.length > 1) { flagAmbiguous(f, m.codes); added++; }
  }
  return added;
}

function unflag(file) {
  const all = loadFlags();
  if (all[file]) { delete all[file]; saveFlags(); }
}

module.exports = {
  canonicalName,
  imagesDir, archiveDir, isImageName, baseOf, tokensOf, listImages, matchName,
  flagAmbiguous, flagged, unflag, sweepAmbiguous,
  filesOfCode, planCodeChange, applyPlan, applyCodeChange, applyRemoval,
  sameList, flagsVersion, pageIndex, pagesOf, retireReplaced, newReplacedDir, retire,
  removeStudentImages, archiveFile, clearPrepared, renamedFor, ambiguousWith
};

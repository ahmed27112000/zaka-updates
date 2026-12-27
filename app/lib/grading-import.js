// استيراد نتيجة التصحيح (ملف JSON راجع من Instinct) + حساب الدرجات + تجهيز رسم العلامات.
//
// قواعد الدرجات (قرار أحمد):
//  - الموضوعي (اختيار من متعدد / صح-خطأ / كمّل): صح = الدرجة كاملة، غلط = صفر. مفيش أنصاف.
//  - المقالي: صفر أو نص الدرجة أو الدرجة كاملة. أي كسر تاني (ربع/تمن) مرفوض ويتقال سببه.
// الحساب هنا، مش في الملف الراجع: الملف بيقول اللي مكتوب على الورقة، والبرنامج بيحكم.
const fs = require('fs');
const path = require('path');
const G = require('./grading');
const store = require('./store');
const { safeCode } = require('./safename');
const imageops = require('./imageops');

function parseJson(text, where) {
  try { return JSON.parse(String(text || '').replace(/^\uFEFF/, '')); }
  catch (e) { throw new Error('ملف ' + (where || 'الرجوع') + ' مش JSON سليم — ' + (e.message || e)); }
}

// التحقق من صندوق الرسم: إحداثيات نسبية 0..1 من عرض/طول الصفحة
function checkBox(b) {
  if (!b || typeof b !== 'object') return null;
  const n = (v) => Number(v);
  const x = n(b.x), y = n(b.y), w = n(b.w), h = n(b.h);
  if (![x, y, w, h].every(v => Number.isFinite(v))) return null;
  const clamp = v => Math.max(0, Math.min(1, v));
  const box = { x: clamp(x), y: clamp(y), w: clamp(w), h: clamp(h) };
  if (box.w <= 0 || box.h <= 0) return null;
  return box;
}

const VERDICTS = { correct: 1, wrong: 1, full: 1, half: 1, zero: 1 };

// حساب طالب واحد من إجاباته
function computeStudent(session, stu, payload) {
  const warnings = [];
  const perQ = {};
  let total = 0;
  let max = 0;
  const answers = (payload && payload.answers) || {};
  const essays = (payload && payload.essays) || {};
  const known = new Set(session.questions.map(q => String(q.no)));
  const extra = Object.keys(answers).concat(Object.keys(essays)).filter(k => !known.has(String(k)));
  if (extra.length) warnings.push('إجابات لأسئلة مش في الامتحان: ' + extra.slice(0, 5).join('، '));
  const unsure = Array.isArray(payload && payload.unsure) ? payload.unsure.map(String).filter(k => known.has(k)) : [];
  if (unsure.length) warnings.push('إجابات مش واضحة محتاجة مراجعة: سؤال ' + unsure.join('، '));
  for (const q of session.questions) {
    max = G.round2(max + Number(q.mark || 0));
    const no = String(q.no);
    if (G.OBJECTIVE[q.type]) {
      const given = answers[no] !== undefined ? answers[no] : answers[q.no];
      const has = given !== undefined && String(given).trim() !== '';
      const ok = has ? G.sameAnswer(q, given) : false;
      // الغلط مش مشكلة — دي نتيجة عادية وبتظهر في تفصيل الأسئلة.
      // التحذير بس لما الحساب يبقى مش مبني على حقيقة: إجابة مش مقروءة أو مفيش نموذج إجابة.
      if (!has) warnings.push('سؤال ' + no + ': مفيش إجابة مقروءة');
      else if (ok === null) warnings.push('سؤال ' + no + ': مفيش إجابة صحيحة مسجّلة في نموذج الإجابة');
      const score = ok ? G.round2(q.mark) : 0;
      perQ[no] = { no: q.no, type: q.type, mark: G.round2(q.mark), score, ok: !!ok, answer: has ? String(given).trim() : '', verdict: ok ? 'correct' : 'wrong' };
      total = G.round2(total + score);
    } else {
      const v = essays[no] !== undefined ? essays[no] : essays[q.no];
      const has = v !== undefined && String(v).trim() !== '';
      const got = has ? G.essayScore(q, v) : null;
      if (!has) warnings.push('سؤال ' + no + ' (مقالي): مفيش تقدير — اتحسب صفر');
      else if (!got) warnings.push('سؤال ' + no + ' (مقالي): التقدير «' + String(v).trim() + '» مرفوض — المسموح صفر أو نص أو كامل، اتحسب صفر');
      const score = got ? got.score : 0;
      perQ[no] = { no: q.no, type: q.type, mark: G.round2(q.mark), score, ok: got ? (got.verdict === 'full') : false, verdict: got ? got.verdict : 'zero', answer: '' };
      total = G.round2(total + score);
    }
  }
  return { total, max, perQ, warnings };
}

// العلامات اللي هتترسم على الورقة: مكان كل سؤال + صح/غلط + السبب
function cleanMarks(session, stu, list, warnings, perQ) {
  const out = [];
  const pageCount = (stu.pages || []).length;
  for (const m of (Array.isArray(list) ? list : [])) {
    const qno = Number(m && m.q);
    const q = session.questions.find(x => Number(x.no) === qno);
    if (!q) { warnings.push('علامة على سؤال مش موجود (' + (m && m.q) + ') — اتجاهلت'); continue; }
    const page = Number(m.page) || 1;
    const box = checkBox(m.box);
    if (page < 1 || page > (pageCount || 1)) { warnings.push('علامة سؤال ' + qno + ' على صفحة مش موجودة (' + m.page + ') — مااترسمتش'); continue; }
    if (!box) { warnings.push('علامة سؤال ' + qno + ' من غير مكان على الورقة — مااترسمتش'); continue; }
    const verdict = String((m && m.verdict) || '').trim().toLowerCase();
    // العلامة من غير درجة أو حكم = بناخدهم من نتيجة السؤال المحسوبة، مش صفر
    const res = (perQ && perQ[String(q.no)]) || {};
    const given = m.score !== undefined && m.score !== null && String(m.score).trim() !== '' && Number.isFinite(Number(m.score));
    // العلامة لازم توافق الدرجة المحسوبة؛ لو السؤال عليه أكتر من علامة، كل واحدة ممكن تبقى جزء
    const only = list.filter(x => Number(x && x.q) === qno).length === 1;
    const badScore = given && res.score !== undefined && (Number(m.score) < 0 || Number(m.score) > Number(q.mark) || (only && G.round2(m.score) !== res.score));
    const badVerdict = only && VERDICTS[verdict] && res.verdict && G.round2(res.score) !== (['correct', 'full'].includes(verdict) ? G.round2(q.mark) : verdict === 'half' ? G.round2(q.mark / 2) : 0);
    if (badScore || badVerdict) warnings.push('علامة سؤال ' + qno + ' مش موافقة للدرجة المحسوبة — اترسمت بالمحسوبة، راجعها');
    out.push({
      q: qno,
      page,
      box,
      verdict: VERDICTS[verdict] && !badVerdict ? verdict : VERDICTS[res.verdict] ? res.verdict : (q.type === 'essay' ? 'zero' : 'wrong'),
      score: G.round2(given && !badScore && !badVerdict ? Number(m.score) : (res.score || 0)),
      reason: String((m && m.reason) || '').slice(0, 140)
    });
  }
  return out;
}

function gradeOne(s, stu, raw, old, file) {
  const computed = computeStudent(s, stu, raw);
  const marks = cleanMarks(s, stu, raw.marks, computed.warnings, computed.perQ);
  return {
    total: computed.total, max: computed.max, perQ: computed.perQ,
    warnings: computed.warnings, marks, raw,
    rev: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    importedAt: old ? old.importedAt : Date.now(), file,
    pageSig: old ? old.pageSig : (stu.packageSig || stu.pageSig || G.pageSig(stu.pages))
  };
}
function putResult(id, stu, result) {
  stu.result = result;
  stu.status = result.warnings.length ? 'imported-warn' : 'imported';
  stu.error = result.warnings.slice(0, 3).join(' · ');
  stu.gradedPages = [];
  stu.approved = false;           // نتيجة جديدة = مراجعة جديدة
  dropGraded(id, stu.code);       // الرسم القديم عليه الدرجة القديمة
}

// نموذج الإجابة أو درجة سؤال اتغيّروا: كل الدرجات بتتحسب من جديد من الإجابات المحفوظة
function regrade(id) {
  const s = G.getSession(id);
  if (!s) return 0;
  const n = regradeSession(s);
  if (n) G.saveSession(s);
  return n;
}
function regradeSession(s) {
  let n = 0;
  for (const stu of s.students) {
    const old = stu.result;
    if (!old) continue;
    if (!old.raw) {               // استيراد من إصدار قديم: إجاباته مش محفوظة
      const w = 'نموذج الإجابة اتغيّر بعد التصحيح — استورد ملف الرجوع تاني';
      if (!old.warnings.includes(w)) { old.warnings.unshift(w); stu.error = w; stu.status = 'imported-warn'; stu.approved = false; n++; }
      continue;
    }
    const now = gradeOne(s, stu, old.raw, old, old.file);
    const face = r => JSON.stringify([r.total, r.max, r.perQ, r.marks, r.warnings]);
    if (face(now) !== face(old)) { putResult(s.id, stu, now); n++; }
  }
  return n;
}

// المدرس راجع: اللي عليه تحذير أو من غير نتيجة بيتسمح بإرساله
function approve(id) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  let n = 0;
  for (const stu of s.students) if (!stu.approved && (!stu.result || (stu.result.warnings || []).length)) { stu.approved = true; n++; }
  G.saveSession(s);
  return n;
}

// استيراد ملف رجوع واحد أو أكتر. بيرجع ملخص واضح بالعربي.
function importResults(id, files, opts) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const o = opts || {};
  const problems = [];
  const seen = new Set();
  let applied = 0;
  let unknownCodes = 0;
  let keyApplied = 0;

  for (const f of (files || [])) {
    const doc = parseJson(f.text, f.name || 'الرجوع');
    if (doc.schema && doc.schema !== G.SCHEMA) {
      problems.push((f.name || 'ملف') + ': نوع الملف «' + doc.schema + '» مش بتاع بوسطجي (' + G.SCHEMA + ')');
      continue;
    }
    if (doc.session && String(doc.session) !== String(s.id)) {
      problems.push((f.name || 'ملف') + ': الملف بتاع امتحان تاني (' + doc.session + ') — اترفض');
      continue;
    }
    // نموذج الإجابة (اختياري): لو رجع فيه الإجابات الصحيحة بنستخدمها
    if (doc.key && typeof doc.key === 'object') {
      for (const q of s.questions) {
        const v = doc.key[String(q.no)];
        if (v !== undefined && String(v).trim() !== '') { q.correct = String(v).trim(); keyApplied++; }
      }
    }
    for (const row of (Array.isArray(doc.students) ? doc.students : [])) {
      const code = String((row && row.code) || '').trim();
      const stu = s.students.find(x => x.code === code);
      if (!stu) { unknownCodes++; continue; }
      if (seen.has(code)) { problems.push(code + ': مكرر في الملف — اتاخد أول صف بس، راجعه'); continue; }
      const packed = stu.packageSig || stu.pageSig || G.pageSig(stu.pages);
      if (row.paper && String(row.paper) !== G.paperId(packed)) { problems.push(code + ': الملف اتعمل على ورق قديم — الدرجة اترفضت. صدّر الحزمة تاني'); continue; }
      const raw = { answers: row.answers || {}, essays: row.essays || {}, marks: Array.isArray(row.marks) ? row.marks : [], unsure: row.unsure };
      putResult(id, stu, gradeOne(s, stu, raw, null, f.name || ''));
      if (!G.resultCurrent(stu)) problems.push(code + ': الورق اتغيّر بعد تصدير الحزمة — الدرجة دي مش هتتبعت معاه');
      seen.add(code);
      applied++;
      if (o.shouldStop && o.shouldStop()) break;
    }
  }
  if (keyApplied) regradeSession(s);   // النموذج اتغيّر: اللي اتصحح قبل كده بيتحسب بنفس النموذج
  // أي طالب مالهوش صف في الملف يفضل زي ما هو — بنقول عدده
  const missing = s.students.filter(x => !x.result).length;
  s.importedAt = Date.now();
  s.lastImport = { at: Date.now(), applied, unknownCodes, missing, problems: problems.slice(0, 20) };
  G.saveSession(s);
  // أحدث استيراد هو اللي بيتستخدم في الإرسال، وبيشيل العلم من أي امتحان تاني
  // (سطر الدرجة لازم يبقى من امتحان واحد بس عشان مايتبعتش درجة امتحان تاني)
  try { G.setActiveForSend(s.id); } catch (e) {}
  return {
    ok: true, applied, unknownCodes, missing, keyApplied,
    students: s.students.length,
    imported: s.students.filter(x => x.result).length,
    problems: problems.slice(0, 20),
    warnings: s.students.filter(x => x.result && x.result.warnings.length).length
  };
}

// ---------- رسم العلامات (بيتعمل في الواجهة على canvas) ----------
// البرنامج بيقول للواجهة كل صفحة محتاجة رسم ومكان كل علامة عليها، والواجهة بترسم
// وترفع الصورة النهائية. الرسم في المتصفح عشان العربي يتشكّل صح (نفس فكرة الملصقات).
function overlayTasks(id) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const tasks = [];
  const index = imageops.pageIndex();
  for (const st of s.students) {
    if (!st.result || !G.resultCurrent(st, index)) continue;   // ورقة اتبدلت: العلامات القديمة ماتترسمش عليها
    const byPage = new Map();
    for (const m of (st.result.marks || [])) {
      if (!byPage.has(m.page)) byPage.set(m.page, []);
      byPage.get(m.page).push(m);
    }
    const pages = (st.pages || []).map((file, i) => i + 1);
    for (const p of pages) {
      const marks = byPage.get(p) || [];
      if (!marks.length && p !== 1) continue;    // الصفحة اللي مالهاش علامات مش محتاجة رسم
      tasks.push({
        code: st.code, name: st.name, page: p, file: st.pages[p - 1],
        total: st.result.total, max: st.result.max, rev: st.result.rev || '',
        marks: marks.map(m => ({ q: m.q, box: m.box, verdict: m.verdict, score: m.score, reason: m.reason })),
        // لو مفيش علامات على الصفحة الأولى، بنكتب شريط الدرجة فوقها
        summary: p === 1
      });
    }
  }
  return tasks;
}

function dropGraded(id, code) {
  const dir = path.join(G.sessionDir(id), 'graded');
  let files = [];
  try { files = fs.readdirSync(dir); } catch (e) { return; }
  const pre = safeCode(code) + '__p';
  for (const f of files) if (f.indexOf(pre) === 0) fs.unlinkSync(path.join(dir, f));
}

function gradedPath(id, code, page) {
  const dir = path.join(G.sessionDir(id), 'graded');
  const base = safeCode(code) + '__p' + Number(page || 1);
  for (const ext of ['.jpg', '.jpeg', '.png']) {
    const p = path.join(dir, base + ext);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function saveGraded(id, code, page, buf, mime, rev) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const stu = s.students.find(x => x.code === code);
  if (!stu) throw new Error('الطالب ' + code + ' مش في الامتحان');
  // رسم بدأ قبل ما الدرجة تتغير: مايتحفظش فوق الجديد
  if (rev && stu.result && stu.result.rev && rev !== stu.result.rev) throw new Error('الدرجة اتغيّرت أثناء الرسم — الرسم القديم اتلغى');
  const dir = path.join(G.sessionDir(id), 'graded');
  fs.mkdirSync(dir, { recursive: true });
  const ext = /png/i.test(String(mime || '')) ? '.png' : '.jpg';
  const base = safeCode(code) + '__p' + Number(page || 1);
  // بنشيل أي نسخة قديمة بنفس الصفحة بأي امتداد
  for (const e of ['.jpg', '.jpeg', '.png']) { try { fs.unlinkSync(path.join(dir, base + e)); } catch (e2) {} }
  fs.writeFileSync(path.join(dir, base + ext), buf);
  const n = Number(page) || 1;
  stu.gradedPages = Array.from(new Set((stu.gradedPages || []).concat([n]))).sort((a, b) => a - b);
  G.saveSession(s);
  return { ok: true, graded: stu.gradedPages.length, pages: (stu.pages || []).length };
}

// الأكواد اللي اتصححت على الورق الحالي ولسه رسم العلامات ماخلصش (الصفحة الأولى
// وكل صفحة عليها علامة). دول مايتبعتوش لحد ما الرسم يخلص.
// نسخة للقراية بس من الامتحان الشغال: بتتقري من القرص تاني لما الملف يتغيّر بس
let readMemo = {};
function readOnlySession(id) {
  if (!id) return null;
  let key = '';
  try { const st = fs.statSync(path.join(G.sessionDir(id), 'session.json')); key = id + '|' + st.mtimeMs + '|' + st.size + '|' + st.ino; } catch (e) { return null; }
  if (readMemo.key !== key) readMemo = { key, s: G.getSession(id) };
  return readMemo.s;
}
function undrawnCodes(only) {
  const out = new Set();
  const s = readOnlySession(G.indexDoc().activeId);
  if (!s) return out;
  let drawn = [];
  try { drawn = fs.readdirSync(path.join(G.sessionDir(s.id), 'graded')); } catch (e) {}
  const have = new Set(drawn.map(f => f.toLowerCase()));
  const isDrawn = (code, p) => ['.jpg', '.jpeg', '.png'].some(e => have.has((safeCode(code) + '__p' + p + e).toLowerCase()));
  const index = imageops.pageIndex();
  for (const stu of s.students) {
    if (only && stu.code !== only) continue;
    if (!stu.result) {
      // في الامتحان وعنده ورق ومن غير نتيجة: لو اتبعت دلوقتي درجته مش هتوصل أبدًا
      if (!stu.approved && imageops.pagesOf(index, stu.code).length) out.add(stu.code);
      continue;
    }
    if ((stu.result.warnings || []).length && !stu.approved && G.resultCurrent(stu, index)) { out.add(stu.code); continue; }
    const need = new Set([1].concat((stu.result.marks || []).map(m => Number(m.page) || 1)));
    if (Array.from(need).every(p => isDrawn(stu.code, p))) continue;
    if (G.resultCurrent(stu, index)) out.add(stu.code);
  }
  return out;
}

// كل الصور المصححة لطالب — بترتيب الصفحات (بتستخدم في العرض والإرسال)
function gradedFiles(code) {
  const idx = G.indexDoc();
  const id = idx.activeId;
  if (!id) return [];
  const s = G.getSession(id);
  if (!s) return [];
  const stu = s.students.find(x => x.code === code);
  if (!G.resultCurrent(stu)) return [];
  // مصفوفة بنفس ترتيب الصفحات (null لو الصفحة لسه ماترسمتش) — عشان الترقيم مايتزحلقش
  const out = [];
  for (let p = 1; p <= (stu.pages || []).length; p++) {
    out.push(gradedPath(id, code, p) || null);
  }
  return out;
}

// سطر الإرسال المتفق عليه: «شيت … — امتحان … — الدرجة: ١٥ من ٢٠»
function arDigits(n) {
  const s = String(G.round2(n)).replace(/\.0+$/, '');
  return s.replace(/[0-9]/g, d => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
}

function captionFor(code) {
  const idx = G.indexDoc();
  const id = idx.activeId;
  if (!id) return null;
  const s = G.getSession(id);
  if (!s) return null;
  const stu = s.students.find(x => x.code === code);
  if (!G.resultCurrent(stu)) return null;
  const name = stu.name || code;
  return 'شيت ' + name + ' — امتحان ' + (s.title || '') + ' — الدرجة: ' + arDigits(stu.result.total) + ' من ' + arDigits(stu.result.max);
}

module.exports = { undrawnCodes, regrade, approve, importResults, computeStudent, overlayTasks, gradedPath, gradedFiles, saveGraded, captionFor, arDigits, checkBox };

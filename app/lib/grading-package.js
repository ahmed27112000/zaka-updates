// تجهيز حزمة التصحيح اللي بتتبعت لـInstinct: صور الأوراق + بيان الطلبة والأسئلة
// ودرجاتها + مكان رسم العلامات + نموذج ملف الرجوع.
//
// الحزمة بتتقسم أجزاء (part) كل جزء أقل من 18 ميجا، عشان تتبعت في الشات عادي.
// كل جزء فيه manifest.json خاص بيه + نفس نموذج الرجوع للطلبة اللي فيه بس.
const fs = require('fs');
const path = require('path');
const yazl = require('yazl');
const Jimp = require('jimp');
const G = require('./grading');

const PART_TARGET = 18 * 1024 * 1024;   // حجم الجزء المستهدف (تحت حد الشات)
const MAX_SIDE = 1700;                  // أطول ضلع في الصورة بعد الضغط (كافي لقراءة الإجابة)
const JPEG_QUALITY = 82;

// ---------- حالة الشغل (شريط الحالة في الواجهة) ----------
// مفتاحها رقم الامتحان — امتحان واحد بيشتغل في المرة، والحالة بتفضل بعد ما تخلص.
const jobs = new Map();

function jobStart(id, kind, total, message) {
  const j = { id, kind, total: total || 0, done: 0, message: message || '', phase: 'work', error: '', startedAt: Date.now(), finishedAt: 0 };
  jobs.set(String(id), j);
  return j;
}
function jobStep(id, done, message) {
  const j = jobs.get(String(id));
  if (!j) return null;
  j.done = Math.max(0, Math.min(j.total, done));
  if (message) j.message = message;
  return j;
}
function jobEnd(id, error, message) {
  const j = jobs.get(String(id));
  if (!j) return null;
  j.phase = error ? 'error' : 'done';
  j.error = error ? String(error) : '';
  if (message) j.message = message;
  j.done = error ? j.done : j.total;
  j.finishedAt = Date.now();
  return j;
}
function jobState(id) {
  return jobs.get(String(id)) || null;
}

// ---------- ملفات نموذج الإجابة ----------
function keyDir(id) { return path.join(G.sessionDir(id), 'key'); }

// اسم الملف اللي جاي من المتصفح/الرفع ممكن يوصل UTF-8 متقري كـlatin1 فيطلع رموز.
// الإصلاح نفسه في grading.js عشان يتطبق على الأسماء المحفوظة زمان كمان.
function fixName(name) {
  return G.fixFileName(name);
}

function saveKeyFile(id, originalName, buf) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  fs.mkdirSync(keyDir(id), { recursive: true });
  const safe = fixName(originalName || 'answer-key').replace(/[\\/:*?"<>|]/g, '_').slice(0, 90);
  const stamp = Date.now().toString(36);
  const name = stamp + '-' + safe;
  fs.writeFileSync(path.join(keyDir(id), name), buf);
  s.keyFiles.push({ name, original: safe, size: buf.length, at: Date.now() });
  G.saveSession(s);
  return s.keyFiles;
}

function keyFilePath(id, name) {
  const s = G.getSession(id);
  if (!s) return null;
  const f = s.keyFiles.find(x => x.name === name);
  if (!f) return null;
  const p = path.join(keyDir(id), f.name);
  return fs.existsSync(p) ? p : null;
}

function removeKeyFile(id, name) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const f = s.keyFiles.find(x => x.name === name);
  if (!f) return s.keyFiles;
  try { fs.unlinkSync(path.join(keyDir(id), f.name)); } catch (e) {}
  s.keyFiles = s.keyFiles.filter(x => x.name !== name);
  return G.saveSession(s).keyFiles;
}

// ---------- نصوص الحزمة ----------
function readmeText(s, part, of) {
  const q = s.questions.map(x => '  ' + x.no + ') ' + (G.TYPES[x.type] || x.type) + ' — الدرجة ' + x.mark + (x.correct ? ' — الإجابة الصحيحة: ' + x.correct : '')).join('\n');
  return '\uFEFF' + [
    'حزمة تصحيح — بوسطجي',
    '====================',
    '',
    'الامتحان: ' + s.title,
    (s.grade ? 'الصف: ' + s.grade : ''),
    (s.group ? 'المجموعة: ' + s.group : ''),
    'رقم الامتحان في البرنامج: ' + s.id,
    'الجزء: ' + part + ' من ' + of,
    '',
    'اللي جوه الحزمة:',
    '  manifest.json              بيان الطلبة وصفحاتهم والأسئلة ودرجاتها.',
    '  grades-return-template.json  ملف الرجوع فاضي جاهز للتعبئة (نفس شكل المطلوب).',
    '  students/<الكود>/p1.jpg …  صور أوراق الطلبة، صفحة ورا صفحة.',
    '  key/…                       نموذج الإجابة اللي اترفع في البرنامج (لو موجود).',
    '',
    'الأسئلة ودرجاتها:',
    q || '  (لسه مفيش أسئلة متسجلة)',
    '',
    'المطلوب في ملف الرجوع (JSON):',
    '  لكل طالب: answers (إجابات الأسئلة الموضوعية) وessays (تقدير المقالي)',
    '  وmarks (مكان كل علامة على الصفحة + صح/غلط + سبب الغلط).',
    '  paper بصمة الورقة: سيبها زي ما هي. لو الورق اتبدل بعد التصدير، الدرجة القديمة بتترفض.',
    '  إجابة مش واضحة؟ سيبها فاضية أو اكتب الطالب في unsure: ["3", "5"] (أرقام الأسئلة)، فالمدرس يراجعها قبل الإرسال.',
    '  score في كل علامة اختياري: لو مش موجود، البرنامج بيكتب درجة السؤال المحسوبة.',
    '',
    'قواعد الدرجات:',
    '  - الموضوعي: صح = الدرجة كاملة، غلط = صفر.',
    '  - المقالي: صفر أو نص الدرجة أو الدرجة كاملة. ممنوع أي كسر تاني.',
    '',
    'مكان الـQR على الورقة: مربع 2.6×2.6 سم، حرفه الأيمن 1.8 سم من حد الورقة،',
    'وحرفه العلوي 3.5 سم من أعلى الورقة (في الركن الأيمن العلوي).',
    '',
    'ملاحظة: ملف الرجوع بيتقري بالكود (code) مش بالاسم — متغيّرش الأكواد.'
  ].filter(x => x !== '').join('\n');
}

function manifestFor(s, part, of, students) {
  return {
    schema: G.SCHEMA,
    session: s.id,
    title: s.title,
    grade: s.grade,
    group: s.group,
    part: { no: part, of },
    generatedAt: new Date().toISOString(),
    totalMark: G.totalMax(s),
    questions: s.questions.map(x => ({
      no: x.no, type: x.type, typeLabel: G.TYPES[x.type] || x.type, mark: x.mark,
      objective: !!G.OBJECTIVE[x.type], correct: x.correct || ''
    })),
    qrBox: { x: 0.790, y: 0.118, w: 0.124, h: 0.088, cm: '2.6×2.6', fromRightCm: 1.8, fromTopCm: 3.5 },
    students: students.map(st => ({
      code: st.code, name: st.name, grade: st.grade, group: st.group, paper: st.paper,
      pages: (st.pages || []).map((f, i) => ({ page: i + 1, file: 'students/' + st.code + '/p' + (i + 1) + '.jpg' }))
    })),
    returnFormat: {
      schema: G.SCHEMA,
      session: s.id,
      key: { '1': 'الإجابة الصحيحة (اختياري)' },
      students: [{
        code: 'كود الطالب',
        answers: { '1': 'إجابة الموضوعي كما كتبها الطالب' },
        essays: { '12': 'zero | half | full' },
        marks: [{ q: 1, page: 1, box: { x: 0.12, y: 0.34, w: 0.05, h: 0.025 }, verdict: 'correct | wrong | full | half | zero', score: 1, reason: 'سبب قصير بالعربي' }]
      }]
    }
  };
}

function returnTemplate(s, students) {
  return {
    schema: G.SCHEMA,
    session: s.id,
    title: s.title,
    note: 'الإجابات الموضوعية في answers، تقدير المقالي في essays (zero/half/full)، وmarks فيها مكان كل علامة على الصفحة.',
    key: {},
    students: students.map(st => {
      const answers = {}, essays = {};
      for (const q of s.questions) {
        if (G.OBJECTIVE[q.type]) answers[String(q.no)] = '';
        else essays[String(q.no)] = '';
      }
      return { code: st.code, name: st.name, paper: st.paper, answers, essays, marks: [] };
    })
  };
}

// ---------- ضغط صفحة ----------
// الصورة اللي أصلاً JPEG ومش ضخمة بتتنقل زي ما هي: إعادة ضغطها بتاخد وقت كبير
// (200 ورقة كانت بتاخد دقيقتين ونص) ومابتدّيش جودة تستاهل. اللي محتاج تصغير بيتصغّر.
const COPY_MAX_BYTES = 420 * 1024;
const COPY_MAX_SIDE = 2000;

async function compressPage(srcPath, destPath) {
  try {
    const st = fs.statSync(srcPath);
    if (/\.jpe?g$/i.test(srcPath) && st.size <= COPY_MAX_BYTES) {
      // المقاس من هيدر الصورة من غير فك (فك كل صفحة كان هو الوقت كله)
      const dim = require('./scanner').imageDims(fs.readFileSync(srcPath));
      if (dim && Math.max(dim.w, dim.h) <= COPY_MAX_SIDE) {
        fs.copyFileSync(srcPath, destPath);
        return { w: dim.w, h: dim.h, bytes: st.size, copied: true };
      }
    }
  } catch (e) { /* نكمل بالضغط العادي */ }
  const img = await Jimp.read(srcPath);
  const w = img.bitmap.width, h = img.bitmap.height;
  const long = Math.max(w, h);
  if (long > MAX_SIDE) {
    const f = MAX_SIDE / long;
    img.scale(f);
  }
  img.quality(JPEG_QUALITY);
  const buf = await img.getBufferAsync(Jimp.MIME_JPEG);
  fs.writeFileSync(destPath, buf);
  return { w: img.bitmap.width, h: img.bitmap.height, bytes: buf.length };
}

function zipPart(outPath, entries) {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const e of entries) {
      if (e.buf) zip.addBuffer(e.buf, e.name, { mtime: new Date() });
      else zip.addFile(e.path, e.name, { mtime: new Date() });
    }
    zip.end();
    const ws = fs.createWriteStream(outPath);
    zip.outputStream.pipe(ws);
    ws.on('close', () => resolve(outPath));
    ws.on('error', reject);
    zip.outputStream.on('error', reject);
  });
}

// ---------- بناء الحزمة ----------
async function buildPackage(id, opts) {
  const o = opts || {};
  // حدّث أوراق الطلبة من مجلد الصور قبل أي فحص — الورق ممكن يكون لسه مرفوع
  // والجلسة المحفوظة لسه مش شايفاه، فالتصدير مايقولش «مفيش أوراق» بالغلط
  const s = G.refreshPages(id);
  if (!s) throw new Error('الامتحان مش موجود');
  if (!s.questions.length) throw new Error('لسه مفيش أسئلة — حدّد عدد الأسئلة ودرجاتها الأول');
  const targets = s.students.filter(st => (st.pages || []).length);
  if (!targets.length) throw new Error('لسه مفيش أوراق طلبة — ارفع ورق الطلبة الأول');

  const outDir = path.join(G.sessionDir(id), 'packages');
  fs.mkdirSync(outDir, { recursive: true });
  // بنمسح الحزم القديمة عشان مايتكدسش ملفات كبيرة في مجلد البيانات
  for (const f of fs.readdirSync(outDir)) {
    if (/\.zip$/i.test(f)) { try { fs.unlinkSync(path.join(outDir, f)); } catch (e) {} }
  }
  const tmp = fs.mkdtempSync(path.join(outDir, '_tmp-'));
  const job = jobStart(id, 'package', targets.length, 'بجهّز صور الأوراق');
  const problems = [];

  try {
    // 1) تجهيز صفحات كل طالب في مجلد مؤقت + قياس الأحجام
    const prepared = [];
    let n = 0;
    for (const st of targets) {
      if (o.shouldStop && o.shouldStop()) throw new Error('اتلغى');
      const dir = path.join(tmp, st.code);
      fs.mkdirSync(dir, { recursive: true });
      const pages = [];
      const sig = G.pageSig(st.pages);
      for (let i = 0; i < st.pages.length; i++) {
        const src = path.join(storeImages(), st.pages[i]);
        const dest = path.join(dir, 'p' + (i + 1) + '.jpg');
        try {
          const meta = await compressPage(src, dest);
          pages.push({ page: i + 1, path: dest, bytes: meta.bytes, w: meta.w, h: meta.h });
        } catch (e) {
          problems.push(st.code + ': صفحة ' + (i + 1) + ' مش مقروءة — ' + (e.message || e));
        }
      }
      if (!pages.length) { problems.push(st.code + ': مفيش صفحات مقروءة'); }
      else prepared.push({ stu: st, pages, sig });
      n++;
      jobStep(id, n, 'بجهّز صور الأوراق (' + n + ' من ' + targets.length + ')');
      await new Promise(r => setImmediate(r));
    }

    // 2) تقسيم الأجزاء بالحجم
    const parts = [];
    let cur = [], curBytes = 0;
    for (const p of prepared) {
      const size = p.pages.reduce((a, x) => a + x.bytes, 0) + 220 * 1024;   // هامش للبيان والنموذج
      if (cur.length && curBytes + size > PART_TARGET) { parts.push(cur); cur = []; curBytes = 0; }
      cur.push(p); curBytes += size;
    }
    if (cur.length) parts.push(cur);

    // 3) كتابة الأجزاء
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const list = parts[i];
      const students = list.map(x => Object.assign({}, x.stu, { paper: G.paperId(x.sig) }));
      const entries = [];
      entries.push({ name: 'manifest.json', buf: Buffer.from(JSON.stringify(manifestFor(s, i + 1, parts.length, students), null, 1), 'utf8') });
      entries.push({ name: 'README.txt', buf: Buffer.from(readmeText(s, i + 1, parts.length), 'utf8') });
      entries.push({ name: 'grades-return-template.json', buf: Buffer.from(JSON.stringify(returnTemplate(s, students), null, 1), 'utf8') });
      // أسماء ملفات النموذج جوه الحزمة لاتينية: ويندوز وبرامج فك الضغط بتلخبط العربي
      s.keyFiles.forEach((st, ki) => {
        const p = path.join(keyDir(id), st.name);
        const ext = path.extname(st.original || st.name) || '';
        if (fs.existsSync(p)) entries.push({ name: 'key/answer-key-' + (ki + 1) + ext, path: p });
      });
      for (const x of list) {
        for (const pg of x.pages) entries.push({ name: 'students/' + x.stu.code + '/p' + pg.page + '.jpg', path: pg.path });
      }
      const name = s.id + '-part-' + (i + 1) + '-of-' + parts.length + '.zip';
      const full = path.join(outDir, name);
      await zipPart(full, entries);
      out.push({ name, path: full, size: fs.statSync(full).size, students: students.length, pages: list.reduce((a, x) => a + x.pages.length, 0) });
      jobStep(id, targets.length, 'بكتب الجزء ' + (i + 1) + ' من ' + parts.length);
    }

    // التجهيز بياخد وقت، والمستخدم ممكن يكون عدّل الامتحان — بنقرا النسخة الحالية
    // قبل الحفظ عشان مانكتبش فوق تعديله.
    const now = G.getSession(id);
    if (!now) throw new Error('الامتحان اتمسح أثناء تجهيز الحزمة');
    const packed = new Map(prepared.map(p => [p.stu.code, p]));
    now.package = { at: Date.now(), parts: out.map(x => ({ name: x.name, size: x.size, students: x.students, pages: x.pages })), students: prepared.length };
    // الطلبة اللي اتصدّرلهم حزمة ولسه مالهمش نتيجة
    for (const st of now.students) {
      const pk = packed.get(st.code);
      if (pk && pk.sig) st.packageSig = st.pageSig = pk.sig;   // الدرجة هترجع على الورق اللي اتصدّر
      if (st.result) continue;
      st.status = (st.pages || []).length ? 'package' : 'empty';
    }
    G.saveSession(now);
    jobEnd(id, '', 'الحزمة جاهزة (' + out.length + ' ملف)');
    return { ok: true, parts: out.map(x => ({ name: x.name, size: x.size, students: x.students, pages: x.pages })), problems: problems.slice(0, 20), skipped: s.students.length - prepared.length };
  } catch (e) {
    jobEnd(id, (e && e.message) || String(e));
    throw e;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
}

function storeImages() {
  return path.join(require('./store').DATA, 'images');
}

function packagePath(id, name) {
  const p = path.join(G.sessionDir(id), 'packages', path.basename(String(name || '')));
  return fs.existsSync(p) ? p : null;
}

module.exports = {
  fixName, buildPackage, jobStart, jobStep, jobEnd, jobState,
  saveKeyFile, keyFilePath, removeKeyFile, packagePath,
  returnTemplate, manifestFor, readmeText, PART_TARGET
};

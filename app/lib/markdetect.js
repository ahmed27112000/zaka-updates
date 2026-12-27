// كشف علامات ورقة الامتحان + هوية الطالب (إضافة اختيارية 2.20.13)
// البرنامج هو اللي بيولّد الورقة فعارف إحداثيات كل اختيار: بيحاذي السكان
// بعلامات الأركان، يطرح القالب الفاضي، والحبر الباقي هو علامات الطالب.
// الاختياري والصح/غلط يتصححوا محليًا، والأكمل والمقالي يتقصّوا للطابور.
// كل ورقة مربوطة بـ QR (امتحان|طالب|صفحة|checksum) وأي ورقة غلط بتترفض
// ومبتدخلش في طالب تاني أبدًا.
const fs = require('fs');
const path = require('path');
const Jimp = require('jimp');
const QRCode = require('qrcode');
const jsQR = require('jsqr');

const W = 1240, H = 1754;
const FIDUCIALS = [[62, 62], [W - 62, 62], [62, H - 62], [W - 62, H - 62]];
const QR_BOX = [92, 84, 212, 204];
const ASSETS = path.join(__dirname, '..', 'assets');
const MAP = JSON.parse(fs.readFileSync(path.join(ASSETS, 'exam-map.json'), 'utf8'));

// ---------- CRC32 (نفس zlib.crc32 في النموذج) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(str) {
  const buf = Buffer.from(str, 'utf8');
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return ((c ^ 0xFFFFFFFF) >>> 0).toString(16).padStart(8, '0');
}
function payload(examId, studentId, pageNo) {
  const core = `BOSTAGY1|${examId}|${studentId}|${pageNo}`;
  return core + '|' + crc32(core);
}
function parsePayload(text) {
  try {
    const [tag, exam, student, page, crc] = String(text || '').trim().split('|');
    if (tag !== 'BOSTAGY1') return null;
    if (crc32(`${tag}|${exam}|${student}|${page}`) !== crc) return null;
    return { exam_id: exam, student_id: student, page: parseInt(page, 10) };
  } catch (e) { return null; }
}

// ---------- صورة رمادية + محاذاة ----------
function grayOf(img) {
  const { data, width, height } = img.bitmap;
  const a = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    a[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) | 0;
  }
  return { a, w: width, h: height };
}

function findFiducials(g) {
  const { a, w, h } = g;
  const quads = [[0, 0, w >> 1, h >> 2], [w >> 1, 0, w, h >> 2],
                 [0, (3 * h) >> 2, w >> 1, h], [w >> 1, (3 * h) >> 2, w, h]];
  // ملحوظة: النموذج كان بيدوّر في تلت العرض؛ هنا النص عشان سكان مقصوص
  const win = 30, centers = [];
  for (const [x0, y0, x1, y1] of quads) {
    const qw = x1 - x0, qh = y1 - y0;
    const ii = new Int32Array((qw + 1) * (qh + 1));
    for (let y = 0; y < qh; y++) {
      let row = 0;
      for (let x = 0; x < qw; x++) {
        if (a[(y0 + y) * w + x0 + x] < 90) row++;
        ii[(y + 1) * (qw + 1) + x + 1] = ii[y * (qw + 1) + x + 1] + row;
      }
    }
    let best = -1, bx = 0, by = 0;
    for (let y = 0; y + win <= qh; y++) for (let x = 0; x + win <= qw; x++) {
      const d = ii[(y + win) * (qw + 1) + x + win] - ii[y * (qw + 1) + x + win] -
                ii[(y + win) * (qw + 1) + x] + ii[y * (qw + 1) + x];
      if (d > best) { best = d; bx = x; by = y; }
    }
    if (best < 0.55 * win * win) return null;
    const cx = bx + win / 2, cy = by + win / 2;
    let sx = 0, sy = 0, n = 0;
    for (let y = Math.max(0, cy - 34 | 0); y < Math.min(qh, cy + 34); y++)
      for (let x = Math.max(0, cx - 34 | 0); x < Math.min(qw, cx + 34); x++)
        if (a[(y0 + y) * w + x0 + x] < 90) { sx += x; sy += y; n++; }
    if (!n) return null;
    centers.push([x0 + sx / n, y0 + sy / n]);
  }
  return centers;
}

function solveLinear(A, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

function affine(src, dst) {
  // least squares 6-param: u = a x + b y + c ; v = d x + e y + f
  const rows = [], rhs = [];
  src.forEach(([x, y], i) => {
    rows.push([x, y, 1, 0, 0, 0]); rhs.push(dst[i][0]);
    rows.push([0, 0, 0, x, y, 1]); rhs.push(dst[i][1]);
  });
  const AtA = Array.from({ length: 6 }, () => new Array(6).fill(0));
  const Atb = new Array(6).fill(0);
  rows.forEach((r, i) => {
    for (let j = 0; j < 6; j++) {
      Atb[j] += r[j] * rhs[i];
      for (let k = 0; k < 6; k++) AtA[j][k] += r[j] * r[k];
    }
  });
  const s = solveLinear(AtA, Atb);
  return [[s[0], s[1], s[2]], [s[3], s[4], s[5]]];
}

function align(g) {
  const found = findFiducials(g);
  if (!found) return null;
  const M = affine(found, FIDUCIALS); // solved -> template
  const det = M[0][0] * M[1][1] - M[0][1] * M[1][0];
  if (!det) return null;
  // inverse (template -> solved) for resampling
  const ia = M[1][1] / det, ib = -M[0][1] / det;
  const ic = (M[0][1] * M[1][2] - M[1][1] * M[0][2]) / det;
  const id = -M[1][0] / det, ie = M[0][0] / det;
  const iff = (M[1][0] * M[0][2] - M[0][0] * M[1][2]) / det;
  const out = new Uint8Array(W * H).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = ia * x + ib * y + ic, sy = id * x + ie * y + iff;
    if (sx < 0 || sy < 0 || sx >= g.w - 1 || sy >= g.h - 1) continue;
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
    const i = y0 * g.w + x0;
    out[y * W + x] = g.a[i] * (1 - fx) * (1 - fy) + g.a[i + 1] * fx * (1 - fy) +
                     g.a[i + g.w] * (1 - fx) * fy + g.a[i + g.w + 1] * fx * fy;
  }
  return out;
}

// ---------- كشف العلامات ----------
const blankCache = {};
async function blankGray(pageNo) {
  if (!blankCache[pageNo]) {
    const img = await Jimp.read(path.join(ASSETS, `exam-blank-page${pageNo}.png`));
    blankCache[pageNo] = grayOf(img).a;
  }
  return blankCache[pageNo];
}

async function detect(aligned, page) {
  const t0 = Date.now();
  const blank = await blankGray(page.page);
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = blank[i] - aligned[i] > 55 ? 1 : 0;
  // شيل هالة 2px حوالين المطبوع (بقايا المحاذاة)
  const halo = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (blank[y * W + x] >= 160) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < H && xx >= 0 && xx < W) halo[yy * W + xx] = 1;
    }
  }
  for (let i = 0; i < W * H; i++) if (halo[i]) ink[i] = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (y < 100 || y >= H - 84 || x < 40 || x >= W - 40) ink[y * W + x] = 0;
  }
  const results = [];
  for (const q of page.questions) {
    const scores = q.choices.map(ch => {
      const [bx0, by0, bx1, by1] = ch.box;
      const x0 = Math.max(0, bx0 - 10), x1 = Math.min(W, bx1 + 10);
      const y0 = Math.max(0, by0 - 16), y1 = Math.min(H, by1 + 16);
      let s = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s += ink[y * W + x];
      return s;
    });
    const order = scores.map((s, i) => i).sort((a, b) => scores[b] - scores[a]);
    const top = scores[order[0]], second = scores[order[1]] || 0;
    let status, chosen;
    if (top < 90) { status = 'blank'; chosen = null; }
    else if (second > 0.55 * top && second > 140) { status = 'double'; chosen = null; }
    else if (top < 220 && second > 0.35 * top) { status = 'faint-unsure'; chosen = order[0]; }
    else { status = 'marked'; chosen = order[0]; }
    results.push({
      id: q.id, type: q.type, number: q.number, scores, chosen, status,
      correct: q.correct,
      is_correct: chosen === null ? null : chosen === q.correct,
      letter: chosen === null ? null : q.choices[chosen].letter
    });
  }
  return {
    ok: true, results,
    score: results.filter(r => r.is_correct).length,
    objective_total: results.length,
    unsure: results.filter(r => r.status !== 'marked').map(r => r.id),
    seconds: +((Date.now() - t0) / 1000).toFixed(3)
  };
}

async function cropRegions(aligned, page, outDir, prefix) {
  if (!page.crops.length) return [];
  fs.mkdirSync(outDir, { recursive: true });
  const paths = [];
  for (const c of page.crops) {
    const [x0, y0, x1, y1] = c.box;
    const cw = x1 - x0, ch = y1 - y0;
    const crop = new Jimp(cw, ch, 0xffffffff);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const v = aligned[(y0 + y) * W + x0 + x];
      const i = (y * cw + x) * 4;
      crop.bitmap.data[i] = crop.bitmap.data[i + 1] = crop.bitmap.data[i + 2] = v;
      crop.bitmap.data[i + 3] = 255;
    }
    const p = path.join(outDir, `${prefix || ''}${c.id}.png`);
    await crop.writeAsync(p);
    paths.push({ id: c.id, kind: c.kind, number: c.number, file: p });
  }
  return paths;
}

// ---------- توليد ورقة طالب + قراءة الهوية ----------
async function stampSheet(examId, studentId, pageNo) {
  const img = await Jimp.read(path.join(ASSETS, `exam-blank-page${pageNo}.png`));
  // امسح منطقة الـ QR والاسم المطبوعين في القالب
  const white = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.setPixelColor(0xffffffff, x, y);
  };
  white(84, 78, 224, 224);
  white(W - 640, 124, W - 84, 172);
  const qrBuf = await QRCode.toBuffer(payload(examId, studentId, pageNo),
    { width: 360, margin: 1, errorCorrectionLevel: 'M' });
  const qr = await Jimp.read(qrBuf);
  qr.resize(QR_BOX[2] - QR_BOX[0], QR_BOX[3] - QR_BOX[1], Jimp.RESIZE_NEAREST_NEIGHBOR);
  img.composite(qr, QR_BOX[0], QR_BOX[1]);
  const font = await Jimp.loadFont(Jimp.FONT_SANS_16_BLACK);
  img.print(font, 92, 206, `${studentId} p${pageNo}`);
  img.print(font, W - 320, 132, `CODE: ${studentId}`);
  return img.getBufferAsync(Jimp.MIME_PNG);
}

function readIdentity(aligned) {
  const [x0, y0, x1, y1] = QR_BOX;
  const cx0 = x0 - 14, cy0 = y0 - 14, cw = x1 - x0 + 28, ch = y1 - y0 + 28;
  const scale = 480 / cw, size = 480;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const v = aligned[(cy0 + Math.min(ch - 1, (y / scale) | 0)) * W +
                      cx0 + Math.min(cw - 1, (x / scale) | 0)];
    const i = (y * size + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  const r = jsQR(data, size, size, { inversionAttempts: 'attemptBoth' });
  return r && r.data ? parsePayload(r.data) : null;
}

// ---------- جلسة تصحيح دفعة (الهوية أولًا، الرفض قبل التصحيح) ----------
class MarkSession {
  constructor(examId, registry) {
    this.examId = examId;
    this.registry = registry || {}; // student_id -> name
    this.seen = new Set();
    this.accepted = [];
  }

  async submit(filePath, opts = {}) {
    const img = await Jimp.read(filePath);
    const aligned = align(grayOf(img));
    if (!aligned) return { accepted: false, reason: 'fiducials-not-found' };
    const ident = readIdentity(aligned);
    if (!ident) return { accepted: false, reason: 'code-unreadable', action: 'flag-for-teacher, do not grade' };
    if (ident.exam_id !== this.examId) return { accepted: false, reason: 'wrong-exam', identity: ident };
    if (!(ident.student_id in this.registry)) return { accepted: false, reason: 'unknown-student', identity: ident };
    if (opts.expectedStudent && ident.student_id !== opts.expectedStudent) {
      return { accepted: false, reason: 'student-mismatch', expected: opts.expectedStudent,
               identity: ident, action: 'sheet belongs to another student; not graded into this slot' };
    }
    if (opts.expectedPage && ident.page !== opts.expectedPage) {
      return { accepted: false, reason: 'page-mismatch', expected: opts.expectedPage, identity: ident };
    }
    const key = ident.student_id + '|' + ident.page;
    if (this.seen.has(key)) {
      return { accepted: false, reason: 'duplicate-page', identity: ident,
               action: 'already graded; second copy flagged, first result kept' };
    }
    const page = MAP.pages[ident.page - 1];
    if (!page) return { accepted: false, reason: 'page-mismatch', identity: ident };
    const result = await detect(aligned, page);
    const crops = opts.cropDir
      ? await cropRegions(aligned, page, opts.cropDir, `${ident.student_id}-p${ident.page}-`)
      : [];
    this.seen.add(key);
    const answers = {}, marks = [];
    for (const r of result.results) {
      if (r.letter) answers[r.id] = r.letter;
      const q = page.questions.find(x => x.id === r.id);
      marks.push({ q: r.id, page: ident.page,
        box: { x: +(q.box[0] / W).toFixed(3), y: +(q.box[1] / H).toFixed(3),
               w: +((q.box[2] - q.box[0]) / W).toFixed(3), h: +((q.box[3] - q.box[1]) / H).toFixed(3) },
        verdict: r.is_correct ? 'correct' : 'wrong', reason: r.status === 'marked' ? '' : r.status });
    }
    const record = {
      accepted: true, identity: ident,
      student_name: this.registry[ident.student_id],
      score: result.score, objective_total: result.objective_total,
      unsure: result.unsure, seconds: result.seconds, crops,
      grading: {
        schema: 'bostagy-grading-v1', session: this.examId,
        students: [{ code: ident.student_id, paper: 'exam-sheet', answers,
                     essays: {}, unsure: result.unsure, marks }]
      }
    };
    this.accepted.push(record);
    return record;
  }
}

module.exports = { MAP, W, H, payload, parsePayload, stampSheet, readIdentity,
                   align, grayOf, detect, cropRegions, MarkSession };

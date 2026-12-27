// ورقة إجابة بوسطجي القابلة للتصحيح التلقائي (إضافة اختيارية 2.20.12)
// الاختياري والصح/غلط يتصححوا محليًا من نموذج الإجابة،
// والأكمل والمقالي يتقصّوا صور جاهزة لـClaude/المعلم (خط اليد ما بيتصححش محليًا).
const fs = require('fs');
const path = require('path');
const Jimp = require('jimp');

const W = 1240, H = 1754, M = 46, R = 17;
const OPTS = ['أ', 'ب', 'ج', 'د'];
const layout = { mcq: {}, tf: {}, complete: {}, essay: {} };
for (let i = 0; i < 20; i++) {
  const col = Math.floor(i / 10), row = i % 10;
  const cx = col === 0 ? 880 : 430, cy = 430 + row * 52;
  layout.mcq[String(i + 1)] = {};
  OPTS.forEach((o, j) => { layout.mcq[String(i + 1)][o] = [(cx - j * 72) / W, cy / H]; });
}
for (let i = 0; i < 10; i++) {
  const col = Math.floor(i / 5), row = i % 5;
  const cx = col === 0 ? 880 : 430, cy = 1010 + row * 52;
  layout.tf[String(21 + i)] = { 'صح': [cx / W, cy / H], 'غلط': [(cx - 110) / W, cy / H] };
}
for (let i = 0; i < 5; i++) {
  const x0 = 90 + i * 212;
  layout.complete[String(31 + i)] = [x0 / W, 1300 / H, (x0 + 196) / W, 1372 / H];
}
for (let i = 0; i < 2; i++) {
  const y0 = 1430 + i * 140;
  layout.essay[String(36 + i)] = [90 / W, y0 / H, 1150 / W, (y0 + 124) / H];
}

function gray(img) {
  const { data, width, height } = img.bitmap;
  const a = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    a[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) | 0;
  }
  return { a, w: width, h: height };
}

function findMarkers(g) {
  const { a, w, h } = g, out = {};
  const zones = { tl: [0, 0], tr: [w >> 1, 0], bl: [0, h >> 1], br: [w >> 1, h >> 1] };
  for (const [name, [zx, zy]] of Object.entries(zones)) {
    let sx = 0, sy = 0, n = 0;
    for (let y = zy; y < zy + (h >> 1); y++) for (let x = zx; x < zx + (w >> 1); x++) {
      const lx = x - zx, ly = y - zy;
      const inBand = (zx === 0 ? lx < 95 : lx > (w >> 1) - 95) &&
                     (zy === 0 ? ly < 95 : ly > (h >> 1) - 95);
      if (inBand && a[y * w + x] < 100) { sx += x; sy += y; n++; }
    }
    if (!n) throw new Error('علامة محاذاة مش باينة في ركن ' + name);
    out[name] = [sx / n, sy / n];
  }
  return out;
}

function warp(g, mk) {
  const src = [mk.tl, mk.tr, mk.br, mk.bl];
  const dst = [[M, M], [W - M, M], [W - M, H - M], [M, H - M]];
  const A = [], b = [];
  dst.forEach(([x, y], i) => {
    const [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  });
  // Gaussian elimination 8x8
  const n = 8;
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
  const hv = b.map((v, i) => v / A[i][i]);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const den = hv[6] * x + hv[7] * y + 1;
    const sx = (hv[0] * x + hv[1] * y + hv[2]) / den;
    const sy = (hv[3] * x + hv[4] * y + hv[5]) / den;
    const x0 = Math.max(0, Math.min(g.w - 2, sx | 0)), y0 = Math.max(0, Math.min(g.h - 2, sy | 0));
    const fx = sx - x0, fy = sy - y0, i = y0 * g.w + x0;
    out[y * W + x] = g.a[i] * (1 - fx) * (1 - fy) + g.a[i + 1] * fx * (1 - fy) +
                     g.a[i + g.w] * (1 - fx) * fy + g.a[i + g.w + 1] * fx * fy;
  }
  return out;
}

function fillRatio(a, x, y) {
  const r = 9; let dark = 0, tot = 0;
  for (let yy = -r; yy <= r; yy++) for (let xx = -r; xx <= r; xx++) {
    if (xx * xx + yy * yy > r * r) continue;
    tot++; if (a[Math.round(y + yy) * W + Math.round(x + xx)] < 140) dark++;
  }
  return dark / tot;
}

async function gradeSheet(filePath, key, opts = {}) {
  const t0 = Date.now();
  const img = await Jimp.read(filePath);
  const a = warp(gray(img), findMarkers(gray(img)));
  const answers = {}, unsure = [], marks = [], detail = {};
  let score = 0, total = 0;
  for (const sec of ['mcq', 'tf']) {
    for (const [q, options] of Object.entries(layout[sec])) {
      const ratios = {};
      for (const [o, [x, y]] of Object.entries(options)) ratios[o] = +fillRatio(a, x * W, y * H).toFixed(3);
      const marked = Object.keys(ratios).filter(o => ratios[o] > 0.75);
      const faint = Object.keys(ratios).filter(o => ratios[o] > 0.3 && ratios[o] <= 0.75);
      total++;
      let ans = null, flag = null;
      if (marked.length === 1 && !faint.length) ans = marked[0];
      else if (marked.length === 1) { ans = marked[0]; flag = 'faint-extra'; }
      else if (marked.length > 1) flag = 'double';
      else if (faint.length) flag = 'faint-only';
      else flag = 'blank';
      detail[q] = { ratios, answer: ans, flag };
      if (ans) answers[q] = ans;
      if (flag && flag !== 'blank') unsure.push(+q);
      const correct = ans !== null && key[q] === ans;
      if (correct) score++;
      const xs = Object.values(options).map(v => v[0]);
      const y = Object.values(options)[0][1];
      marks.push({ q: +q, page: 1,
        box: { x: +(Math.min(...xs) - 0.03).toFixed(3), y: +(y - 0.012).toFixed(3),
               w: +(Math.max(...xs) - Math.min(...xs) + 0.06).toFixed(3), h: 0.024 },
        verdict: correct ? 'correct' : 'wrong', reason: flag || '' });
    }
  }
  const crops = [];
  if (opts.cropDir) fs.mkdirSync(opts.cropDir, { recursive: true });
  for (const sec of ['complete', 'essay']) {
    for (const [q, [x0, y0, x1, y1]] of Object.entries(layout[sec])) {
      const cw = Math.round((x1 - x0) * W), ch = Math.round((y1 - y0) * H);
      const crop = new Jimp(cw, ch, 0xffffffff);
      let ink = 0;
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
        const v = a[Math.round(y0 * H + y) * W + Math.round(x0 * W + x)];
        if (v < 140) ink++;
        const i = (y * cw + x) * 4;
        crop.bitmap.data[i] = crop.bitmap.data[i + 1] = crop.bitmap.data[i + 2] = v;
        crop.bitmap.data[i + 3] = 255;
      }
      const file = sec + '-' + q + '.png';
      if (opts.cropDir) await crop.writeAsync(path.join(opts.cropDir, file));
      crops.push({ q: +q, kind: sec, file, ink: +(ink / (cw * ch)).toFixed(4), blank: ink / (cw * ch) < 0.004 });
      unsure.push(+q);
    }
  }
  return {
    schema: 'bostagy-grading-v1', session: opts.session || 'EXAM2026',
    students: [{ code: String(opts.code || '1001'), paper: 'answer-sheet',
                 answers, essays: {}, unsure: [...new Set(unsure)].sort((x, y) => x - y), marks }],
    _local: { objective_score: score, objective_total: total,
              seconds: +((Date.now() - t0) / 1000).toFixed(3), detail, crops }
  };
}

module.exports = { layout, gradeSheet, W, H };

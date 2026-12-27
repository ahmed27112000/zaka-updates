// بند 2.17.3/2.17.4 (ملاحظات أحمد): اكتشاف المساحات الفاضية.
// 1) الخلفيات الفاتحة مش حبر: ألوان التعبئة/الحدود، التدرجات (sh)، الخلفية الكبيرة،
//    والفورم XObjects اللي جواها خلفية فاتحة.
// 2) صفحات الصور الممسوحة: نقترح ركن علوي/سفلي مع تحذير بدل الرفض.
// 3) الأولوية: أركان فوق ← أركان تحت ← هوامش ← أي مكان فاضي.
// 4) لو فيه سطر «اسم الطالب» فاضي، البلوك يتحط فوقه.
const crypto = require('crypto');
const { PDFName, PDFArray, PDFDict, PDFRawStream, decodePDFRawStream } = require('pdf-lib');

function toText(bytes) { return Buffer.from(bytes).toString('latin1'); }

// ---------- الألوان ----------
const LIGHT = 0.90;                 // أعلى من كده = خلفية فاتحة مش حبر
const BIG_COVER = 0.95;             // مستطيل بيغطي الصفحة تقريبًا = خلفية
const BIG_LIGHT = 0.60;             // لو كمان لونه فاتح أكتر من كده → مش حبر
const lumRGB = c => (c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114);

function mul(m, n) {
  return [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]
  ];
}
const applyM = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const scaleOf = m => Math.max(Math.abs(m[0]), Math.abs(m[3]), 0.0001);

function colorFromNums(nums, kind) {
  if (kind === 'g') { const g = nums[nums.length - 1]; return [g, g, g]; }
  if (kind === 'k') {
    const [c, m, y, k] = nums.slice(-4);
    return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  }
  const n = nums.slice(-3);
  if (n.length < 3) return [0, 0, 0];
  return [n[0], n[1], n[2]];
}

function contentText(page) {
  const node = page.node;
  const contents = node.Contents();
  if (!contents) return '';
  const parts = [];
  const push = (ref) => {
    let obj = null;
    try { obj = node.context.lookup(ref); } catch (e) { obj = null; }
    if (!obj) return;
    if (obj instanceof PDFRawStream) {
      try { parts.push(toText(decodePDFRawStream(obj).decode())); } catch (e) {}
    } else if (obj && obj.contents) {
      try { parts.push(toText(decodePDFRawStream(obj).decode())); } catch (e) {}
    }
  };
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) push(contents.get(i));
  } else push(contents);
  return parts.join('\n');
}

function formStream(page, name, resIn) {
  try {
    const res = resIn || page.node.Resources();
    if (!res || !name) return null;
    const xo = res.lookup(PDFName.of('XObject'));
    if (!(xo instanceof PDFDict)) return null;
    const obj = xo.lookup(PDFName.of(name));
    if (!obj) return null;
    const dict = obj.dict || obj;
    const sub = dict.get(PDFName.of('Subtype'));
    const subName = sub ? String(sub).replace('/', '') : '';
    if (subName !== 'Form') return null;
    let txt = '';
    try { txt = toText(decodePDFRawStream(obj).decode()); } catch (e) { txt = ''; }
    let bbox = null;
    const bb = dict.get(PDFName.of('BBox'));
    if (bb) {
      const v = [];
      for (let i = 0; i < 4; i++) { try { v.push(Number(bb.get(i))); } catch (e) {} }
      if (v.length === 4 && v.every(n => isFinite(n))) bbox = v;
    }
    let fres = null;
    try { fres = dict.get(PDFName.of('Resources')); } catch (e) { fres = null; }
    return { text: txt, bbox: bbox, page: page, res: fres };
  } catch (e) { return null; }
}

function imageBox(page, name, ctm, resIn) {
  try {
    const res = resIn || page.node.Resources();
    if (!res || !name) return null;
    const xo = res.lookup(PDFName.of('XObject'));
    if (!(xo instanceof PDFDict)) return null;
    const obj = xo.lookup(PDFName.of(name));
    if (!obj) return null;
    const dict = obj.dict || obj;
    const sub = dict.get(PDFName.of('Subtype'));
    const subName = sub ? String(sub).replace('/', '') : '';
    if (subName !== 'Image') return null;
    const p0 = applyM(ctm, 0, 0), p1 = applyM(ctm, 1, 1);
    return { x: Math.min(p0.x, p1.x), y: Math.min(p0.y, p1.y), w: Math.abs(p1.x - p0.x), h: Math.abs(p1.y - p0.y) };
  } catch (e) { return null; }
}

// ---------- قراءة محتوى صفحة (مع التكرار جوه الفورمات) ----------
function scanContent(page, text, ctm0, out, depth, res0) {
  const W = page.getWidth(), H = page.getHeight();
  const res = res0 || page.node.Resources();
  const rects = out.rects, lines = out.lines;
  let size = 10;
  let tx = 0, ty = 0, lx = 0, ly = 0;
  let ctm = ctm0.slice();
  let fill = [0, 0, 0], stroke = [0, 0, 0];
  let pathPts = [];
  let pathRects = [];
  const stack = [];
  const nums = [];
  const tokens = text.match(/\[[^\]]*\]|\([^)]*\)|\/[^\s\/\[\]<>()]+|<[0-9A-Fa-f\s]*>|[+-]?\d*\.?\d+|[A-Za-z'"*]+/g) || [];

  // نوع الرسم: 'fill' = تعبئة بس، 'stroke' = حدود بس، 'both' = الاتنين.
  // ده اللي بيخلي خلفية بيضاء بحدود سوداء تتحسب صح، وخلفية فاتحة من غير حدود تتجاهل.
  const addRect = (x, y, w, h, f, st, paint) => {
    if (!(w > 0 && h > 0)) return;
    const mode = paint || 'fill';
    const fL = lumRGB(f), sL = lumRGB(st);
    const inkNow = mode === 'fill' ? fL <= LIGHT : (mode === 'stroke' ? sL <= LIGHT : !(fL > LIGHT && sL > LIGHT));
    if (!inkNow) return;
    if (w * h >= W * H * BIG_COVER && fL > BIG_LIGHT && (mode === 'fill' || sL > BIG_LIGHT)) return;
    rects.push({ x, y, w, h });
  };
  const pushText = (x, y, len) => {
    if (lumRGB(fill) > LIGHT) return;
    const k = scaleOf(ctm);
    const p = applyM(ctm, x, y);
    const fs = size * k;
    rects.push({ x: p.x, y: p.y - fs * 0.25, w: Math.max(fs * 0.45, 1) * Math.max(len, 1), h: fs * 1.15 });
  };
  const flushPath = (paint) => {
    for (const r of pathRects) addRect(r.x, r.y, r.w, r.h, fill, stroke, paint);
    pathRects = [];
    if (pathPts.length) {
      const xs = pathPts.map(p => p[0]), ys = pathPts.map(p => p[1]);
      const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys);
      const w = Math.max(0.5, x1 - x0), h = Math.max(0.5, y1 - y0);
      if (h <= 2 && w >= W * 0.2) lines.push({ x: x0, y: y0, w, h: Math.max(h, 1) });
      addRect(x0, y0, w, h, fill, stroke, paint);
      pathPts = [];
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const num = Number(t);
    if (!isNaN(num) && t !== '') { nums.push(num); continue; }
    const op = t;
    if (op === 'q') stack.push({ ctm: ctm.slice(), fill: fill.slice(), stroke: stroke.slice(), tx, ty, lx, ly });
    else if (op === 'Q') {
      const s = stack.pop();
      if (s) { ctm = s.ctm; fill = s.fill; stroke = s.stroke; tx = s.tx; ty = s.ty; lx = s.lx; ly = s.ly; }
    }
    else if (op === 'cm') { if (nums.length >= 6) ctm = mul(nums.slice(-6), ctm); }
    else if (op === 'BT') { tx = 0; ty = 0; lx = 0; ly = 0; }
    else if (op === 'Tf') { if (nums.length) size = Math.abs(nums[nums.length - 1]) || size; }
    else if (op === 'Tm') { if (nums.length >= 6) { tx = nums[nums.length - 2]; ty = nums[nums.length - 1]; lx = tx; ly = ty; } }
    else if (op === 'Td' || op === 'TD') { if (nums.length >= 2) { lx += nums[nums.length - 2]; ly += nums[nums.length - 1]; tx = lx; ty = ly; } }
    else if (op === 'T*') { ly -= size * 1.2; tx = lx; ty = ly; }
    else if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') {
      let len = 1;
      for (let k = i - 1; k >= 0 && k > i - 60; k--) {
        const tk = tokens[k];
        if (!tk) continue;
        if (tk[0] === '(') { len = Math.max(1, tk.length - 2); break; }
        if (tk[0] === '<' && tk.length > 2) { len = Math.max(1, Math.floor((tk.length - 2) / 2)); break; }
        if (tk[0] === '[') {
          let total = 0;
          const parts = tk.slice(1, -1).match(/\([^)]*\)|<[0-9A-Fa-f\s]*>|[+-]?\d*\.?\d+/g) || [];
          for (const q of parts) {
            if (q[0] === '(') total += Math.max(0, q.length - 2);
            else if (q[0] === '<') total += Math.max(0, Math.floor((q.length - 2) / 2));
            else total += Math.max(0, Math.abs(Number(q)) / 300);
          }
          len = Math.max(1, Math.round(total));
          break;
        }
        if (/^[A-Za-z*'"]+$/.test(tk)) break;
      }
      pushText(tx, ty, len);
    } else if (op === 're') {
      if (nums.length >= 4) {
        const x = nums[nums.length - 4], y = nums[nums.length - 3];
        const w = Math.abs(nums[nums.length - 2]), h = Math.abs(nums[nums.length - 1]);
        const p = applyM(ctm, x, y);
        const k = scaleOf(ctm);
        pathRects.push({ x: p.x, y: p.y, w: w * k, h: h * k });
      }
    } else if (op === 'm' || op === 'l') {
      if (nums.length >= 2) { const p = applyM(ctm, nums[nums.length - 2], nums[nums.length - 1]); pathPts.push([p.x, p.y]); }
    } else if (op === 'g') { if (nums.length) fill = colorFromNums(nums, 'g'); }
    else if (op === 'rg') { if (nums.length >= 3) fill = colorFromNums(nums, 'rg'); }
    else if (op === 'k') { if (nums.length >= 4) fill = colorFromNums(nums, 'k'); }
    else if (op === 'G') { if (nums.length) stroke = colorFromNums(nums, 'g'); }
    else if (op === 'RG') { if (nums.length >= 3) stroke = colorFromNums(nums, 'rg'); }
    else if (op === 'K') { if (nums.length >= 4) stroke = colorFromNums(nums, 'k'); }
    else if (op === 'S' || op === 's' || op === 'f' || op === 'F' || op === 'f*' || op === 'B' || op === 'b') {
      const paint = (op === 'f' || op === 'F' || op === 'f*') ? 'fill'
        : ((op === 'S' || op === 's') ? 'stroke' : 'both');
      flushPath(paint);
    } else if (op === 'sh') {
      // تدرج (shading): غالبًا خلفية. بنتجاهله كحبر — أسوأ حالة إن حد استخدم تدرج غامق كخلفية.
      out.shading = true;
    } else if (op === 'BI') {
      // صورة مضمّنة (inline image): نعدّي لحد EI
      let j = i + 1;
      while (j < tokens.length && tokens[j] !== 'EI') j++;
      i = j;
      out.inlineImages = (out.inlineImages || 0) + 1;
    } else if (op === 'Do') {
      let name = null;
      for (let k = i - 1; k >= 0 && k > i - 6; k--) if (tokens[k] && tokens[k][0] === '/') { name = tokens[k].slice(1); break; }
      const img = imageBox(page, name, ctm, res);
      if (img) {
        // الصور دايمًا حبر (مش بنعرف لونها من هنا) — ومش بنستخدم ألوان النص الحالية
        rects.push({ x: img.x, y: img.y, w: img.w, h: img.h });
        if (img.w * img.h > W * H * 0.6) out.scanned = true;
      }
      else if (depth < 2) {
        const f = formStream(page, name, res);
        if (f && f.text) {
          let fctm = ctm.slice();
          if (f.bbox) fctm = mul([1, 0, 0, 1, Math.min(f.bbox[0], f.bbox[2]), Math.min(f.bbox[1], f.bbox[3])], fctm);
          scanContent(page, f.text, fctm, out, depth + 1, f.res);
        }
      }
    }
    if (/^[A-Za-z*'"]+$/.test(op)) nums.length = 0;
  }
  flushPath('both');
}

function pageInk(page) {
  const out = { rects: [], lines: [], scanned: false };
  const txt = contentText(page);
  if (txt) scanContent(page, txt, [1, 0, 0, 1, 0, 0], out, 0);
  return out;
}

function inkRects(page) { return pageInk(page).rects; }

function inkBox(page) {
  const rects = inkRects(page);
  if (!rects.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

function overlaps(a, b) {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

function findFreeSpot(page, blockW, blockH, opts) {
  const W = page.getWidth(), H = page.getHeight();
  const o = opts || {};
  const margin = o.margin == null ? 2 : o.margin;
  const sideM = o.sideMargin == null ? 10 : o.sideMargin;
  const topM = o.topMargin == null ? 10 : o.topMargin;
  const botM = o.bottomMargin == null ? 10 : o.bottomMargin;
  const ink = pageInk(page);
  const rects = ink.rects;
  const pad = r => ({ x: r.x - margin, y: r.y - margin, w: r.w + margin * 2, h: r.h + margin * 2 });
  const free = (x, y) => {
    const rect = { x, y, w: blockW, h: blockH };
    if (!(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= W && rect.y + rect.h <= H)) return false;
    return !rects.some(r => overlaps(rect, pad(r)));
  };
  const trySpot = (x, y, where) => (free(x, y) ? { ok: true, x, y, where } : null);

  // 0) سطر «اسم الطالب» الفاضي → البلوك فوقه
  const nameLines = ink.lines.filter(l => l.y > H * 0.55 && l.w >= W * 0.18).sort((a, b) => b.y - a.y);
  for (const l of nameLines) {
    const above = l.y + l.h + 2;
    for (const [x, where] of [[W - blockW - sideM, 'فوق سطر الاسم (يمين)'], [sideM, 'فوق سطر الاسم (شمال)']]) {
      const hit = trySpot(x, above, where);
      if (hit) return hit;
    }
  }

  // 1) أركان فوق: يمين ← شمال ← نص
  const topY = H - blockH - topM;
  for (const [x, where] of [[W - blockW - sideM, 'فوق يمين'], [sideM, 'فوق شمال'], [(W - blockW) / 2, 'فوق نص']]) {
    const hit = trySpot(x, topY, where);
    if (hit) return hit;
  }
  // 2) أركان تحت: يمين ← شمال ← نص
  for (const [x, where] of [[W - blockW - sideM, 'تحت يمين'], [sideM, 'تحت شمال'], [(W - blockW) / 2, 'تحت نص']]) {
    const hit = trySpot(x, botM, where);
    if (hit) return hit;
  }
  // 2ب) الأركان ملزوقة بالظبط
  for (const [x, y, where] of [
    [W - blockW, H - blockH, 'ركن فوق يمين (ملزوق)'],
    [0, H - blockH, 'ركن فوق شمال (ملزوق)'],
    [W - blockW, 0, 'ركن تحت يمين (ملزوق)'],
    [0, 0, 'ركن تحت شمال (ملزوق)']
  ]) {
    const hit = trySpot(x, y, where);
    if (hit) return hit;
  }
  // 3) هوامش جانبية: النص العلوي من الصفحة الأول، وبعدها النص السفلي
  for (const band of [{ from: H - blockH - topM, to: H / 2, label: 'هامش (نص الصفحة العلوي)' }, { from: H / 2, to: botM, label: 'هامش (نص الصفحة السفلي)' }]) {
    for (let y = band.from; y >= band.to; y -= 8) {
      for (const [x, side] of [[W - blockW - sideM, 'يمين'], [sideM, 'شمال']]) {
        const hit = trySpot(x, y, band.label + ' ' + side);
        if (hit) return hit;
      }
    }
  }
  // 4) أي مكان فاضي
  for (let y = topY; y >= 0; y -= 4) {
    for (let x = W - blockW; x >= 0; x -= 4) {
      const hit = trySpot(x, y, 'مكان فاضي في الصفحة');
      if (hit) return hit;
    }
  }
  // 5) صفحة صورة ممسوحة أو صفحة مفيهاش حبر مقروء
  if (ink.scanned || !rects.length) {
    return {
      ok: true, x: W - blockW - sideM, y: topY, where: 'ركن فوق يمين (الصفحة صورة ممسوحة)',
      needsCheck: true,
      warning: ink.scanned
        ? 'الصفحة الأولى صورة ممسوحة (سكان)، فالبرنامج مش قادر يحدد الحبر فيها. حطّ البلوك في الركن العلوي — راجعه في المعاينة قبل الطباعة، ولو غطى حاجة حدّد المكان بنفسك.'
        : 'الصفحة الأولى مفيهاش أي حبر اتقري، فحطّينا البلوك في الركن العلوي — راجعه في المعاينة.'
    };
  }
  // صفحة مليانة في PDF متجهي: برضه ممنوع فوق — بنختار أقل تغطية في النص السفلي
  // التغطية بتتحسب باتحاد المستطيلات على شبكة: كل نقطة بتتحسب مرة واحدة بس،
  // حتى لو أكتر من مستطيل حبر فوقها. (الجمع القديم كان بيحسب الحبر المتراكب مرتين،
  // فالرقم اللي كان بيتعرض كان مش مطابق للتغطية الحقيقية).
  const covGrid = (x, y, G) => {
    const rect = { x, y, w: blockW, h: blockH };
    const hits = [];
    for (const r of rects) {
      const x0 = Math.max(rect.x, r.x), x1 = Math.min(rect.x + rect.w, r.x + r.w);
      const y0 = Math.max(rect.y, r.y), y1 = Math.min(rect.y + rect.h, r.y + r.h);
      if (x1 > x0 && y1 > y0) hits.push([x0, x1, y0, y1]);
    }
    if (!hits.length) return 0;
    const cw = blockW / G, ch = blockH / G;
    let covered = 0;
    for (let i = 0; i < G; i++) {
      const cx = rect.x + (i + 0.5) * cw;
      for (let j = 0; j < G; j++) {
        const cy = rect.y + (j + 0.5) * ch;
        for (let k = 0; k < hits.length; k++) {
          const h = hits[k];
          if (cx >= h[0] && cx <= h[1] && cy >= h[2] && cy <= h[3]) { covered++; break; }
        }
      }
    }
    return covered / (G * G);
  };
  const cov = (x, y) => covGrid(x, y, 20);
  let bestV = null;
  const lowerV = [
    [W - blockW - sideM, botM, 'ركن تحت يمين'],
    [sideM, botM, 'ركن تحت شمال'],
    [(W - blockW) / 2, botM, 'تحت نص'],
    [W - blockW, 0, 'ركن تحت يمين (ملزوق)'],
    [0, 0, 'ركن تحت شمال (ملزوق)']
  ];
  for (let y = Math.max(0, H * 0.55 - blockH); y >= botM; y -= 10) {
    lowerV.push([W - blockW - sideM, y, 'هامش يمين (نص سفلي)']);
    lowerV.push([sideM, y, 'هامش شمال (نص سفلي)']);
  }
  for (const [x, y, where] of lowerV) {
    if (x < 0 || y < 0 || x + blockW > W || y + blockH > H) continue;
    const ratio = cov(x, y);
    if (!bestV || ratio < bestV.ratio) bestV = { x, y, where, ratio };
  }
  if (bestV) {
    // الرقم اللي بيتعرض = نفس التغطية اللي بتتحسب، بدقة أعلى (١٢٠×١٢٠ خلية)
    const pct = Math.max(1, Math.min(100, Math.round(covGrid(bestV.x, bestV.y, 120) * 100)));
    return {
      ok: true, x: bestV.x, y: bestV.y, where: bestV.where, needsCheck: true, inkPercent: pct,
      warning: 'الصفحة مليانة: مفيش مكان فاضي ١٠٠٪، والبلوك في ' + bestV.where + ' هيغطي ' + pct +
        '% من مساحته بالظبط (نسبة الحبر اللي تحته فعلًا). ' +
        (pct >= 15
          ? 'وده مش جزء صغير، فشوف المعاينة قبل الطباعة أو حدد المكان بنفسك.'
          : 'شوف المعاينة، أو حدد المكان بنفسك لو عايز مكان أنضف.')
    };
  }
  return { ok: false, error: 'الصفحة مليانة — مفيش مكان فاضي للبلوك من غير ما نغطي حاجة', needsManual: true };
}


// ---------- تحليل بكسل الصورة الممسوحة (بند 2.17.4) ----------
// الصفحة اللي كلها صورة سكان مابتنفعش معاها مستطيلات الحبر، فبنقرا الصورة نفسها:
// بنصغّرها لدقة معقولة، بنحوّلها رمادي، وأي بكسل أفتح من العتبة = مساحة فاضية.
const PIXEL_LIGHT = 240;     // أعلى من كده = ورقة فاضية
const CELL = 4;              // حجم خلية الشبكة بالبكسل

// ---------- تحليل صورة الصفحة: مرة واحدة لكل صفحة (كاش) ----------
// قبل كده: كل محاولة (30 مم → 25 مم → 25 مم مختصر) كانت بتفكّ صورة الصفحة
// وتعيد مسحها من الأول، والمعاينة قبل التوليد كانت بتعيد نفس الشغل تاني.
// يعني صورة واحدة كبيرة كانت بتتفك 4-6 مرات في نفس عملية التوليد.
// دلوقتي بنفكّها مرة واحدة وبنحفظ شبكة الحبر، فكل المحاولات بقت مسح شبكة صغيرة.
const ANALYSIS_MAX = 3;
const ANALYSIS_MAX_BYTES = 48 * 1024 * 1024;
let analysisBytes = 0;
const analysisCache = new Map();      // key → { cols, rows, ink, W, H, pageW, pageH, sx, sy, bitmap }
function analysisPut(key, val) {
  analysisCache.set(key, val);
  analysisBytes += (val && val.bitmap) ? val.bitmap.data.length : 0;
  while (analysisCache.size > ANALYSIS_MAX || analysisBytes > ANALYSIS_MAX_BYTES) {
    const oldest = analysisCache.keys().next().value;
    const v = analysisCache.get(oldest);
    analysisCache.delete(oldest);
    analysisBytes -= (v && v.bitmap ? v.bitmap.data.length : 0);
  }
}

function pageBiggestImage(page) {
  let pagesMod;
  try { pagesMod = require('./pdfpages'); } catch (e) { return null; }
  const found = [];
  const walk = (res, depth) => {
    if (!res || depth > 3) return;
    let xo = null;
    try { xo = res.lookup(PDFName.of('XObject')); } catch (e) { xo = null; }
    if (!(xo instanceof PDFDict)) return;
    for (const key of xo.keys()) {
      let obj = null;
      try { obj = xo.lookup(key); } catch (e) { continue; }
      if (!obj) continue;
      const dict = obj.dict || obj;
      const sub = dict.get(PDFName.of('Subtype'));
      const subName = sub ? String(sub).replace('/', '') : '';
      if (subName === 'Image') { found.push(obj); continue; }
      if (subName === 'Form') {
        let fres = null;
        try { fres = dict.get(PDFName.of('Resources')); } catch (e) { fres = null; }
        walk(fres, depth + 1);
      }
    }
  };
  walk(page.node.Resources(), 0);
  const decoded = [];
  for (const st of found) {
    try { const d = pagesMod.decodeStream(st); if (d) decoded.push(d); } catch (e) {}
  }
  if (!decoded.length) return null;
  decoded.sort((a, b) => b.w * b.h - a.w * a.h);
  return decoded[0];
}

function analysisKey(img, page) {
  try {
    const h = crypto.createHash('sha1');
    h.update(String(img.w) + 'x' + String(img.h) + '|');
    h.update(String(page.getWidth()) + 'x' + String(page.getHeight()) + '|');
    h.update(img.buf);
    return h.digest('hex');
  } catch (e) { return null; }
}

// بترجّع شبكة الحبر + الصورة المصغّرة — نفس نتيجة الكود القديم بالظبط، بس مرة واحدة
async function pageAnalysis(page) {
  const img = pageBiggestImage(page);
  if (!img) return null;
  const key = analysisKey(img, page);
  if (key && analysisCache.has(key)) {
    const hit = analysisCache.get(key);
    if (hit === null) return null;                                // فشل معروف — مش بنعيد المحاولة
    analysisCache.delete(key); analysisCache.set(key, hit);      // LRU touch
    return hit;
  }
  let Jimp;
  try { Jimp = require('jimp'); } catch (e) { return null; }
  let j;
  try { j = await Jimp.read(img.buf); } catch (e) {
    // صورة ضخمة أو تالفة: بنفتكر إنها فشلت عشان ما نعيدش نفس المحاولة الغالية تاني
    if (key) analysisPut(key, null);
    return null;
  }
  const maxW = 1400;
  if (j.bitmap.width > maxW) j = j.resize(maxW, Jimp.AUTO);
  const W = j.bitmap.width, H = j.bitmap.height;
  const pageW = page.getWidth(), pageH = page.getHeight();
  const px = j.bitmap.data;
  const cols = Math.ceil(W / CELL), rows = Math.ceil(H / CELL);
  const ink = new Uint8Array(cols * rows);
  for (let y = 0; y < H; y++) {
    const ry = (y / CELL) | 0;
    const rowBase = y * W;
    for (let x = 0; x < W; x++) {
      const i = (rowBase + x) * 4;
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      if (lum < PIXEL_LIGHT) ink[ry * cols + ((x / CELL) | 0)] = 1;
    }
  }
  const out = { cols, rows, ink, W, H, pageW, pageH, sx: W / pageW, sy: H / pageH,
    bitmap: { data: px, width: W, height: H } };
  if (key) analysisPut(key, out);
  return out;
}

async function imageFreeSpot(page, blockW, blockH, opts) {
  const o = opts || {};
  const margin = o.margin == null ? 2 : o.margin;
  const sideM = o.sideMargin == null ? 10 : o.sideMargin;
  const topM = o.topMargin == null ? 10 : o.topMargin;
  const botM = o.bottomMargin == null ? 10 : o.bottomMargin;
  const A = await pageAnalysis(page);
  if (!A) return null;
  const pageW = A.pageW, pageH = A.pageH;
  const W = A.W, H = A.H, cols = A.cols, rows = A.rows, ink = A.ink;
  const sx = A.sx, sy = A.sy;
  const cellW = blockW * sx / CELL, cellH = blockH * sy / CELL;
  const padCells = Math.max(1, Math.round(margin * sx / CELL));
  const freeAt = (ptX, ptY) => {
    const cx0 = Math.floor((ptX * sx) / CELL);
    const cy0 = Math.floor(((pageH - ptY - blockH) * sy) / CELL);
    const cw = Math.ceil(cellW), ch = Math.ceil(cellH);
    if (cx0 - padCells < 0 || cy0 - padCells < 0) return false;
    if (cx0 + cw + padCells > cols || cy0 + ch + padCells > rows) return false;
    for (let y = cy0 - padCells; y < cy0 + ch + padCells; y++) {
      for (let x = cx0 - padCells; x < cx0 + cw + padCells; x++) {
        if (ink[y * cols + x]) return false;
      }
    }
    return true;
  };
  const topY = pageH - blockH - topM;
  const candidates = [
    [pageW - blockW - sideM, topY, 'ركن فوق يمين (من صورة الصفحة)'],
    [sideM, topY, 'ركن فوق شمال (من صورة الصفحة)'],
    [pageW - blockW - sideM, botM, 'ركن تحت يمين (من صورة الصفحة)'],
    [sideM, botM, 'ركن تحت شمال (من صورة الصفحة)'],
    [(pageW - blockW) / 2, topY, 'فوق نص (من صورة الصفحة)'],
    [(pageW - blockW) / 2, botM, 'تحت نص (من صورة الصفحة)']
  ];
  for (const [x, y, where] of candidates) {
    if (freeAt(x, y)) return { ok: true, x, y, where, fromPixels: true };
  }
  const stepPt = Math.max(6, blockW / 6);
  for (let y = topY; y >= 0; y -= stepPt) {
    for (let x = pageW - blockW; x >= 0; x -= stepPt) {
      if (freeAt(x, y)) return { ok: true, x, y, where: 'مكان فاضي (من صورة الصفحة)', fromPixels: true };
    }
  }
  // مفيش مكان فاضي: نختار المكان اللي فيه أقل حبر (بدل ما نغطي الترويسة على العميان)
  const inkRatio = (ptX, ptY) => {
    const cx0 = Math.floor((ptX * sx) / CELL);
    const cy0 = Math.floor(((pageH - ptY - blockH) * sy) / CELL);
    const cw = Math.ceil(cellW), ch = Math.ceil(cellH);
    let hit = 0, tot = 0;
    for (let y = Math.max(0, cy0); y < Math.min(rows, cy0 + ch); y++) {
      for (let x = Math.max(0, cx0); x < Math.min(cols, cx0 + cw); x++) {
        tot++;
        if (ink[y * cols + x]) hit++;
      }
    }
    return tot ? hit / tot : 1;
  };
  // قرار أحمد (2.17.4): لما الصفحة تبقى مليانة، البلوك ميروحش فوق أبدًا — الترويسة خط أحمر.
  // بنختار أقل حبر من الأماكن غير العلوية: أركان تحت ← نص تحت ← النص السفلي من الهوامش.
  const lowerCandidates = [
    [pageW - blockW - sideM, botM, 'ركن تحت يمين'],
    [sideM, botM, 'ركن تحت شمال'],
    [(pageW - blockW) / 2, botM, 'تحت نص'],
    [pageW - blockW, 0, 'ركن تحت يمين (ملزوق)'],
    [0, 0, 'ركن تحت شمال (ملزوق)']
  ];
  const maxY = Math.max(0, pageH * 0.55 - blockH);   // النص السفلي من الصفحة
  for (let y = maxY; y >= botM; y -= 10) {
    lowerCandidates.push([pageW - blockW - sideM, y, 'هامش يمين (نص سفلي)']);
    lowerCandidates.push([sideM, y, 'هامش شمال (نص سفلي)']);
  }
  let best = null;
  for (const [x, y, where] of lowerCandidates) {
    if (x < 0 || y < 0 || x + blockW > pageW || y + blockH > pageH) continue;
    const ratio = inkRatio(x, y);
    if (!best || ratio < best.ratio) best = { x, y, where, ratio };
  }
  if (best) {
    const pct = Math.round(best.ratio * 100);
    return {
      ok: true, x: best.x, y: best.y, where: best.where.replace('(من صورة الصفحة)', '(أقل حبر)'),
      fromPixels: true, needsCheck: true,
      inkPercent: pct,
      warning: 'الصفحة مليانة: البلوك في ' + best.where + ' هيغطي ' + pct +
        '% من مساحته بالظبط (نسبة الحبر المقاسة من صورة الصفحة). ' +
        (pct >= 15
          ? 'وده مش جزء صغير، فشوف المعاينة قبل الطباعة أو حدد المكان بنفسك.'
          : 'شوف المعاينة، أو حدد المكان بنفسك لو عايز مكان أنضف.')
    };
  }

  // مفيش مكان: نقيس أكبر هامش فاضي (فوق/تحت/يمين/شمال) ونقوله للمستخدم بالمليمتر
  const lightRow = y => { for (let x = 0; x < cols; x++) if (ink[y * cols + x]) return false; return true; };
  const lightCol = x => { for (let y = 0; y < rows; y++) if (ink[y * cols + x]) return false; return true; };
  let topPx = 0, botPx = 0, leftPx = 0, rightPx = 0;
  while (topPx < rows && lightRow(topPx)) topPx++;
  while (botPx < rows && lightRow(rows - 1 - botPx)) botPx++;
  while (leftPx < cols && lightCol(leftPx)) leftPx++;
  while (rightPx < cols && lightCol(cols - 1 - rightPx)) rightPx++;
  const mm = cells => Math.round((cells * CELL / sx) / 2.8346);
  return {
    ok: false,
    needsManual: true,
    scanned: true,
    error: 'الصفحة الممسوحة مليانة — مفيش مكان فاضي للبلوك من غير ما نغطي محتوى.\n' +
      'أكبر هامش فاضي فيها: فوق ' + mm(topPx) + ' مم · تحت ' + mm(botPx) + ' مم · يمين ' + mm(rightPx) + ' مم · شمال ' + mm(leftPx) + ' مم.\n' +
      'حدّد مكان البلوك بنفسك على أول صفحة، أو اطبع الامتحان بهامش أوسع.',
    marginsMm: { top: mm(topPx), bottom: mm(botPx), right: mm(rightPx), left: mm(leftPx) }
  };
}

// صورة الصفحة مصغّرة (data URL) عشان المعاينة تبان فيها ورقة الامتحان الحقيقية
// بتستخدم نفس الصورة المفكوكة اللي فوق — مش بتفكّها من الأول تاني
async function pageImagePreview(page, maxW) {
  const A = await pageAnalysis(page);
  if (!A) return null;
  let Jimp;
  try { Jimp = require('jimp'); } catch (e) { return null; }
  try {
    let j = new Jimp({ width: A.W, height: A.H, data: Buffer.from(A.bitmap.data) });
    const w = Math.min(maxW || 640, j.bitmap.width);
    if (j.bitmap.width > w) j = j.resize(w, Jimp.AUTO);
    const buf = await j.quality(62).getBufferAsync(Jimp.MIME_JPEG);
    return { dataUrl: 'data:image/jpeg;base64,' + buf.toString('base64'), w: j.bitmap.width, h: j.bitmap.height };
  } catch (e) { return null; }
}

module.exports = { pageImagePreview, inkRects, inkBox, pageInk, findFreeSpot, imageFreeSpot, overlaps, pageContentText: contentText };

const fs = require('fs');
const path = require('path');
const Jimp = require('jimp');
const { safeCode } = require('./safename');

const OUT = require('./store').dataDir('prepared');

function ensureOut() { fs.mkdirSync(OUT, { recursive: true }); }

// يجهّز صورة الطالب: تصغير + ختم الكود عليها (كل صورة تبقى مختلفة عن التانية)
async function prepare(srcPath, code, pageNo) {
  try {
    return await prepareInner(srcPath, code, pageNo);
  } catch (e) {
    if (e && e.prepareFailed) throw e;
    // ممنوع نرجّع الصورة الأصلية وهي من غير ختم: الإرسال بيتوقف وبيقول السبب
    const err = new Error('مش قادر أجهّز صورة ' + path.basename(srcPath) + ' (ختم كود الطالب): ' + String((e && e.message) || e));
    err.prepareFailed = true;
    throw err;
  }
}

function prepErr(msg) { const e = new Error(msg); e.prepareFailed = true; return e; }

async function prepareInner(srcPath, code, pageNo) {
  ensureOut();
  const suffix = pageNo ? '__p' + pageNo : '';
  const dest = path.join(OUT, safeCode(code) + suffix + '.jpg');
  // النسخة المجهزة بتاخد نفس تاريخ الصورة الأصلية. لو التاريخ مختلف (أقدم أو أحدث)
  // يبقى الصورة اتبدلت، فبتتجهز من جديد.
  const srcStat = fs.statSync(srcPath);
  try {
    if (Math.abs(fs.statSync(dest).mtimeMs - srcStat.mtimeMs) < 2) return dest;
  } catch (e) { /* مفيش نسخة مجهزة */ }

  // WEBP: jimp 0.16 مابيدعموش خالص. بنرفضه برسالة واضحة بدل ما الختم يفشل في صمت
  try {
    const head = Buffer.alloc(12);
    const fd = fs.openSync(srcPath, 'r');
    try { fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }
    if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') {
      throw prepErr('صورة ' + path.basename(srcPath) + ' بصيغة WEBP ومش مدعومة — حوّلها JPG أو PNG وارفعها تاني');
    }
  } catch (e) { if (e && e.prepareFailed) throw e; /* مش قادر أقرا الهيدر — jimp هيقول */ }

  const img = await Jimp.read(srcPath);
  const W = img.bitmap.width;
  const H = img.bitmap.height;
  if (W > 1400) img.resize(1400, Jimp.AUTO);

  const w = img.bitmap.width;
  const h = img.bitmap.height;
  const bandH = Math.max(34, Math.round(w * 0.032));
  const canvas = new Jimp(w, h + bandH, 0xffffffff);
  canvas.composite(img, 0, 0);

  let font;
  try {
    font = await Jimp.loadFont(bandH > 44 ? Jimp.FONT_SANS_32_BLACK : Jimp.FONT_SANS_16_BLACK);
  } catch (e) {
    font = await Jimp.loadFont(Jimp.FONT_SANS_16_BLACK);
  }
  const label = 'CODE: ' + code;
  canvas.print(font, 10, h + Math.max(2, Math.round((bandH - 20) / 2)), label);

  canvas.quality(82);
  await canvas.writeAsync(dest);
  fs.utimesSync(dest, srcStat.mtimeMs / 1000, srcStat.mtimeMs / 1000);
  return dest;
}

// استخراج صور JPEG المدمجة جوه PDF ممسوح ضوئياً (كل صفحة = صورة)
// بنقرا قاموس كل stream (مش بندوّر على النص /DCTDecode وخلاص):
//  - صور JPEG (DCTDecode) بتتاخد بطولها المكتوب في /Length، مش بالبحث عن endstream
//    (البحث كان ممكن يقص صورة لو البايتات دي جوه الصورة نفسها).
//  - صور بترميز تاني (FlateDecode / JPXDecode / CCITTFax) مش بنقصّها ومش بنخمّنها؛
//    بنعدّها في unsupported عشان الرفع يقول للمستخدم السبب بوضوح.
function pdfStreams(buf) {
  const s = buf.toString('latin1');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const k = s.indexOf('stream', i);
    if (k < 0) break;
    const objAt = s.lastIndexOf('obj', k);
    const dict = s.slice(objAt >= 0 ? objAt : Math.max(0, k - 800), k);
    let start = k + 6;
    if (s[start] === '\r') start++;
    if (s[start] === '\n') start++;
    let end = -1;
    const lenM = /\/Length\s+(\d+)/.exec(dict);
    if (lenM) {
      const len = Number(lenM[1]);
      if (len > 0 && start + len <= s.length && /^\s*endstream/.test(s.slice(start + len, start + len + 16))) end = start + len;
    }
    let next;
    if (end < 0) {
      const e = s.indexOf('endstream', start);
      if (e < 0) break;
      end = e;
      while (end > start && (s[end - 1] === '\n' || s[end - 1] === '\r')) end--;
      next = e + 9;
    } else {
      const e = s.indexOf('endstream', end);
      next = e < 0 ? end : e + 9;
    }
    out.push({ dict: dict, start: start, end: end });
    i = next > i ? next : end + 1;
  }
  return out;
}

function extractPdfImages(buf, baseName, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  let n = 0, unsupported = 0;
  const LIMIT = 3000;
  for (const st of pdfStreams(buf)) {
    if (n >= LIMIT) break;
    if (!/\/Subtype\s*\/Image/.test(st.dict)) continue;
    const filters = (/\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(st.dict) || ['', ''])[1];
    if (!/\/DCTDecode/.test(filters)) { unsupported++; continue; }
    const data = buf.slice(st.start, st.end);
    // لازم تبدأ بعلامة JPEG (FFD8FF) — غير كده الحاجة دي مش صورة JPEG
    if (data.length < 3000 || data[0] !== 0xFF || data[1] !== 0xD8 || data[2] !== 0xFF) { unsupported++; continue; }
    n++;
    const name = `${baseName}_p${String(n).padStart(3, '0')}.jpg`;
    fs.writeFileSync(path.join(outDir, name), data);
    files.push(name);
  }
  files.unsupported = unsupported;
  return files;
}

function isPdf(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const b = Buffer.alloc(5);
    fs.readSync(fd, b, 0, 5, 0);
    fs.closeSync(fd);
    return b.toString() === '%PDF-';
  } catch (e) { return false; }
}

module.exports = { prepare, extractPdfImages, isPdf, OUT };

// بند 2.17 (تعديل أحمد): بلوك صغير (اسم + كود + QR) في مكان فاضي في أول صفحة،
// **من غير أي تغيير في ورقة الامتحان**: مفيش تصغير، مفيش ترويسة مضافة، مفيش دفع للمحتوى.
// الصفحة بتتنقل زي ما هي بالحرف، والبلوك بيتحط فوق مكان فاضي اتأكدنا إنه مش فوق أي حبر.
const path = require('path');
const os = require('os');
const QRCode = require('qrcode');
const { PDFDocument } = require('pdf-lib');
const pdfprint = require('./pdfprint');
const pageink = require('./pageink');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');

// خط عربي مضمّن جوه البرنامج (Cairo) — عشان البلوك يطلع بخط محترم على أي جهاز
const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
let fontCssCache = null;

// كود كل طالب ثابت، فصورته الـQR ثابتة كمان — بنعملها مرة واحدة وبنحفظها
// (توليد صورة QR مقاس 900px بيكلّف ~60 مللي في المرة، وده كان بيتكرر كل توليد)
const QR_CACHE_MAX = 800;
const QR_CACHE_MAX_BYTES = 4 * 1024 * 1024;
let qrCacheBytes = 0;
const qrCache = new Map();
function qrCachePut(key, url) {
  qrCache.set(key, url);
  qrCacheBytes += url.length;
  while (qrCache.size > QR_CACHE_MAX || qrCacheBytes > QR_CACHE_MAX_BYTES) {
    const oldest = qrCache.keys().next().value;
    const val = qrCache.get(oldest);
    qrCache.delete(oldest);
    qrCacheBytes -= (val ? val.length : 0);
  }
}

// صورة الـQR بنفس بكسلات مكتبة qrcode بالظبط، بس بتشفير PNG أخف بكثير:
// المكتبة بتجرّب 5 فلاتر على كل سطر وبضغط 9 → ~60 مللي للصورة الواحدة،
// وإحنا بنكتب صورة 1-بت رمادية (نفس البكسلات بالظبط) → ~5 مللي.
// لو أي حاجة غلطت بنرجع لطريقة المكتبة زي الأول.
let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function qrPng(code, width) {
  const qr = QRCode.create(String(code), { errorCorrectionLevel: 'M' });
  const size = qr.modules.size, mod = qr.modules.data;
  const scale = width / size;
  const symbolSize = Math.floor(size * scale);
  const rowBytes = Math.ceil(symbolSize / 8);
  const raw = Buffer.alloc((rowBytes + 1) * symbolSize, 0);   // كل صف: فلتر 0 + بكسلات
  for (let i = 0; i < symbolSize; i++) {
    const iSrc = Math.floor(i / scale);
    const off = i * (rowBytes + 1) + 1;
    for (let j = 0; j < symbolSize; j++) {
      const jSrc = Math.floor(j / scale);
      if (!mod[iSrc * size + jSrc]) raw[off + (j >> 3)] |= 1 << (7 - (j & 7));   // فاتح = 1
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(symbolSize, 0);
  ihdr.writeUInt32BE(symbolSize, 4);
  ihdr[8] = 1; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;          // 1-bit رمادي
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

async function qrDataUrl(code) {
  const key = String(code);
  if (qrCache.has(key)) {
    const hit = qrCache.get(key);
    qrCache.delete(key); qrCache.set(key, hit);
    return hit;
  }
  let url;
  // بند 2.19.15: 900 بكسل لكود 30 مم = 690dpi، أكتر بكتير من اللازم، وChrome
  // بيحوّلها RGB جوه الـPDF فبتاخد ~17 كيلو للكود الواحد. 400 بكسل (340dpi)
  // زيادة عن احتياج الطباعة والمسح، والصورة بتصغر معاها.
  try { url = 'data:image/png;base64,' + qrPng(key, 400).toString('base64'); }
  catch (e) { url = await QRCode.toDataURL(key, { errorCorrectionLevel: 'M', margin: 0, width: 400 }); }
  qrCachePut(key, url);
  return url;
}

// ملف البلوكات (صفحة لكل طالب) بيتطبع من المتصفح مرة واحدة لكل قايمة طلاب.
// لو المستخدم داس «معاينة» وبعدها «توليد» بنفس القايمة، أو جرّب تاني بعد خطأ،
// بنعيد استخدام نفس الملف بدل ما نشغّل المتصفح من الأول.
const BLOCKS_CACHE_MAX = 2;
const BLOCKS_CACHE_MAX_BYTES = 16 * 1024 * 1024;
let blocksCacheBytes = 0;
const blocksCache = new Map();
function blocksCachePut(key, bytes) {
  blocksCache.set(key, bytes);
  blocksCacheBytes += bytes.length;
  while (blocksCache.size > BLOCKS_CACHE_MAX || blocksCacheBytes > BLOCKS_CACHE_MAX_BYTES) {
    const oldest = blocksCache.keys().next().value;
    const val = blocksCache.get(oldest);
    blocksCache.delete(oldest);
    blocksCacheBytes -= (val ? val.length : 0);
  }
}
function blocksKey(list, qrMm, compact) {
  const h = crypto.createHash('sha1');
  h.update(String(qrMm) + '|' + (compact ? 'c' : 'n') + '|');
  for (const s of list) h.update(String(s.code) + '\u0001' + String(s.name || '') + '\u0002');
  return h.digest('hex');
}
async function blocksPdfFor(list, qrMm, compact) {
  const key = blocksKey(list, qrMm, compact);
  let bytes = blocksCache.get(key) || null;
  if (bytes) {
    blocksCache.delete(key); blocksCache.set(key, bytes);
  } else {
    const html = await buildBlockHtml(list, qrMm, compact);
    bytes = await pdfprint.htmlToPdf(html);
    if (!bytes) throw new Error(NO_BROWSER);
    blocksCachePut(key, bytes);
  }
  const doc = await PDFDocument.load(bytes);
  if (doc.getPageCount() !== list.length) throw new Error('مش عارف أجهّز البلوكات صح (' + doc.getPageCount() + ' من ' + list.length + ') — جرّب تاني');
  return doc;
}
function arabicFontCss() {
  if (fontCssCache !== null) return fontCssCache;
  try {
    const reg = fs.readFileSync(path.join(FONT_DIR, 'Cairo-400.ttf')).toString('base64');
    const bold = fs.readFileSync(path.join(FONT_DIR, 'Cairo-700.ttf')).toString('base64');
    fontCssCache = `
  @font-face { font-family: 'ZakaArabic'; font-weight: 400; font-style: normal;
    src: url(data:font/ttf;base64,${reg}) format('truetype'); }
  @font-face { font-family: 'ZakaArabic'; font-weight: 700 900; font-style: normal;
    src: url(data:font/ttf;base64,${bold}) format('truetype'); }`;
  } catch (e) {
    fontCssCache = '';   // لو الخط مش موجود بنرجع لخط النظام
  }
  return fontCssCache;
}

// رسالة عربية واضحة بدل أي خطأ إنجليزي لو Chrome/Edge مش موجود
const NO_BROWSER = 'عشان البرنامج يجهّز بلوك الاسم والكود، محتاج متصفح Chrome أو Edge على الجهاز (بيستخدمه في الطباعة الداخلية).\n' +
  'الحل: نزّل Google Chrome (مجاني) من google.com/chrome، أو استخدم Microsoft Edge الموجود أصلًا في ويندوز 10/11.\n' +
  'ولو المتصفح موجود وبرضه بيقول كده: اقفل البرنامج وافتحه تاني.';

// بند 2.17.4: البلوك على أول صفحة بس — أي محاولة لصفحة تانية بترفض برسالة عربية
const PAGE_1_ONLY = 'البلوك بيتحط على أول صفحة بس. مفيش أي إعداد بيحطّه على صفحة تانية — لو أول صفحة مليانة حدّد المكان بنفسك على نفس الصفحة.';

const MM = 72 / 25.4;              // مم → نقطة
const QR_MM = 30;                  // مقاس الكود نفسه (الوحدات السوداء)
const QR_MIN_MM = 25;              // أقل مقاس لو الصفحة زنقة
const QUIET_MM = 3;                // هامش أبيض حوالين الكود

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function blockSize(qrMm, compact) {
  const qrBox = qrMm + 2 * QUIET_MM;          // صندوق الكود بالهامش
  // الوضع المختصر (بند 2.17.4): الكود بس من غير اسم ولا صف — مساحة أصغر بكتير
  if (compact) {
    // الوضع المختصر: الكود فوق والكود النصي تحته — أضيق شكل ممكن يدخل أي ركن
    return { wMm: qrBox + 2, hMm: qrBox + 9, qrBox };
  }
  const textMm = 42;                          // عمود النص
  const wMm = qrBox + textMm + 4;             // + مسافة بينهم
  const hMm = qrBox + 2;
  return { wMm, hMm, qrBox };
}

// صفحة HTML لكل طالب بمقاس البلوك بالظبط — عشان العربي يتشكّل صح
async function buildBlockHtml(students, qrMm, compact) {
  const { wMm, hMm, qrBox } = blockSize(qrMm, compact);
  const pages = [];
  for (const s of students) {
    const url = await qrDataUrl(s.code);
    const cls = [s.grade, s.group].filter(Boolean).join(' / ');
    const nm = String(s.name || '');
    const nmMm = nm.length <= 14 ? 7.0 : (nm.length <= 22 ? 6.2 : (nm.length <= 30 ? 5.4 : 4.8));
    pages.push(compact
      ? `<div class="blk compact" style="flex-direction:column;align-items:center;justify-content:flex-start;gap:0;padding:0.6mm;height:${(hMm - 0.8).toFixed(2)}mm;overflow:hidden">
      <div class="qr" style="width:${qrBox}mm;height:${qrBox}mm"><img src="${url}" alt=""></div>
      <div class="cd" style="font-size:4mm;font-weight:700;text-align:center;margin-top:0.6mm">كود: <b>${esc(s.code)}</b></div>
    </div>`
      : `<div class="blk">
      <div class="qr"><img src="${url}" alt=""></div>
      <div class="txt">
        <div class="nm" style="font-size:${nmMm}mm">${esc(nm)}</div>
        <div class="cd">كود: <b>${esc(s.code)}</b></div>
        ${cls ? `<div class="cls">${esc(cls)}</div>` : ''}
        <div class="warn">تأكد أن النسخة باسمك قبل أن تبدأ.</div>
      </div>
    </div>`);
  }
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>بلوكات</title>
<style>${arabicFontCss()}
  @page { size: ${wMm}mm ${hMm}mm; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'ZakaArabic', "Segoe UI", Tahoma, Arial, sans-serif; background: #fff; }
  .blk { width: ${wMm}mm; height: ${hMm}mm; display: flex; align-items: center; gap: 3mm;
         padding: 1mm; page-break-after: always; break-after: page; background: #fff; }
  .qr { width: ${qrBox}mm; height: ${qrBox}mm; background: #fff; padding: ${QUIET_MM}mm; flex: 0 0 auto; }
  .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
  .txt { flex: 1 1 auto; min-width: 0; text-align: right; }
  .nm { font-weight: 800; line-height: 1.1; margin-bottom: 0.8mm; }
  .cd { font-size: 4.6mm; font-weight: 700; }
  .cls { font-size: 3.6mm; color: #333; }
  .warn { font-size: 2.7mm; color: #444; margin-top: 0.8mm; line-height: 1.25; }
</style></head><body>${pages.join('')}</body></html>`;
}

async function loadExam(bytes) {
  try {
    return await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/encrypt/i.test(msg)) throw new Error('الملف محمي بكلمة مرور — شيل الحماية من برنامج الـPDF وارفع تاني');
    if (/header|parse|Invalid|Expected/i.test(msg)) throw new Error('الملف تالف أو مش PDF سليم — افتحه على جهازك الأول واتأكد إنه شغال');
    throw new Error('مش عارف أقرا ملف الامتحان: ' + msg);
  }
}

// examBytes + طلاب → PDF واحد، صفحة لكل صفحة امتحان، والبلوك على أول صفحة بس
// بند 2.17.4: تخطيط المكان بس (من غير توليد PDF) — عشان نعرض المعاينة قبل التوليد
async function planSpot(examBytes, opts) {
  const o = Object.assign({ qrMm: QR_MM }, opts || {});
  const exam = await loadExam(examBytes);
  const srcPages = exam.getPages();
  if (!srcPages.length) throw new Error('ملف الامتحان مفيهوش صفحات');
  const attempts = [
    { qrMm: o.qrMm, compact: false },
    { qrMm: Math.min(o.qrMm, QR_MIN_MM), compact: false },
    { qrMm: Math.min(o.qrMm, QR_MIN_MM), compact: true }
  ];
  let last = null;
  for (const att of attempts) {
    const { wMm, hMm } = blockSize(att.qrMm, att.compact);
    const blockW = wMm * MM, blockH = hMm * MM;
    let s0 = pageink.findFreeSpot(srcPages[0], blockW, blockH, { margin: 3 });
    if (!s0.ok || s0.needsCheck) {
      try {
        const byPix = await pageink.imageFreeSpot(srcPages[0], blockW, blockH, { margin: 3 });
        if (byPix && byPix.ok) s0 = byPix;
      } catch (e) {}
    }
    last = { spot: s0, qrMm: att.qrMm, compact: att.compact, blockMm: { w: Math.round(wMm * 10) / 10, h: Math.round(hMm * 10) / 10 } };
    if (s0.ok) return last;
  }
  return last;
}

async function buildExamCopies(examBytes, students, opts) {
  const o = Object.assign({ qrMm: QR_MM, onProgress: null }, opts || {});
  const list = (students || []).filter(s => s && s.code);
  if (!list.length) throw new Error('مفيش طلاب مختارين');

  const exam = await loadExam(examBytes);
  const srcPages = exam.getPages();
  if (!srcPages.length) throw new Error('ملف الامتحان مفيهوش صفحات');

  // 0) بند 2.17.3: لو المستخدم حدد مكان بنفسه (بالماوس أو الإحداثيات) — بنستخدمه فورًا
  const manualPick = o.placements && (o.placements[list[0].code] || o.placements['*']);
  if (manualPick && manualPick.page != null && Number(manualPick.page) > 1) {
    const errP = new Error(PAGE_1_ONLY);
    errP.needsManual = true;
    throw errP;
  }
  if (manualPick && isFinite(manualPick.x) && isFinite(manualPick.y)) {
    const docM = await blocksPdfFor(list, o.qrMm, !!o.compact);
    return finishCopies(exam, list, o, { blocksPdf: docM, qrMm: o.qrMm, compact: !!o.compact, spot: { x: Number(manualPick.x), y: Number(manualPick.y), where: 'المكان اللي حددته' } });
  }

  // 1) نجيب بلوك لكل طالب (بمقاس 30 مم، ولو مفيش مكان نجرب 25 مم)
  // بند 2.17.4 (تدرّج أحمد): 30 مم عادي → 25 مم عادي → 25 مم مختصر (كود بس) → بعدها تحديد يدوي
  const attempts = [
    { qrMm: o.qrMm, compact: false },
    { qrMm: Math.min(o.qrMm, QR_MIN_MM), compact: false },
    { qrMm: Math.min(o.qrMm, QR_MIN_MM), compact: true }
  ];
  let blocksPdf = null;
  let usedQrMm = o.qrMm;
  let usedCompact = false;
  let spot = null;
  let pixelErr = '';
  for (const att of attempts) {
    const qrMm = att.qrMm;
    const { wMm, hMm } = blockSize(qrMm, att.compact);
    const blockW = wMm * MM, blockH = hMm * MM;
    let s0 = pageink.findFreeSpot(srcPages[0], blockW, blockH, { margin: 3 });
    // بند 2.17.4: لو الصفحة صورة ممسوحة (أو البحث المتجهي مالقاش مكان)
    // بنحلّل بكسل الصورة نفسها قبل ما نطلب من المستخدم يحدد بنفسه
    if (!s0.ok || s0.needsCheck) {
      try {
        const byPix = await pageink.imageFreeSpot(srcPages[0], blockW, blockH, { margin: 3 });
        if (byPix && byPix.ok) s0 = byPix;
        else if (byPix && byPix.error) {
          pixelErr = byPix.error;
          // لو مفيش مكان فاضي في الصورة، بنكمّل بالركن + تحذير فيه أرقام الهوامش
          if (s0 && s0.needsCheck) s0 = Object.assign({}, s0, { warning: byPix.error });
        }
      } catch (e) { /* نكمّل بالنتيجة الأصلية */ }
    }
    if (!s0.ok) continue;
    const doc = await blocksPdfFor(list, qrMm, !!att.compact);
    blocksPdf = doc;
    usedQrMm = qrMm;
    usedCompact = !!att.compact;
    spot = s0;
    break;
  }
  if (!blocksPdf) {
    if (pixelErr) {
      const errPix = new Error(pixelErr);
      errPix.needsManual = true;
      throw errPix;
    }
    // لو المستخدم حدد مكان بنفسه، بنستخدمه بدل البحث التلقائي
    const manual = o.placements && (o.placements[list[0].code] || o.placements['*']);
    if (manual && isFinite(manual.x) && isFinite(manual.y)) {
      const { wMm } = blockSize(o.qrMm);
      blocksPdf = await blocksPdfFor(list, o.qrMm, false);
      usedQrMm = o.qrMm;
      spot = { x: Number(manual.x), y: Number(manual.y), where: 'المكان اللي حددته' };
    } else {
      const err = new Error('الصفحة الأولى مليانة — مفيش مكان فاضي للبلوك من غير ما نغطي حاجة.\nحدّد مكان البلوك بنفسك على أول صفحة (زرار «🎯 حدّد مكان البلوك بنفسك») — البرنامج مابيحطّش البلوك على صفحة تانية أبدًا.');
      err.needsManual = true;
      throw err;
    }
  }

  return finishCopies(exam, list, o, { blocksPdf, qrMm: usedQrMm, compact: usedCompact, spot });
}

// 2) نبني الناتج: الصفحات زي ما هي بالحرف + البلوك فوق أول صفحة
async function finishCopies(exam, list, o, built) {
  const blocksPdf = built.blocksPdf;
  const usedQrMm = built.qrMm;
  const usedCompact = !!built.compact;
  const spot = built.spot;
  const srcPages = exam.getPages();
  const out = await PDFDocument.create();
  // بند 2.19.15: نداء واحد embedPages بدل embedPage لكل صفحة. كل نداء embedPage
  // بيعمل PDFObjectCopier جديد من غير كاش مشترك، فلما صفحات المصدر بتشارك نفس
  // Resources كل الموارد بتتنسخ مع كل صفحة — الصور كانت بتتحفظ مرتين بالبايت.
  const embeds = await out.embedPages(srcPages, { objectsPerTick: 500 });
  const blockPages = blocksPdf.getPages();
  // بلوك كل طالب بيتحوّل لصفحة مدمجة مرة واحدة (مش لكل طالب في كل نسخة)
  const blockEmbeds = await out.embedPages(blockPages, { objectsPerTick: 500 });
  const { wMm, hMm } = blockSize(usedQrMm, usedCompact);
  const blockW = wMm * MM, blockH = hMm * MM;

  for (let idx = 0; idx < list.length; idx++) {
    for (let i = 0; i < srcPages.length; i++) {
      const sp = srcPages[i];
      const w = sp.getWidth(), h = sp.getHeight();
      const pg = out.addPage([w, h]);
      pg.drawPage(embeds[i], { x: 0, y: 0, width: w, height: h });
      if (i === 0) {
        const bEmbed = blockEmbeds[idx];
        const manual = (o.placements && o.placements[list[idx].code]) || null;
        const x = manual && isFinite(manual.x) ? manual.x : spot.x;
        const y = manual && isFinite(manual.y) ? manual.y : spot.y;
        pg.drawPage(bEmbed, { x, y, width: blockW, height: blockH });
      }
    }
    if (typeof o.onProgress === 'function') o.onProgress(idx + 1, list.length, list[idx]);
  }

  // objectsPerTick أعلى: عدد أقل من مرات «استنى دورة»، وده بيفرق جدًا على ويندوز
  const bytes = await out.save({ objectsPerTick: 500 });
  return {
    bytes,
    students: list.map(s => ({ code: s.code, name: s.name || '' })),
    pages: out.getPageCount(),
    perStudent: srcPages.length,
    qrMm: usedQrMm,
    compact: usedCompact,
    blockMm: { w: Math.round(wMm * 10) / 10, h: Math.round(hMm * 10) / 10 },
    spot: { x: Math.round(spot.x), y: Math.round(spot.y), where: spot.where, warning: spot.warning || '', needsCheck: !!spot.needsCheck }
  };
}

function fileNameFor(grade, group, count) {
  const g = String(grade || 'كل-الصفوف').replace(/[\\/:*?"<>|]+/g, '-').trim();
  const gr = String(group || 'كل-المجموعات').replace(/[\\/:*?"<>|]+/g, '-').trim();
  return 'امتحان-' + g + '-' + gr + '-' + count + 'طالب.pdf';
}

module.exports = { PAGE_1_ONLY, NO_BROWSER, planSpot, buildExamCopies, buildBlockHtml, fileNameFor, blockSize, QR_MM, QR_MIN_MM, QUIET_MM, MM };

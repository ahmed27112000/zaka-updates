// تقرير PDF — نفس بيانات تقرير Excel بالحرف، بس للطبع والمشاركة.
// أوفلاين بالكامل: pdfkit + خط Amiri المرفق مع البرنامج (app\assets)، مفيش أي خدمة
// خارجية ومفيش Chrome.
//
// عن العربي: pdfkit مابيعملش تشكيل حروف ولا ترتيب RTL (نفس اللي في labels.js).
// فبنشكّل كل كلمة لوحدها بـarabic-reshaper وبنعكس ترتيب الكلمات، والأرقام بتفضل
// زي ما هي (الرقم الواحد مش بيتأثر بالعكس).
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const reshaper = require('arabic-reshaper');
const store = require('./store');
const { collectReport } = require('./report');
const { todayKey } = require('./engine');

const FONT = path.join(__dirname, '..', 'assets', 'Amiri-Regular.ttf');
const FONT_BOLD = path.join(__dirname, '..', 'assets', 'Amiri-Bold.ttf');
const MARKS = /[\u064B-\u0652\u0670\u0653-\u0655\u0640]/g;

const A4 = { w: 841.89, h: 595.28 };      // A4 عرضي (landscape) — الجداول أعرض وأقرأ
const M = 26;                              // هامش الصفحة
const HEAD_H = 58;                         // مساحة الهيدر في أول كل صفحة
const FOOT_H = 26;                         // مساحة الفوتر
const ROW_H = 19;                          // ارتفاع الصف
const HEAD_ROW_H = 22;
const FONT_SIZE = 8;

function shapeWord(w) {
  try { return reshaper.convertArabic(String(w).replace(MARKS, '')); }
  catch (e) { return String(w); }
}

// نص جاهز للرسم: كل كلمة متشكّلة، والكلمات بترتيب معكوس (الرسم LTR)
function shapeLine(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  return t.split(/\s+/).map(shapeWord).reverse().join(' ');
}

function fmtDate(ts) {
  try {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    // بند 2.19.22: أرقام إنجليزية + ص/م، والأرقام مفصولة بمسافة عن الحرف العربي.
    // pdfkit بيعكس ترتيب أي أرقام ملزوقة بحرف عربي في نفس الكلمة، فكان التاريخ
    // بيطلع مقلوب (71/21/6202). الأرقام لوحدها في كلمة = بتترسم صح.
    const h = d.getHours();
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear() +
      ' ' + p(h12) + ':' + p(d.getMinutes()) + ' ' + (h < 12 ? 'ص' : 'م');
  } catch (e) { return ''; }
}

// أرقام عربية (٠١٢...) → إنجليزية، عشان الشكل يبقى موحّد في الملف كله
function toLatinDigits(s) {
  return String(s == null ? '' : s).replace(/[\u0660-\u0669]/g, ch => String(ch.charCodeAt(0) - 0x0660));
}

// خلية تاريخ/وقت؟ (أرقام وفواصل ومسافات، وممكن ص/م في الآخر)
function isDateLike(t) {
  const x = toLatinDigits(String(t || '')).replace(/[\u200e\u200f\u061c]/g, '').trim();
  // الفاصلة العربية (،) بتيجي جوه تاريخ toLocaleString — بنقبلها كجزء من الخلية
  return /^[0-9\/:.,\u060c\-\s]+(?:ص|م)?$/.test(x) && /[0-9]/.test(x) && /[\/:]/.test(x);
}

// عمود: عنوان + وزن العرض + دالة استخراج القيمة من الصف
function cols(list) { return list; }

function cellText(v) {
  if (v === null || v === undefined) return '';
  return String(v);
}

// تواريخ Excel بتيجي بالعربي "17/12/2026، 1:39 ص" — فيها مسافات وفاصلة، وترتيب
// الكلمات في السطر العربي بيفرّقها. بنلزّقها كوحدة واحدة للعرض في الـPDF بس
// (نفس القيمة، شكل أوضح).
function pdfText(v) {
  // علامات الاتجاه الخفية (RLM/LRM) بتيجي جوه نص toLocaleString وبتلخبط القياس
  const raw = cellText(v).replace(/[\u200e\u200f\u061c\u202a-\u202e]/g, '').trim();
  if (!raw) return '';
  if (isDateLike(raw)) return toLatinDigits(raw).replace(/[،,]/g, ' ').replace(/\s+/g, ' ').trim();
  return toLatinDigits(raw);
}

// رسم خانة: بنرسم الكلمة كلمة (بمسافة محسوبة) بدل ما نرسم النص كوحدة واحدة.
// pdfkit لما بيرسم نص واحد بـlineBreak:false بيسيب الكلمات ملزوقة في بعض، لأن
// مسافة الخط مش بتترسم في الـrun الواحد. كلمة كلمة = مسافات مضمونة + قص مضبوط.
// عرض المسافة بيتقاس من الخط نفسه (وبيتكبر مع حجم الخط) — مسافة ثابتة صغيرة
// كانت بتخلي الكلمات تلزق في العناوين الكبيرة.
function wordGap(doc) {
  try {
    const g = doc.widthOfString('a b') - doc.widthOfString('ab');
    if (g > 0.5) return g;
  } catch (e) {}
  return Math.max(1.8, doc._fontSize ? doc._fontSize * 0.3 : 2.2);
}

function cellWords(doc, text, width) {
  const words = shapeLine(text).split(' ').filter(Boolean);
  if (!words.length) return [];
  const gap = wordGap(doc);
  const measure = (list) => list.reduce((a, w) => a + doc.widthOfString(w), 0) + gap * Math.max(0, list.length - 1);
  let list = words;
  if (measure(list) > width) {
    list = words.slice();
    while (list.length > 1 && measure(list.concat('…')) > width) list.pop();
    if (measure(list) > width) list = list.slice(0, 1);
    list = list.concat('…');
  }
  return list;
}

// رسم نص كامل (هيدر/عنوان/فوتر) كلمة كلمة — نفس سبب drawCell
function drawWords(doc, text, x, y, width, align) {
  drawCell(doc, text, x, y, width, align || 'right');
}

function drawCell(doc, text, x, y, width, align) {
  // بند 2.19.22 (بعد مراجعة أحمد): التاريخ/الوقت بيتقسم لكلمات (تاريخ، وقت، ص/م)
  // وكل كلمة بتترسم لوحدها. رسمهم كوحدة واحدة كان بيخلي مكتبة الخط تعيد ترتيب
  // مجموعات الأرقام (1:24:10 تطلع 12:14:10)، لأن الخانة فيها حرف عربي (ص/م).
  // كلمة كلمة = كل رقم في مكانه.
  const list = cellWords(doc, text, width);
  if (!list.length) return;
  const gap = wordGap(doc);
  const wsum = list.reduce((a, w) => a + doc.widthOfString(w), 0) + gap * Math.max(0, list.length - 1);
  let cx = align === 'center' ? x + (width - wsum) / 2 : (align === 'left' ? x : x + width - wsum);
  for (const w of list) {
    doc.text(w, cx, y, { lineBreak: false });
    cx += doc.widthOfString(w) + gap;
  }
}

function buildReportPdf(opts) {
  const o = opts || {};
  const data = collectReport({ name: o.name });
  const meta = data.meta || {};
  const out = path.join(store.dataDir('exports'),
    `تقرير-${todayKey()}-${Date.now()}.pdf`);

  const doc = new PDFDocument({
    size: [A4.w, A4.h],
    margin: 0,
    bufferPages: true,
    info: {
      Title: 'تقرير إرسال الشيتات',
      Author: 'Zaka School Sender',
      Subject: meta.examName || ''
    }
  });
  const stream = fs.createWriteStream(out);
  doc.pipe(stream);
  doc.registerFont('ar', FONT);
  doc.registerFont('arb', fs.existsSync(FONT_BOLD) ? FONT_BOLD : FONT);
  doc.font('ar');

  const usableW = A4.w - M * 2;
  const title = 'تقرير إرسال الشيتات';
  const dateLine = 'التاريخ: ' + fmtDate(meta.generatedAt);
  const examLine = meta.examName ? 'الامتحان: ' + meta.examName : '';

  // ---------- هيدر كل صفحة ----------
  function drawHeader(pageNo) {
    doc.rect(0, 0, A4.w, HEAD_H).fill('#f1f5f9');
    doc.fillColor('#0f172a').font('arb').fontSize(15);
    drawWords(doc, title, M, 12, usableW, 'center');
    doc.font('ar').fontSize(9).fillColor('#334155');
    const right = dateLine + (examLine ? '   ·   ' + examLine : '');
    drawWords(doc, right, M, 34, usableW, 'center');
    doc.moveTo(M, HEAD_H).lineTo(A4.w - M, HEAD_H).lineWidth(0.8).strokeColor('#cbd5e1').stroke();
    doc.fillColor('#0f172a');
  }

  function drawFooter(pageNo, total) {
    const y = A4.h - FOOT_H + 6;
    doc.moveTo(M, y - 4).lineTo(A4.w - M, y - 4).lineWidth(0.6).strokeColor('#cbd5e1').stroke();
    doc.font('ar').fontSize(8).fillColor('#475569');
    drawWords(doc, 'صفحة ' + pageNo + ' من ' + total, M, y, usableW, 'center');
    drawWords(doc, 'برنامج إرسال الشيتات', M, y, usableW, 'right');
    doc.fillColor('#0f172a');
  }

  doc.on('pageAdded', () => { drawHeader(doc.bufferedPageRange().count); });
  drawHeader(1);          // أول صفحة بتتعمل مع الـdocument، مش بـaddPage

  let y = HEAD_H + 14;

  function newPage() {
    doc.addPage();
    y = HEAD_H + 14;
  }

  function ensure(h) {
    if (y + h > A4.h - FOOT_H - 8) newPage();
  }

  // ---------- عنوان قسم ----------
  function section(titleText, sub) {
    ensure(30);
    doc.font('arb').fontSize(11.5).fillColor('#0f172a');
    drawWords(doc, titleText, M, y, usableW, 'right');
    y += 17;
    if (sub) {
      doc.font('ar').fontSize(8).fillColor('#64748b');
      drawWords(doc, sub, M, y, usableW, 'right');
      y += 12;
    }
    doc.fillColor('#0f172a');
    y += 3;
  }

  // ---------- جدول ----------
  // الأعمدة بتترسم من اليمين للشمال (RTL). الصف بيتحسب لوحده: لو مفيش مكان
  // بيتنقل لصفحة جديدة قبل ما يترسم — فمفيش صف بيتقطع بين صفحتين.
  function table(columns, rows, emptyText) {
    const totalW = columns.reduce((a, c) => a + c.w, 0);
    const scale = usableW / totalW;
    const widths = columns.map(c => c.w * scale);

    function drawHeadRow() {
      ensure(HEAD_ROW_H + ROW_H);
      const hy = y;
      doc.rect(M, hy, usableW, HEAD_ROW_H).fill('#e2e8f0');
      let x = A4.w - M;
      doc.font('arb').fontSize(8).fillColor('#0f172a');
      for (let i = 0; i < columns.length; i++) {
        x -= widths[i];
        drawCell(doc, columns[i].title, x + 3, hy + 6.5, widths[i] - 6, 'center');
      }
      y = hy + HEAD_ROW_H;
      doc.fillColor('#0f172a');
    }

    drawHeadRow();

    if (!rows.length) {
      ensure(ROW_H);
      doc.font('ar').fontSize(8.5).fillColor('#64748b');
      drawWords(doc, emptyText || '—', M, y + 5, usableW, 'center');
      y += ROW_H;
      doc.fillColor('#0f172a');
      return;
    }

    for (let r = 0; r < rows.length; r++) {
      if (y + ROW_H > A4.h - FOOT_H - 8) {
        newPage();
        drawHeadRow();
      }
      const ry = y;
      if (r % 2 === 1) doc.rect(M, ry, usableW, ROW_H).fill('#f8fafc');
      let x = A4.w - M;
      doc.font('ar').fontSize(FONT_SIZE).fillColor('#0f172a');
      for (let i = 0; i < columns.length; i++) {
        x -= widths[i];
        const txt = pdfText(columns[i].get(rows[r]));
        drawCell(doc, txt, x + 3, ry + 5.5, widths[i] - 6, columns[i].align || 'right');
      }
      y = ry + ROW_H;
    }
    doc.moveTo(M, y).lineTo(A4.w - M, y).lineWidth(0.6).strokeColor('#cbd5e1').stroke();
    y += 12;
  }

  // ---------- المحتوى ----------
  const s1 = data.sheet1 || [];
  const s2 = data.sheet2 || [];
  const s3 = data.sheet3 || [];
  const s4 = data.sheet4 || [];

  // ملخص سريع (من نفس صفوف شيت الملخص — نفس أرقام Excel بالحرف)
  const sum = (key) => s2.reduce((a, r) => a + (Number(r[key]) || 0), 0);

  section('ملخص سريع', 'نفس أرقام شيت «ملخص الأرقام» في Excel');
  table(cols([
    { title: 'البيان', w: 150, get: r => r.k },
    { title: 'العدد', w: 70, get: r => r.v, align: 'center' }
  ]), [
    { k: 'عدد الطلاب', v: s1.length },
    { k: 'عدد أولياء الأمور', v: sum('عدد أولياء الأمور') },
    { k: 'تم إرسالهم', v: sum('تم إرسالهم') },
    { k: 'الباقي', v: sum('الباقي') },
    { k: 'ردوا', v: sum('ردوا') },
    { k: 'مردش (مستثني)', v: sum('مردش (مستثني)') },
    { k: 'رسايل النهاردة', v: sum('رسايل النهاردة') },
    { k: 'حالات فشل', v: s3.length },
    { k: 'أولياء أمور ردوا (تفصيل)', v: s4.length }
  ], 'مفيش بيانات');

  section('الطلاب', 'شيت الطلاب — ' + s1.length + ' طالب');
  table(cols([
    { title: 'الكود', w: 44, get: r => r['كود الطالب'], align: 'center' },
    { title: 'اسم الطالب', w: 128, get: r => r['اسم الطالب'] },
    { title: 'الصف', w: 42, get: r => r['الصف'], align: 'center' },
    { title: 'المجموعة', w: 54, get: r => r['المجموعة'], align: 'center' },
    { title: 'رقم ولي الأمر', w: 92, get: r => r['رقم ولي الأمر'], align: 'center' },
    { title: 'رقم الإرسال', w: 82, get: r => r['رقم الإرسال'], align: 'center' },
    { title: 'الحالة', w: 92, get: r => r['الحالة'] },
    { title: 'حالة الطالب', w: 82, get: r => r['حالة الطالب'] },
    { title: 'رد؟', w: 38, get: r => r['رد؟'], align: 'center' },
    { title: 'عدد الردود', w: 50, get: r => r['عدد الردود'], align: 'center' },
    { title: 'أكواد ناقصة', w: 78, get: r => r['أكواد ناقصة'] }
  ]), s1, 'مفيش طلاب مستوردين');

  section('ملخص الأرقام', 'لكل رقم إرسال');
  table(cols([
    { title: 'الرقم', w: 140, get: r => r['الرقم'] },
    { title: 'عدد أولياء الأمور', w: 96, get: r => r['عدد أولياء الأمور'], align: 'center' },
    { title: 'تم إرسالهم', w: 84, get: r => r['تم إرسالهم'], align: 'center' },
    { title: 'الباقي', w: 70, get: r => r['الباقي'], align: 'center' },
    { title: 'ردوا', w: 70, get: r => r['ردوا'], align: 'center' },
    { title: 'مردش (مستثني)', w: 92, get: r => r['مردش (مستثني)'], align: 'center' },
    { title: 'رسايل النهاردة', w: 92, get: r => r['رسايل النهاردة'], align: 'center' }
  ]), s2, 'مفيش أرقام إرسال متسجلة');

  section('الفشل', 'الرسايل اللي فشلت — ' + s3.length);
  table(cols([
    { title: 'رقم ولي الأمر', w: 110, get: r => r['رقم ولي الأمر'], align: 'center' },
    { title: 'الكود', w: 90, get: r => r['الكود'], align: 'center' },
    { title: 'الخطأ', w: 330, get: r => r['الخطأ'] },
    { title: 'التاريخ', w: 120, get: r => r['التاريخ'], align: 'center' }
  ]), s3, 'مفيش فشل');

  section('الردود', 'أولياء أمور ردوا — ' + s4.length);
  table(cols([
    { title: 'رقم ولي الأمر', w: 100, get: r => r['رقم ولي الأمر'], align: 'center' },
    { title: 'الطلاب', w: 150, get: r => r['الطلاب'] },
    { title: 'رقم الإرسال', w: 80, get: r => r['رقم الإرسال'], align: 'center' },
    { title: 'عدد الردود', w: 60, get: r => r['عدد الردود'], align: 'center' },
    { title: 'أول رد', w: 105, get: r => r['أول رد'], align: 'center' },
    { title: 'آخر رد', w: 105, get: r => r['آخر رد'], align: 'center' },
    { title: 'آخر نص', w: 150, get: r => r['آخر نص'] }
  ]), s4, 'مفيش ردود لسه');

  // ---------- الفوتر بأرقام الصفحات ----------
  const range = doc.bufferedPageRange();
  const total = range.count;
  for (let i = 0; i < total; i++) {
    doc.switchToPage(range.start + i);
    drawFooter(i + 1, total);
  }

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve({ file: out, pages: total, bytes: fs.statSync(out).size }));
    stream.on('error', reject);
    doc.on('error', reject);
  });
}

module.exports = { buildReportPdf, shapeLine };

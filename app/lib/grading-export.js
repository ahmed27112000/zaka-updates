// كشف الدرجات النهائي: Excel + PDF. أوفلاين بالكامل (xlsx وpdfkit مع خط Cairo المرفق).
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const PDFDocument = require('pdfkit');
const reshaper = require('arabic-reshaper');
const G = require('./grading');
const store = require('./store');

const FONT = path.join(__dirname, '..', 'assets', 'fonts', 'Cairo-400.ttf');
const FONT_BOLD = path.join(__dirname, '..', 'assets', 'fonts', 'Cairo-700.ttf');
const MARKS = /[\u064B-\u0652\u0670\u0653-\u0655\u0640]/g;

function outDir() { return store.dataDir('exports'); }

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function pct(total, max) {
  if (!max) return 0;
  return Math.round((Number(total) / Number(max)) * 1000) / 10;
}

// الحالة بالعربي — اللي بتظهر في الكشف
function stateLabel(st) {
  if (!st.result) {
    if (!(st.pages || []).length) return 'مفيش أوراق';
    return st.status === 'package' ? 'مستني التصحيح' : 'جاهز للتصحيح';
  }
  return st.result.warnings && st.result.warnings.length ? 'مصحح — محتاج مراجعة' : 'مصحح';
}

function rowsOf(s) {
  return s.students.map(st => {
    const r = st.result || {};
    return {
      code: st.code,
      name: st.name,
      grade: st.grade,
      group: st.group,
      total: r.total === undefined ? '' : G.round2(r.total),
      max: r.max === undefined ? G.totalMax(s) : G.round2(r.max),
      percent: r.total === undefined ? '' : pct(r.total, r.max),
      state: stateLabel(st),
      warnings: r.warnings ? r.warnings.join(' · ') : '',
      perQ: r.perQ || null
    };
  });
}

// ---------- Excel ----------
function buildExcel(id) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const rows = rowsOf(s);
  const wb = XLSX.utils.book_new();

  const head = [['امتحان: ' + s.title], ['الصف: ' + (s.grade || '—') + (s.group ? ' / ' + s.group : '')], ['الدرجة النهائية: ' + G.totalMax(s)], []];
  const sheet = head.concat([
    ['كود الطالب', 'اسم الطالب', 'الصف', 'المجموعة', 'الدرجة', 'من', 'النسبة %', 'الحالة', 'ملاحظات']
  ]).concat(rows.map(r => [r.code, r.name, r.grade, r.group, r.total, r.max, r.percent, r.state, r.warnings]));
  const ws = XLSX.utils.aoa_to_sheet(sheet);
  ws['!cols'] = [{ wch: 12 }, { wch: 26 }, { wch: 16 }, { wch: 14 }, { wch: 8 }, { wch: 8 }, { wch: 10 }, { wch: 18 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, ws, 'الكشف');

  // تفصيل كل سؤال — صف للأسئلة وصف للدرجة القصوى
  const qHead = ['كود الطالب', 'اسم الطالب'].concat(s.questions.map(q => 'س' + q.no));
  const qMax = ['', 'الدرجة القصوى'].concat(s.questions.map(q => G.round2(q.mark)));
  const qRows = rows.map(r => [r.code, r.name].concat(s.questions.map(q => {
    const x = r.perQ && r.perQ[String(q.no)];
    return x ? G.round2(x.score) : '';
  })));
  const ws2 = XLSX.utils.aoa_to_sheet([qMax, qHead].concat(qRows));
  ws2['!cols'] = [{ wch: 12 }, { wch: 26 }].concat(s.questions.map(() => ({ wch: 6 })));
  XLSX.utils.book_append_sheet(wb, ws2, 'تفصيل الأسئلة');

  const out = path.join(outDir(), 'كشف-التصحيح-' + s.id + '-' + stamp() + '.xlsx');
  XLSX.writeFile(wb, out);
  return out;
}

// ---------- PDF ----------
function shapeWord(w) {
  try { return reshaper.convertArabic(String(w).replace(MARKS, '')); }
  catch (e) { return String(w); }
}
function shapeLine(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  return t.split(/\s+/).map(shapeWord).reverse().join(' ');
}

function wordGap(doc) {
  try {
    const g = doc.widthOfString('a b') - doc.widthOfString('ab');
    if (g > 0.5) return g;
  } catch (e) {}
  return Math.max(1.6, doc._fontSize ? doc._fontSize * 0.28 : 2);
}

// نص من اليمين للشمال: كل كلمة لوحدها (المكتبة مابتشكّلش ولا بترتب العربي)
function drawRtl(doc, text, xRight, y, width, size, color, align) {
  doc.fontSize(size);
  if (color) doc.fillColor(color);
  const words = shapeLine(text).split(' ').filter(Boolean);
  if (!words.length) return;
  const gap = wordGap(doc);
  const measure = list => list.reduce((a, w) => a + doc.widthOfString(w), 0) + gap * Math.max(0, list.length - 1);
  let list = words;
  if (measure(list) > width) {
    list = words.slice();
    while (list.length > 1 && measure(list.concat('…')) > width) list.pop();
    list = list.concat('…');
  }
  const total = measure(list);
  let cx = align === 'center' ? xRight - width / 2 - total / 2 + total : xRight - total;
  for (const w of list) {
    doc.text(w, cx, y, { lineBreak: false });
    cx += doc.widthOfString(w) + gap;
  }
}

function buildPdf(id) {
  const s = G.getSession(id);
  if (!s) throw new Error('الامتحان مش موجود');
  const rows = rowsOf(s);
  const out = path.join(outDir(), 'كشف-التصحيح-' + s.id + '-' + stamp() + '.pdf');
  const W = 595.28, H = 841.89, M = 34;
  const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: 'كشف التصحيح — ' + s.title, Author: 'بوسطجي' } });
  const stream = fs.createWriteStream(out);
  doc.pipe(stream);
  doc.registerFont('cairo', FONT);
  doc.registerFont('cairo-bold', FONT_BOLD);

  const cols = [
    { key: 'code', w: 62, size: 8 },
    { key: 'name', w: 150, size: 9 },
    { key: 'total', w: 58, size: 9 },
    { key: 'percent', w: 46, size: 8 },
    { key: 'state', w: 90, size: 8 }
  ];
  const tableW = cols.reduce((a, c) => a + c.w, 0);
  const rowH = 21;

  function header(first) {
    let y = M;
    if (first) {
      doc.font('cairo-bold').fontSize(16).fillColor('#10345b');
      drawRtl(doc, 'كشف درجات — ' + s.title, W - M, y, W - 2 * M, 16, '#10345b', 'right');
      y += 24;
      doc.font('cairo').fontSize(9.5).fillColor('#444');
      const meta = [s.grade, s.group, 'الدرجة النهائية: ' + G.totalMax(s), 'عدد الطلبة: ' + rows.length].filter(Boolean).join(' · ');
      drawRtl(doc, meta, W - M, y, W - 2 * M, 9.5, '#555', 'right');
      y += 18;
    } else {
      doc.font('cairo-bold').fontSize(11).fillColor('#10345b');
      drawRtl(doc, 'كشف درجات — ' + s.title + ' (تكملة)', W - M, y, W - 2 * M, 11, '#10345b', 'right');
      y += 20;
    }
    // صف العناوين
    doc.rect(M, y, tableW, rowH).fill('#10345b');
    let x = W - M;
    const titles = { code: 'الكود', name: 'اسم الطالب', total: 'الدرجة', percent: 'النسبة', state: 'الحالة' };
    for (const c of cols) {
      drawRtl(doc, titles[c.key], x - 4, y + 6, c.w - 8, 9, '#ffffff', 'right');
      x -= c.w;
    }
    return y + rowH;
  }

  let y = header(true);
  let i = 0;
  for (const r of rows) {
    if (y + rowH > H - M - 20) {
      doc.addPage();
      y = header(false);
    }
    const bg = (i % 2) ? '#f3f6fb' : '#ffffff';
    doc.rect(M, y, tableW, rowH).fill(bg);
    doc.rect(M, y, tableW, rowH).lineWidth(0.4).strokeColor('#dde3ee').stroke();
    let x = W - M;
    for (const c of cols) {
      let v = '';
      if (c.key === 'code') v = r.code;
      else if (c.key === 'name') v = r.name;
      else if (c.key === 'total') v = (r.total === '' ? '—' : String(r.total) + ' / ' + r.max);
      else if (c.key === 'percent') v = (r.percent === '' ? '—' : String(r.percent) + '%');
      else v = r.state;
      const color = (c.key === 'state' && /مراجعة/.test(String(v))) ? '#a86400' : '#1b2437';
      drawRtl(doc, String(v), x - 4, y + 6, c.w - 8, c.size, color, 'right');
      x -= c.w;
    }
    y += rowH;
    i++;
  }

  // تذييل: تاريخ + رقم صفحة
  const range = doc.bufferedPageRange();
  for (let p = 0; p < range.count; p++) {
    doc.switchToPage(range.start + p);
    doc.font('cairo').fontSize(8).fillColor('#777');
    const d = new Date();
    const dateTxt = String(d.getDate()) + '/' + String(d.getMonth() + 1) + '/' + String(d.getFullYear());
    drawRtl(doc, dateTxt, W - M, H - 26, 120, 8, '#777', 'right');
    drawRtl(doc, 'صفحة ' + String(p + 1) + ' من ' + String(range.count), M + 120, H - 26, 120, 8, '#777', 'right');
  }
  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(out));
    stream.on('error', reject);
  });
}

module.exports = { buildExcel, buildPdf, rowsOf, stateLabel, pct };

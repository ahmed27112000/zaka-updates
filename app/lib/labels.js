// ملصقات QR للطلاب — PDF جاهز للطباعة، أوفلاين بالكامل.
// الملصق صغير (افتراضي 5×2.5 سم، QR حوالي 2 سم) عشان يتلزق في ركن ورقة الإجابة،
// ولونه فاتح عشان مايضايقش وقت التصحيح.
//
// عن العربي: pdfkit مابيعملش تشكيل حروف ولا ترتيب RTL. اللي بيشتغل معاه:
// كل كلمة تتشكّل لوحدها (arabic-reshaper) وترتيب الكلمات يتعكس، لأن الرسم LTR.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const reshaper = require('arabic-reshaper');

const FONT = path.join(__dirname, '..', 'assets', 'Amiri-Regular.ttf');
const MARKS = /[\u064B-\u0652\u0670\u0653-\u0655\u0640]/g;
const CM = 28.3464567; // نقطة لكل سنتيمتر

function shapeWord(w) {
  try { return reshaper.convertArabic(String(w).replace(MARKS, '')); }
  catch (e) { return String(w); }
}

// نص عربي جاهز للرسم: كل كلمة متشكّلة، والكلمات بترتيب معكوس
function shapeLine(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  return t.split(/\s+/).map(shapeWord).reverse().join(' ');
}

const isLatin = s => /^[\x20-\x7E]+$/.test(String(s));

async function qrBuffer(text, px) {
  return QRCode.toBuffer(String(text), { type: 'png', errorCorrectionLevel: 'M', margin: 0, width: Math.max(64, px) });
}

const DEFAULTS = {
  labelW: 6.0,      // عرض الملصق (سم)
  labelH: 3.4,      // ارتفاع الملصق (سم)
  qrCm: 3.0,        // مقاس مربع QR نفسه (سم) — قرار أحمد: مش أقل من 2.5
  quietCm: 0.35,    // الهامش الأبيض حوالين الـQR (لازم للقراءة)
  pageMargin: 0.8,  // هامش الصفحة (سم)
  gap: 0.2,         // المسافة بين الملصقات (سم)
  showPhone: true,  // آخر 3 أرقام بس من رقم ولي الأمر
  showGrade: true,
  cutLines: true,
  printNotes: true, // صفحة تعليمات الطباعة
  framePage: false, // صفحة إطار «مكان الملصق» للمعايرة
  tint: '#F7F8FA'   // لون الملصق الفاتح (مطفي)
};

function normOpts(opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  const num = (v, d, lo, hi) => {
    const n = Number(v);
    if (!isFinite(n) || n <= 0) return d;
    return Math.min(hi, Math.max(lo, n));
  };
  o.labelW = num(o.labelW, DEFAULTS.labelW, 3, 12);
  o.labelH = num(o.labelH, DEFAULTS.labelH, 1.6, 10);
  o.qrCm = num(o.qrCm, DEFAULTS.qrCm, 1.2, Math.min(o.labelW, o.labelH) - 0.2);
  o.quietCm = num(o.quietCm, DEFAULTS.quietCm, 0, 1);
  o.pageMargin = num(o.pageMargin, DEFAULTS.pageMargin, 0.3, 3);
  o.gap = num(o.gap, DEFAULTS.gap, 0, 2);
  o.showPhone = o.showPhone !== false && o.showPhone !== 'false';
  o.showGrade = o.showGrade !== false && o.showGrade !== 'false';
  o.cutLines = o.cutLines !== false && o.cutLines !== 'false';
  o.printNotes = o.printNotes !== false && o.printNotes !== 'false';
  o.framePage = o.framePage === true || o.framePage === 'true';
  return o;
}

/**
 * بيبني PDF الملصقات.
 * @param {Array} students [{code,name,grade,group,phone}]
 * @param {Object} opts {labelW,labelH,qrCm,pageMargin,gap,showPhone,showGrade,cutLines,tint}
 * @returns {Promise<Buffer>}
 */
async function buildLabelsPdf(students, opts) {
  const o = normOpts(opts);
  const list = (students || []).filter(s => s && s.code);

  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, info: { Title: 'ملصقات QR للطلاب' } });
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont('ar', FONT);

  const PW = 595.28, PH = 841.89;
  const m = o.pageMargin * CM;
  const lw = o.labelW * CM;
  const lh = o.labelH * CM;
  const gap = o.gap * CM;
  const cols = Math.max(1, Math.floor((PW - 2 * m + gap) / (lw + gap)));
  const rows = Math.max(1, Math.floor((PH - 2 * m + gap) / (lh + gap)));
  const perPage = cols * rows;
  const qrSide = o.qrCm * CM;
  const quiet = o.quietCm * CM;
  const pad = Math.max(2.5, lh * 0.07);
  const textW = Math.max(20, lw - qrSide - quiet * 2 - pad * 2.2);
  const fsName = Math.max(5.5, Math.min(11, lh * 0.20));
  const fsSmall = Math.max(4.8, fsName * 0.78);

  const pages = Math.max(1, Math.ceil(list.length / perPage));
  for (let p = 0; p < pages; p++) {
    doc.addPage();
    const slice = list.slice(p * perPage, (p + 1) * perPage);
    for (let i = 0; i < slice.length; i++) {
      const s = slice[i];
      const cx = m + (i % cols) * (lw + gap);
      const cy = m + Math.floor(i / cols) * (lh + gap);

      // خلفية فاتحة + إطار خفيف (عشان مايضايقش في التصحيح)
      doc.save();
      doc.roundedRect(cx, cy, lw, lh, Math.min(3, lh * 0.08))
        .fillAndStroke(o.tint, o.cutLines ? '#D6DAE0' : o.tint)
        .lineWidth(0.4).restore();

      // هامش أبيض (quiet zone) حوالين الـQR — لازم للقراءة الصح
      const qrX = cx + pad + quiet;
      const qrY = cy + (lh - qrSide) / 2;
      doc.save().rect(qrX - quiet, qrY - quiet, qrSide + quiet * 2, qrSide + quiet * 2).fill('#FFFFFF').restore();
      const buf = await qrBuffer(s.code, Math.round(qrSide * 6));
      doc.image(buf, qrX, qrY, { width: qrSide, height: qrSide });

      // النص على اليمين (اتجاه عربي)
      const rightX = cx + lw - pad;
      const lines = [];
      lines.push({ t: s.name || '', size: fsName, boldish: true });
      lines.push({ t: 'كود', size: fsSmall, latin: s.code });
      if (o.showGrade) {
        const cls = [s.grade, s.group].filter(Boolean).join(' / ');
        if (cls) lines.push({ t: cls, size: fsSmall });
      }
      if (o.showPhone && s.phone) {
        // خصوصية: آخر 3 أرقام بس (كفاية للتأكد البصري)
        const last3 = String(s.phone).replace(/\D/g, '').slice(-3);
        lines.push({ t: 'ولي الأمر', size: fsSmall, latin: '...' + last3 });
      }

      // ارتفاع كل سطر من مقاييس الخط نفسه (Amiri خطه طويل، فالحساب التقريبي بيطلع غلط)
      for (const l of lines) l.h = doc.font('ar').fontSize(l.size).currentLineHeight();
      const totalH = lines.reduce((a, l) => a + l.h, 0);
      let ty = cy + Math.max(pad * 0.5, (lh - totalH) / 2);
      for (const l of lines) {
        if (ty + l.h > cy + lh - pad * 0.3) break;
        drawRight(doc, l, rightX, ty, textW);
        ty += l.h;
      }
    }
  }

  // صفحة تعليمات الطباعة (جوه الملف نفسه)
  if (o.printNotes) {
    doc.addPage();
    const x = 50;
    let y = 60;
    doc.font('ar').fillColor('#000000').fontSize(20);
    doc.text(shapeLine('تعليمات الطباعة'), x, y, { lineBreak: false });
    y += 40;
    const notes = [
      'اطبع على ورق ملصقات مطفي (Matt) مش لامع — اللامع بيعمل انعكاس وبيصعّب قراءة الكود.',
      'اطبع بمقاس 100% ومن غير Fit to page عشان مقاس الكود يفضل زي ما هو.',
      'الملصق بيتقص وبيتلزق في ركن ورقة الإجابة من فوق (ترويسة الورقة) بعيد عن مكان الكتابة.',
      'الملصق على أول ورقة بس من كل امتحان. باقي ورقات الطالب بتتقرا لوحدها على نفس الطالب.',
      'الـQR لازم يفضل نضيف ومش مطوي ولا متغطي بشريط لاصق لامع.',
      'لو الملصق اتلزق بالمقلوب أو اتقطع، الصفحة هتروح لقايمة غير معروف وتربطها بإيدك.',
      'بعد التصوير: صوّر الورقة كاملة وواضحة، والإضاءة عادية (مش فلاش مباشر).'
    ];
    for (const t of notes) {
      doc.fontSize(12).fillColor('#111111');
      doc.text(shapeLine('• ' + t), x, y, { width: PW - x * 2, align: 'right', lineBreak: false });
      y += 26;
    }
    y += 6;
    doc.fontSize(11).fillColor('#555555');
    doc.text(shapeLine('مقاس الملصق: ' + o.labelW + ' × ' + o.labelH + ' سم — مقاس الكود: ' + o.qrCm + ' سم'), x, y, { lineBreak: false });
  }

  // صفحة إطار مكان الملصق — تتطبع مرة وتستخدمها كمعايرة وأنت بتلزق
  if (o.framePage) {
    doc.addPage();
    const fx = PW - m - lw;
    const fy = m;
    doc.save().lineWidth(1).dash(4, { space: 4 }).strokeColor('#9aa3ad')
      .rect(fx, fy, lw, lh).stroke().undash().restore();
    doc.font('ar').fontSize(9).fillColor('#9aa3ad');
    doc.text(shapeLine('مكان الملصق'), fx, fy + lh + 6, { width: lw, align: 'center', lineBreak: false });
    doc.fontSize(12).fillColor('#666666');
    doc.text(shapeLine('اطبع الورقة دي مرة واحدة، وحطها جانب ورقة الإجابة عشان تلزق الملصق في نفس المكان كل مرة (ركن الترويسة).'), 50, PH - 120, { width: PW - 100, align: 'right' });
  }

  doc.end();
  return done;
}

// بيقصّر نص عربي طويل بحيث يدخل في المساحة، ويحط «..» في الآخر (على النص المنطقي مش الجليفات)
function fitArabic(text, doc, maxW) {
  const t = String(text || '').trim();
  let s = shapeLine(t);
  if (doc.widthOfString(s) <= maxW) return s;
  const words = t.split(/\s+/);
  while (words.length > 1) {
    words.pop();
    s = shapeLine(words.join(' ') + ' ..');
    if (doc.widthOfString(s) <= maxW) return s;
  }
  let chars = t;
  while (chars.length > 1) {
    chars = chars.slice(0, -1);
    s = shapeLine(chars + '..');
    if (doc.widthOfString(s) <= maxW) return s;
  }
  return shapeLine('..');
}

// بيرسم سطر واحد: عربي من اليمين، والجزء اللاتيني (الكود/الرقم) على شماله
function drawRight(doc, line, rightX, y, maxW) {
  const size = line.size;
  doc.font('ar').fontSize(size).fillColor('#111111');
  const arTxt = shapeLine(line.t);
  const arW = arTxt ? doc.widthOfString(arTxt) : 0;
  const latTxt = line.latin ? String(line.latin) : '';
  const latW = latTxt ? doc.widthOfString(latTxt) : 0;
  const sp = arTxt && latTxt ? size * 0.35 : 0;
  let total = arW + latW + sp;

  let scale = 1;
  if (total > maxW && total > 0) {
    scale = Math.max(0.55, maxW / total);
    doc.fontSize(size * scale);
    total = (arTxt ? doc.widthOfString(arTxt) : 0) + (latTxt ? doc.widthOfString(latTxt) : 0) + sp * scale;
  }
  if (total > maxW && arTxt && !latTxt) {
    const fitted = fitArabic(line.t, doc, maxW);
    doc.text(fitted, rightX - doc.widthOfString(fitted), y, { lineBreak: false });
    return;
  }

  let x = rightX;
  if (arTxt) {
    const w = doc.widthOfString(arTxt);
    doc.text(arTxt, x - w, y, { lineBreak: false });
    x -= w + sp * scale;
  }
  if (latTxt) {
    const w = doc.widthOfString(latTxt);
    doc.text(latTxt, x - w, y, { lineBreak: false });
  }
}

module.exports = { buildLabelsPdf, shapeLine, normOpts, DEFAULTS, CM };

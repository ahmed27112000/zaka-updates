// ملصقات QR بصيغة HTML جاهزة للطباعة (المتصفح هو اللي بيرسم النص العربي بشكل سليم)
// الأبعاد بالمليمتر بالظبط، ومقاس الورقة A4.
const QRCode = require('qrcode');

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DEFAULTS = {
  labelW: 65,     // عرض الملصق (مم)
  labelH: 46,     // ارتفاع الملصق (مم)
  qrMm: 30,       // مقاس الكود نفسه (الوحدات السوداء) بالمم — مش أقل من 25
  quietMm: 3.5,   // هامش أبيض حوالين الكود
  pageMargin: 8,  // هامش الصفحة (مم)
  gap: 2          // المسافة بين الملصقات (مم)
};

function norm(opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  const num = (v, d, lo, hi) => {
    const n = Number(v);
    if (!isFinite(n) || n <= 0) return d;
    return Math.min(hi, Math.max(lo, n));
  };
  o.labelW = num(o.labelW, DEFAULTS.labelW, 30, 120);
  o.labelH = num(o.labelH, DEFAULTS.labelH, 18, 100);
  o.qrMm = num(o.qrMm, DEFAULTS.qrMm, 25, 60);
  o.quietMm = num(o.quietMm, DEFAULTS.quietMm, 1, 8);
  o.pageMargin = num(o.pageMargin, DEFAULTS.pageMargin, 4, 30);
  o.gap = num(o.gap, DEFAULTS.gap, 0, 10);
  return o;
}

const A4_W = 210, A4_H = 297;   // مم

// هندسة الملصق النهائية — مصدر واحد للحقيقة:
// نفس الحساب اللي بيرسم الـHTML، ونفس اللي بيتعرض في الواجهة وفي صفحة التعليمات،
// عشان الرقم اللي المستخدم شايفه يبقى هو نفسه اللي في الملف بالحرف.
function geometry(opts) {
  const o = norm(opts);
  const qrBox = o.qrMm + 2 * o.quietMm;          // الصندوق = الكود + الهامش من الجهتين
  const padX = 1.6, padY = 1.4, rowGap = 1.6;
  const nameMax = 14, minText = 24;              // أقصى ارتفاع للاسم + أقل عرض للنص
  const needW = padX * 2 + qrBox + rowGap + minText;
  const needH = padY * 2 + nameMax + 1.2 + qrBox;
  const labelW = Math.max(o.labelW, Math.ceil(needW));
  const labelH = Math.max(o.labelH, Math.ceil(needH));
  // عدد الملصقات في الصفحة زي ما المتصفح بيرصها فعليًا (مقيس على ملفات مطبوعة):
  // الأعمدة بتحترم الهامش من الجهتين، والصفوف بتنزل لحد حرف الورقة السفلي.
  const cols = Math.max(1, Math.floor((A4_W - 2 * o.pageMargin + o.gap) / (labelW + o.gap)));
  const rows = Math.max(1, Math.floor((A4_H - o.pageMargin + o.gap) / (labelH + o.gap)));
  return {
    labelW, labelH, qrMm: o.qrMm, qrBox, quietMm: o.quietMm,
    pageMargin: o.pageMargin, gap: o.gap,
    cols, rows, perPage: cols * rows,
    padX, padY, rowGap, nameMax,
    requested: { labelW: o.labelW, labelH: o.labelH, qrMm: o.qrMm },
    grown: labelW > o.labelW || labelH > o.labelH,
    a4: { w: A4_W, h: A4_H }
  };
}

async function buildLabelsHtml(students, opts) {
  const o = norm(opts);
  const list = (students || []).filter(s => s && s.code);
  const showPhone = opts.showPhone !== false && opts.showPhone !== '0' && opts.showPhone !== 'false';
  const showGrade = opts.showGrade !== false && opts.showGrade !== '0' && opts.showGrade !== 'false';
  const notes = opts.printNotes !== false && opts.printNotes !== '0' && opts.printNotes !== 'false';
  // بند 2.17.9 (تقرير معاينة أحمد): «إطار مكان الملصق للمعايرة» كان في الشاشة بس
  // ومش بيوصل للبرنامج. دلوقتي بيطلّع صفحة معايرة زيادة في آخر الملف (اختياري،
  // ومابيغيّرش أي صفحة من صفحات الملصقات).
  const frame = opts.frame === true || opts.frame === '1' || opts.frame === 'true';

  const cells = [];
  for (const s of list) {
    const url = await QRCode.toDataURL(String(s.code), { errorCorrectionLevel: 'M', margin: 0, width: 600 });
    const last3 = String(s.phone || '').replace(/\D/g, '').slice(-3);
    const cls = [s.grade, s.group].filter(Boolean).join(' / ');
    // مقاس خط الاسم بيتظبط على طول الاسم — من غير أي قص
    const nm = String(s.name || '');
    const nmMm = nm.length <= 18 ? 4.0 : (nm.length <= 26 ? 3.5 : (nm.length <= 34 ? 3.1 : 2.8));
    cells.push(`<div class="lbl">
      <div class="nm" style="font-size:${nmMm}mm">${esc(nm)}</div>
      <div class="row2">
        <div class="qr"><img src="${url}" alt=""></div>
        <div class="txt">
          <div class="cd">كود: <b>${esc(s.code)}</b></div>
          ${showGrade && cls ? `<div class="mt">${esc(cls)}</div>` : ''}
          ${showPhone && last3 ? `<div class="ph">ولي الأمر: ...${esc(last3)}</div>` : ''}
        </div>
      </div>
    </div>`);
  }

  // بند 2.14-1: qrMm = مقاس الكود نفسه (الوحدات السوداء)، والصندوق الأبيض حواليه
  // أكبر بالهامش. والملصق بيكبر تلقائيًا لو المقاسات مش سايبة مكان.
  // الحساب كله في geometry() عشان الواجهة تعرض نفس الرقم اللي بيتطبع.
  const g = geometry(opts);
  const { qrBox, padX, padY, rowGap, nameMax } = g;
  const labelW = g.labelW, labelH = g.labelH;
  o.labelW = labelW; o.labelH = labelH;
  const notesHtml = notes ? `<div class="notes">
      <h2>تعليمات الطباعة</h2>
      <ul>
        <li>اطبع على ورق ملصقات <b>مطفي (Matt)</b> مش لامع — اللامع بيعمل انعكاس وبيصعّب قراءة الكود.</li>
        <li>الكود نفسه (الوحدات السوداء) مقاسه <b>${o.qrMm} مم</b>، والصندوق الأبيض حواليه <b>${qrBox} مم</b> (الهامش ${o.quietMm} مم من كل جهة) — الهامش ده لازم للقراءة، ماتقصّهوش.</li>
        <li>الملصق مقاسه: العرض <b>${labelW} مم</b> × الارتفاع <b>${labelH} مم</b>، واطبع بمقاس <b>100%</b> ومن غير «Fit to page» عشان الكود يفضل ${o.qrMm} مم بالظبط.</li>
        <li>الملصق بيتلزق في ركن ترويسة ورقة الإجابة (فوق) بعيد عن مكان الكتابة.</li>
        <li>الكود مطبوع على الملصق بخط كبير مقروء بالعين — لو الـQR اتلف أو ماتقريش، اكتب الكود اللي على الملصق بنفسك في شاشة «غير معروف».</li>
        <li>الملصق على <b>أول ورقة بس</b> من كل امتحان؛ باقي ورقات الطالب بتتحسب عليه لوحدها.</li>
        <li>لو الملصق اتقطع أو اتصوّر وحش، الصفحة بتروح قايمة «غير معروف» وتربطها بإيدك.</li>
      </ul>
    </div>` : '';

  // صفحة المعايرة: إطار بمقاس الملصق بالظبط في ركن الترويسة (فوق يمين)
  const frameHtml = frame ? `<div class="framePage">
      <div class="fr" style="width:${labelW}mm;height:${labelH}mm"></div>
      <div class="frCap" style="top:${labelH + 2}mm;width:${labelW + 10}mm">مكان الملصق — العرض ${labelW} مم × الارتفاع ${labelH} مم</div>
      <div class="frNote">اطبع الورقة دي <b>مرة واحدة بس</b> للمعايرة. حطّها جانب ورقة الإجابة (أو تحتها) عشان تلزق الملصق في نفس المكان كل مرة: <b>ركن الترويسة، فوق يمين</b>. الإطار ده مقاس الملصق بالظبط — لو الملصق طلع برّه الإطار يبقى الطباعة مش بمقاس 100%.</div>
    </div>` : '';

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>ملصقات QR للطلاب</title>
<style>
  @page { size: A4; margin: ${o.pageMargin}mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Segoe UI", Tahoma, Arial, sans-serif; background: #fff; }
  .sheet { display: flex; flex-wrap: wrap; gap: ${o.gap}mm; align-content: flex-start; }
  .lbl { width: ${labelW}mm; height: ${labelH}mm; border: 0.3mm solid #d6dae0; border-radius: 1.2mm;
         background: #f7f8fa; display: flex; flex-direction: column; padding: 1.4mm 1.6mm; overflow: hidden; }
  .row2 { display: flex; align-items: center; gap: ${rowGap}mm; flex: 1 1 auto; min-height: 0; }
  .qr { width: ${qrBox}mm; height: ${qrBox}mm; background: #fff; padding: ${o.quietMm}mm; flex: 0 0 auto; }
  .qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
  .txt { flex: 1 1 auto; min-width: 0; line-height: 1.3; }
  .nm { font-weight: 800; line-height: 1.15; text-align: center; word-break: break-word;
        margin-bottom: 1.2mm; max-height: ${nameMax}mm; }
  .cd { font-size: 4.4mm; font-weight: 800; letter-spacing: 0.15mm; }
  .mt { font-size: 2.7mm; color: #333; line-height: 1.25; word-break: break-word; }
  .ph { font-size: 2.7mm; color: #444; margin-top: 0.4mm; }
  .framePage { page-break-before: always; break-before: page; position: relative; height: 268mm; }
  .fr { position: absolute; top: 0; right: 0; border: 0.6mm dashed #9aa3ad; border-radius: 1.2mm; }
  .frCap { position: absolute; right: 0; font-size: 3.4mm; color: #55606b; }
  .frNote { position: absolute; right: 0; left: 0; bottom: 0; font-size: 3.6mm; line-height: 1.6; color: #333; }
  @media screen { .framePage { height: 250mm; border: 0.3mm dashed #cbd5e1; margin-top: 6mm; padding: 8mm; box-sizing: border-box; } }
  .notes { page-break-before: always; padding: 6mm; }
  .notes h2 { font-size: 6mm; margin: 0 0 4mm; }
  .notes li { font-size: 4mm; margin-bottom: 2.5mm; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head><body>
<div class="sheet">${cells.join('')}</div>
${frameHtml}
${notesHtml}
</body></html>`;
}

module.exports = { buildLabelsHtml, geometry, DEFAULTS, norm };

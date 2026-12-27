const QRCode = require('qrcode');
const jsQR = require('jsqr');
const Jimp = require('jimp');

// بادئة ثابتة جوه الـ QR عشان نعرف إنه كود بتاعنا مش أي QR تاني
const PREFIX = 'ZK:';

function qrText(code) { return PREFIX + code; }

async function qrDataUrl(code, size) {
  return QRCode.toDataURL(qrText(code), {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: size || 160,
    color: { dark: '#000000ff', light: '#ffffffff' }
  });
}

// يقرا QR من صورة أو صفحة ممسوحة ضوئياً ويرجّع الكود (أو null)
async function decodeFile(filePath) {
  let img;
  try { img = await Jimp.read(filePath); } catch (e) { return null; }
  const widths = [1400, 1000, 700, 2000];
  const seen = new Set();
  for (const w of widths) {
    if (seen.has(w)) continue;
    seen.add(w);
    const c = img.clone();
    try {
      if (c.bitmap.width > w) c.resize(w, Jimp.AUTO);
      else if (c.bitmap.width < 500) c.resize(600, Jimp.AUTO);
    } catch (e) { continue; }
    const { data, width, height } = c.bitmap;
    let arr;
    try { arr = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length); } catch (e) { continue; }
    let res = null;
    try { res = jsQR(arr, width, height, { inversionAttempts: 'attemptBoth' }); } catch (e) { res = null; }
    if (res && res.data) {
      const v = String(res.data).trim();
      return v.startsWith(PREFIX) ? v.slice(PREFIX.length) : v;
    }
  }
  return null;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ورقة A4 جاهزة للطباعة: كارت لكل طالب فيه QR + الكود + الاسم
async function buildPrintSheet(opts) {
  const students = opts.students || [];
  const cols = Math.min(5, Math.max(2, Number(opts.cols) || 4));
  const rows = Math.min(8, Math.max(2, Number(opts.rows) || 6));
  const perPage = cols * rows;
  const qrSize = Number(opts.qrSize) || 150;

  const cells = [];
  for (const s of students) {
    const url = await qrDataUrl(s.code, qrSize);
    cells.push(`<div class="cell">
      <img src="${url}" alt="${esc(s.code)}">
      <div class="t">
        <div class="code">${esc(s.code)}</div>
        <div class="name">${esc(s.name)}</div>
        <div class="meta">${esc(s.grade || '')}${s.group ? ' — ' + esc(s.group) : ''}</div>
      </div>
    </div>`);
  }

  // نقسّم على صفحات
  const pages = [];
  for (let i = 0; i < cells.length; i += perPage) {
    pages.push(cells.slice(i, i + perPage).join(''));
  }

  const cellH = Math.floor(((297 - 16) / rows) * 10) / 10;
  const qrMm = Math.min(28, Math.max(14, Math.round((cellH - 6) * 0.85)));
  const title = esc(opts.title || 'كروت أكواد الطلاب');

  return `<!doctype html>
<html dir="rtl" lang="ar"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  @page { size: A4; margin: 8mm; }
  * { box-sizing: border-box; }
  body { margin:0; font-family:'Segoe UI',Tahoma,Arial,sans-serif; color:#000; }
  .bar { position:sticky; top:0; background:#111; color:#fff; padding:10px 14px; display:flex; gap:10px; align-items:center; flex-wrap:wrap; font-size:14px; }
  .bar b { font-size:15px; }
  .bar button { background:#22c55e; color:#04240f; border:0; padding:8px 16px; border-radius:8px; font-weight:700; cursor:pointer; font-size:14px; }
  .bar .hint { color:#cbd5e1; font-size:12px; }
  .page { background:#fff; }
  .grid { display:grid; grid-template-columns:repeat(${cols},1fr); gap:2.5mm; }
  .cell { border:1px dashed #9ca3af; border-radius:2mm; padding:1.6mm; display:flex; gap:2mm; align-items:center;
          height:${cellH}mm; overflow:hidden; page-break-inside:avoid; break-inside:avoid; }
  .cell img { width:${qrMm}mm; height:${qrMm}mm; flex:0 0 auto; image-rendering:pixelated; }
  .t { flex:1; min-width:0; }
  .code { font-weight:800; font-size:11pt; direction:ltr; text-align:right; letter-spacing:.5px; }
  .name { font-size:8pt; line-height:1.25; max-height:9mm; overflow:hidden; }
  .meta { font-size:7pt; color:#444; margin-top:.5mm; }
  @media screen {
    body { background:#e5e7eb; }
    .page { width:210mm; min-height:297mm; margin:6mm auto; padding:8mm; box-shadow:0 4px 18px rgba(0,0,0,.18); }
    .page + .page { margin-top:10mm; }
  }
  @media print { .bar { display:none; } .page { width:auto; min-height:0; margin:0; padding:0; box-shadow:none; } .page + .page { page-break-before:always; } }
</style></head>
<body>
<div class="bar">
  <b>${title}</b>
  <span>${students.length} طالب — ${pages.length} ورقة A4</span>
  <button onclick="window.print()">🖨️ اطبع</button>
  <span class="hint">اطبع على ورق عادي أو ستيكر، قصّهم والصق كارت على ورقة كل طالب. البرنامج يقرأ الـ QR بعد كده ويوزّع الصور لوحده.</span>
</div>
${pages.map(p => `<div class="page"><div class="grid">${p}</div></div>`).join('\n')}
</body></html>`;
}

module.exports = { qrText, qrDataUrl, decodeFile, buildPrintSheet, PREFIX };

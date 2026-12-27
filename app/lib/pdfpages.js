// قراءة صفحات PDF بالترتيب — كل صفحة بترجع صورتها عشان نقدر نقرا الـQR منها.
// أوفلاين بالكامل: pdf-lib لفك هيكل الـPDF، وzlib للصور المضغوطة، والـJPEG زي ما هو.
const zlib = require('zlib');
const { PNG } = require('pngjs');
const { PDFDocument, PDFName, PDFRawStream, PDFArray, PDFDict } = require('pdf-lib');

const MAX_PAGES = 5000;

// اسم الـPDF بيرجع بـ/ في الأول (زي /Image) — بنشيلها عشان المقارنة
function nameOf(obj) {
  try {
    const v = obj && obj.asString ? obj.asString() : String(obj);
    return String(v).replace(/^\//, '');
  } catch (e) { return ''; }
}

function num(dict, key, dflt) {
  try {
    const v = dict.lookup(PDFName.of(key));
    return v ? Number(v.asNumber ? v.asNumber() : v.toString()) : dflt;
  } catch (e) { return dflt; }
}

// فك ترميز الصفوف المضغوطة (PNG predictors) — pdfkit وبرامج كتير بتستخدمه
function unfilter(data, W, H, channels, bpc, predictor) {
  if (!predictor || predictor < 10) return data;
  const bpp = Math.max(1, Math.ceil((channels * bpc) / 8));
  const rowLen = Math.ceil((W * channels * bpc) / 8);
  if (data.length < (rowLen + 1) * H) return null;
  const out = Buffer.alloc(rowLen * H);
  let pos = 0;
  for (let y = 0; y < H; y++) {
    const ft = data[pos++];
    const row = data.subarray(pos, pos + rowLen);
    pos += rowLen;
    const cur = out.subarray(y * rowLen, (y + 1) * rowLen);
    const prev = y ? out.subarray((y - 1) * rowLen, y * rowLen) : Buffer.alloc(rowLen);
    for (let x = 0; x < rowLen; x++) {
      const A = x >= bpp ? cur[x - bpp] : 0;
      const B = prev[x];
      const C = x >= bpp ? prev[x - bpp] : 0;
      let v = row[x];
      switch (ft) {
        case 0: break;
        case 1: v = (v + A) & 0xff; break;
        case 2: v = (v + B) & 0xff; break;
        case 3: v = (v + ((A + B) >> 1)) & 0xff; break;
        case 4: {
          const pp = A + B - C;
          const pa = Math.abs(pp - A), pb = Math.abs(pp - B), pc = Math.abs(pp - C);
          v = (v + (pa <= pb && pa <= pc ? A : (pb <= pc ? B : C))) & 0xff;
          break;
        }
        default: v = row[x];
      }
      cur[x] = v;
    }
  }
  return out;
}

// فلاتر الصورة في الـPDF — بنقراها بالترتيب
function streamFilters(dict) {
  try {
    const f = dict.lookup(PDFName.of('Filter'));
    if (!f) return [];
    if (f instanceof PDFArray) return f.asArray().map(x => nameOf(x));
    return [nameOf(f)];
  } catch (e) { return []; }
}

// الصيغ اللي مابنعرفهاش — بنسميها بالعربي عشان الرسالة تبقى مفهومة
const FILTER_AR = {
  CCITTFaxDecode: 'CCITT (فاكس أبيض وأسود)',
  JBIG2Decode: 'JBIG2',
  JPXDecode: 'JPEG 2000',
  LZWDecode: 'LZW',
  RunLengthDecode: 'RunLength'
};

// نوع الـColorSpace: رمادي / ملون / مقسّم (Indexed) / CMYK
function csFrom(c, depth) {
  if (!c || depth > 4) return null;
  try {
    if (c instanceof PDFArray) {
      const arr = c.asArray();
      const head = nameOf(arr[0]);
      if (/^ICCBased$/i.test(head)) {
        let n = 3;
        try {
          const st = arr[1];
          const nd = st && st.dict ? st.dict.lookup(PDFName.of('N')) : null;
          if (nd) n = Number(nd.asNumber ? nd.asNumber() : nd.toString());
        } catch (e) {}
        return n === 1 ? { kind: 'gray', channels: 1 } : (n === 4 ? { kind: 'cmyk', channels: 4 } : { kind: 'rgb', channels: 3 });
      }
      if (/^Indexed$|^I$/i.test(head)) {
        const base = csFrom(arr[1], depth + 1) || { kind: 'gray', channels: 1 };
        let hival = 255;
        try { hival = Number(arr[2].asNumber ? arr[2].asNumber() : arr[2].toString()); } catch (e) {}
        let lut = null;
        try {
          const l = arr[3];
          if (l && typeof l.asBytes === 'function') lut = Buffer.from(l.asBytes());
          else if (l && l.contents) lut = Buffer.from(l.contents);
          else if (l && typeof l.decodeText === 'function') lut = Buffer.from(l.decodeText(), 'latin1');
        } catch (e) { lut = null; }
        return { kind: 'indexed', channels: 1, base, hival, lut };
      }
      if (/^CalRGB$/i.test(head)) return { kind: 'rgb', channels: 3 };
      if (/^CalGray$/i.test(head)) return { kind: 'gray', channels: 1 };
      if (/^Separation$|^DeviceN$/i.test(head)) return { kind: 'gray', channels: 1 };
      if (/^DeviceGray$|^G$/i.test(head)) return { kind: 'gray', channels: 1 };
      if (/^DeviceRGB$|^RGB$/i.test(head)) return { kind: 'rgb', channels: 3 };
      if (/^DeviceCMYK$|^CMYK$/i.test(head)) return { kind: 'cmyk', channels: 4 };
      return null;
    }
    const name = nameOf(c);
    if (/^DeviceGray$|^G$|^CalGray$/i.test(name)) return { kind: 'gray', channels: 1 };
    if (/^DeviceRGB$|^RGB$|^CalRGB$/i.test(name)) return { kind: 'rgb', channels: 3 };
    if (/^DeviceCMYK$|^CMYK$/i.test(name)) return { kind: 'cmyk', channels: 4 };
  } catch (e) {}
  return null;
}

function csInfo(dict) {
  let c = null;
  try { c = dict.lookup(PDFName.of('ColorSpace')); } catch (e) { return null; }
  return csFrom(c, 0);
}

// ليه الصورة دي ماتقريتش؟ (بيتقال للمستخدم بالعربي في التحذيرات)
function skipLabel(key, stream) {
  const dict = stream.dict;
  const filters = streamFilters(dict);
  const bad = filters.find(f => FILTER_AR[f]);
  let why = '';
  if (bad) why = FILTER_AR[bad];
  else {
    const info = csInfo(dict);
    if (info && info.kind === 'cmyk') why = 'CMYK';
    else if (info && info.kind === 'indexed' && !info.lut) why = 'Indexed بدون جدول ألوان';
    else why = 'BitsPerComponent=' + num(dict, 'BitsPerComponent', 8);
  }
  return nameOf(key) + '|' + why;
}

// بيحوّل صورة PDF (stream) لـ Buffer صورة عادية (jpg أو png)
function decodeStream(stream) {
  const dict = stream.dict;
  const filters = streamFilters(dict);
  const raw = Buffer.from(stream.contents || []);
  const W = num(dict, 'Width', 0);
  const H = num(dict, 'Height', 0);
  if (!W || !H) return null;

  // JPEG جوه الـPDF — بناخده زي ما هو
  if (filters.indexOf('DCTDecode') !== -1) {
    return { buf: raw, mime: 'image/jpeg', w: W, h: H };
  }

  // صيغ مش مدعومة (CCITT / JBIG2 / JPEG 2000 / LZW) — بنبلّغ عنها في skipped
  if (filters.some(f => FILTER_AR[f])) return null;

  let data = raw;
  if (filters.length) {
    try { data = zlib.inflateSync(raw); } catch (e) { return null; }
  }

  const bpc = num(dict, 'BitsPerComponent', 8);
  if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8) return null;

  let predictor = 0;
  try {
    const dp = dict.lookup(PDFName.of('DecodeParms'));
    if (dp && dp.lookup) {
      const pr = dp.lookup(PDFName.of('Predictor'));
      predictor = pr ? Number(pr.asNumber ? pr.asNumber() : pr.toString()) : 0;
    }
  } catch (e) { predictor = 0; }

  const info = csInfo(dict) || { kind: 'gray', channels: 1 };
  if (info.kind === 'cmyk') return null;
  const channels = info.channels;
  const rowBytes = Math.ceil((W * channels * bpc) / 8);

  if (predictor >= 10) {
    const un = unfilter(data, W, H, channels, bpc, predictor);
    if (!un) return null;
    data = un;
  }
  if (data.length < rowBytes * H) return null;

  // بعض الصور بتبقى معكوسة عن طريق /Decode [1 0]
  let invert = false;
  try {
    const d = dict.lookup(PDFName.of('Decode'));
    if (d instanceof PDFArray) {
      const a = d.asArray();
      const v0 = Number(a[0].asNumber ? a[0].asNumber() : a[0].toString());
      const v1 = Number(a[1].asNumber ? a[1].asNumber() : a[1].toString());
      invert = v0 > v1;
    }
  } catch (e) { invert = false; }

  const maxv = (1 << bpc) - 1;
  const png = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++) {
    const rowOff = y * rowBytes;
    for (let x = 0; x < W; x++) {
      const samples = [];
      for (let c = 0; c < channels; c++) {
        const bitPos = (x * channels + c) * bpc;
        const bytePos = rowOff + (bitPos >> 3);
        let v;
        if (bpc === 8) v = data[bytePos];
        else v = (data[bytePos] >> (8 - bpc - (bitPos & 7))) & maxv;
        if (invert) v = maxv - v;
        samples.push(v);
      }
      let r, g, b;
      if (info.kind === 'indexed') {
        const lut = info.lut;
        const bc = info.base.channels;
        const o = Math.min(samples[0], info.hival) * bc;
        if (!lut || o + bc > lut.length) {
          const v = bpc === 8 ? samples[0] : Math.round(samples[0] * 255 / maxv);
          r = g = b = v;
        } else if (bc === 3) {
          r = lut[o]; g = lut[o + 1]; b = lut[o + 2];
        } else {
          r = g = b = lut[o];
        }
      } else if (channels === 3) {
        const s = bpc === 8 ? 1 : 255 / maxv;
        r = Math.round(samples[0] * s); g = Math.round(samples[1] * s); b = Math.round(samples[2] * s);
      } else {
        const v = bpc === 8 ? samples[0] : Math.round(samples[0] * 255 / maxv);
        r = g = b = v;
      }
      const p = (y * W + x) * 4;
      png.data[p] = r; png.data[p + 1] = g; png.data[p + 2] = b; png.data[p + 3] = 255;
    }
  }
  return { buf: PNG.sync.write(png), mime: 'image/png', w: W, h: H };
}

// بند 2.17.5: الصور ممكن تكون متخزنة جوه Form XObject (ده اللي بيحصل في PDF
// اللي بيتعمل من «طباعة لملف PDF» أو من دمج ملفات) — لازم ندخل جواها وندوّر.

// ---------- ذاكرة: صور الصفحات بتتفك عند الطلب ----------
// قبل كده pdfPages كانت بتفك صور كل الصفحات مرة واحدة قبل ما المسح يبدأ.
// لملفات PDF اللي صفحاتها JPEG ده كان نسخ بايتات بس، لكن للصفحات المضغوطة
// (Flate/PNG) كان بيبني PNG كامل لكل صفحة ويفضل في الذاكرة.
// دلوقتي: بنقرا المقاس والصيغة من القاموس (رخيص)، والفك بيحصل أول ما حد يطلب
// الصورة، وبيتحرّر أول ما المسح يخلّص الصفحة.
function streamSupported(dict) {
  const W = num(dict, 'Width', 0);
  const H = num(dict, 'Height', 0);
  if (!W || !H) return null;
  const filters = streamFilters(dict);
  if (filters.indexOf('DCTDecode') !== -1) return { w: W, h: H, mime: 'image/jpeg' };
  if (filters.some(f => FILTER_AR[f])) return null;
  const bpc = num(dict, 'BitsPerComponent', 8);
  if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8) return null;
  const info = csInfo(dict) || { kind: 'gray', channels: 1 };
  if (info.kind === 'cmyk') return null;
  return { w: W, h: H, mime: 'image/png' };
}

function lazyImage(stream, meta) {
  let buf = null;
  let done = false;
  return {
    w: meta.w, h: meta.h, mime: meta.mime,
    get buf() {
      if (!done) {
        done = true;
        try { const d = decodeStream(stream); buf = d ? d.buf : null; } catch (e) { buf = null; }
      }
      return buf;
    },
    release() { buf = null; done = true; }
  };
}

function collectImages(res, out, depth, seen) {
  if (!res || depth > 6) return;
  let xobj = null;
  try { xobj = res.lookup(PDFName.of('XObject')); } catch (e) { xobj = null; }
  if (!(xobj instanceof PDFDict)) return;
  for (const key of xobj.keys()) {
    let stream;
    try { stream = xobj.lookup(key); } catch (e) { continue; }
    if (!(stream instanceof PDFRawStream)) continue;
    if (seen.indexOf(stream) !== -1) continue;
    seen.push(stream);
    let subtype = '';
    try { subtype = nameOf(stream.dict.lookup(PDFName.of('Subtype'))); } catch (e) { subtype = ''; }
    if (subtype === 'Image') {
      const meta = streamSupported(stream.dict);
      if (meta) out.images.push(lazyImage(stream, meta));
      else out.skipped.push(skipLabel(key, stream));
    } else if (subtype === 'Form') {
      let fres = null;
      try { fres = stream.dict.lookup(PDFName.of('Resources')); } catch (e) { fres = null; }
      collectImages(fres instanceof PDFDict ? fres : res, out, depth + 1, seen);
    }
  }
}

// بيرجع [{index, images:[{buf,mime,w,h}], skipped:[]}]
async function pdfPages(buf) {
  const doc = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false });
  const pages = doc.getPages();
  const out = [];
  const n = Math.min(pages.length, MAX_PAGES);
  for (let i = 0; i < n; i++) {
    const page = pages[i];
    const entry = { index: i, images: [], skipped: [] };
    let res = null;
    try { res = page.node.Resources(); } catch (e) { res = null; }
    collectImages(res, entry, 0, []);
    // أكبر صورة في الصفحة = مسح الصفحة نفسه
    entry.images.sort((a, b) => (b.w * b.h) - (a.w * a.h));
    out.push(entry);
  }
  return { pages: out, total: pages.length, capped: pages.length > n };
}

module.exports = { pdfPages, decodeStream, MAX_PAGES, streamFilters, skipLabel };

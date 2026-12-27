// قراءة كود الطالب من QR في صورة مصوّرة — بيشتغل أوفلاين بالكامل (مفيش أي إنترنت).
// بيستخدم Jimp لفك الصور (jpg/png/bmp/tiff) وjsQR لقراءة المربع.
const Jimp = require('jimp');
const jsQR = require('jsqr');

function decodeBitmap(img, jsQR) {
  const { data, width, height } = img.bitmap;
  const got = jsQR(new Uint8ClampedArray(data), width, height, { inversionAttempts: 'attemptBoth' });
  return got && got.data ? String(got.data).trim() : '';
}

// بيدوّر على الكود في الصورة بعدة محاولات: زي ما هي، وبعدين ملفوفة 90/180/270،
// وبعدين مصغّرة/مكبّرة — عشان صور الموبايل بتيجي ملفوفة أو صغيرة أو كبيرة.
async function readQrFromFile(file) {
  let img;
  try { img = await Jimp.read(file); }
  catch (e) { return { ok: false, reason: 'الصورة مش مقروءة (صيغة غير مدعومة أو ملف تالف)' }; }

  const W = img.bitmap.width;
  const H = img.bitmap.height;
  if (W < 60 || H < 60) return { ok: false, reason: 'الصورة صغيرة جدًا (' + W + '×' + H + ')' };

  const attempts = [];
  const base = img.clone();
  attempts.push(['as-is', base]);

  // لفّات
  for (const deg of [90, 180, 270]) {
    const c = img.clone().rotate(deg, false);
    attempts.push(['rot' + deg, c]);
  }

  // تصغير لو كبيرة أوي (أسرع وأدق) — وتكبير لو صغيرة (QR صغير في صورة واسعة)
  const maxSide = Math.max(W, H);
  if (maxSide > 1600) {
    const f = 1600 / maxSide;
    attempts.push(['down', img.clone().scale(f)]);
  }
  if (maxSide < 900) {
    attempts.push(['up', img.clone().scale(Math.min(3, 1200 / maxSide))]);
  }

  for (const [name, im] of attempts) {
    let code = '';
    try { code = decodeBitmap(im, jsQR); } catch (e) { code = ''; }
    if (!code) {
      // محاولة تانية بعد زيادة التباين (إضاءة سيئة أو ظل)
      try {
        const c = im.clone().greyscale().contrast(0.35);
        code = decodeBitmap(c, jsQR);
      } catch (e) { code = ''; }
    }
    if (code) return { ok: true, code, via: name };
  }
  return { ok: false, reason: 'مفيش QR واضح في الصورة (تصوير مهزوز أو إضاءة ضعيفة أو الكود مش كامل)' };
}

module.exports = { readQrFromFile };

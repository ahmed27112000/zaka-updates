// عامل (worker thread) لصفحة واحدة — بند 2.19.9
//
// ليه؟ صفحة 12–35 ميجابكسل بتاخد من 0.8 لـ5 ثواني (فك + قراءة QR + إعادة ترميز
// للنسخة الخام). لما الشغل ده يبقى في الـmain thread، الإلغاء بيستنى الصفحة الحالية
// تخلص، والذاكرة بتفضل محجوزة. هنا كل صفحة بتتعمل وتتحرّر في thread تاني، والـmain
// بيقدر يقتله في أي لحظة (terminate) فالإلغاء يبقى فوري مهما كان حجم الصفحة.
//
// الذاكرة: مابناخدش نسخة من البافر — بنستقبله view على نفس الذاكرة (transfer)،
// وبعد ما نخلص بنفلّت الصورة صريح بدل ما نستنى الـGC.
const { parentPort } = require('worker_threads');
const fs = require('fs');
const Jimp = require('jimp');
const { tryDecode, cornerHasInk, rotatedLabelInk, faintLabelInk, hashImg } = require('./scanner');

function asView(m) {
  if (!m) return null;
  if (m instanceof ArrayBuffer) return Buffer.from(m);                       // اتبعت بالـtransferList
  if (ArrayBuffer.isView(m)) return Buffer.from(m.buffer, m.byteOffset, m.byteLength); // view من غير نسخة
  return null;
}

async function handlePage(m) {
  let img = null;
  let extras = [];
  try {
    const main = asView(m.buf);
    img = main ? await Jimp.read(main) : await Jimp.read(m.src);
    if (!img) return { ok: false, missing: true };

    for (const b of (m.extraBufs || [])) {
      const v = asView(b);
      if (!v) continue;
      try { extras.push(await Jimp.read(v)); } catch (e) { /* ignore */ }
    }

    // نفس ترتيب الماسح: صور الكود الصغيرة الأول (رخيصة)، وبعدين صورة الصفحة الكبيرة
    let code = '';
    for (const ex of extras) {
      code = tryDecode(ex, { cheapOnly: true });
      if (code) break;
    }
    if (!code) code = tryDecode(img, { cheapOnly: !!m.cheapOnly });

    const hash = hashImg(img);
    // الحبر بيتحسب بس لما مفيش كود — زي الأصل بالظبط، مش بنزود شغل
    const ink = code ? 0 : cornerHasInk(img);
    // بند 2.19.18: ركن الملصق لو الورقة مدوّرة 180° — عشان الماسح مايلزقش الورقة
    // بطالب غلط بدل ما يروحها «غير معروف».
    const inkRot = code ? 0 : rotatedLabelInk(img);
    const inkFaint = code ? 0 : faintLabelInk(img);

    let raw = false;
    if (m.rawDest) {
      try {
        // نفس مسار savePageImage: لو الأصل JPEG بننسخ بايتها زي ما هي، وإلا بنعيد
        // الترميز بنفس الجودة — عشان الملفات تطلع مطابقة بالبايت
        if (main && m.mime === 'image/jpeg' && main.length > 1000) {
          fs.writeFileSync(m.rawDest, main);
          raw = true;
        } else {
          await img.quality(m.quality || 88).writeAsync(m.rawDest);
          raw = true;
        }
      } catch (e) { raw = false; }
    }

    return { ok: true, code: code || '', hash: hash || '', ink: ink || 0, inkRot: inkRot || 0, inkFaint: inkFaint || 0, raw: raw };
  } finally {
    // بنفلّت الصور صريح: الصفحة الواحدة 35 ميجا بكسل = 140 ميجا، ولو سبناها
    // للـGC بيفضل عند العامل أكتر من صفحة ورا بعضها.
    try { if (img && img.bitmap) img.bitmap.data = null; } catch (e) {}
    for (const ex of extras) { try { if (ex.bitmap) ex.bitmap.data = null; } catch (e) {} }
    extras = [];
    img = null;
  }
}

parentPort.on('message', (m) => {
  if (!m || m.cmd !== 'page') return;
  handlePage(m).then(
    (r) => parentPort.postMessage(Object.assign({ id: m.id }, r)),
    (e) => parentPort.postMessage({ id: m.id, ok: false, missing: true, error: String((e && e.message) || e) })
  );
});

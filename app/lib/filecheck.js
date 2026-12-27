// التحقق من محتوى الملفات المرفوعة بالبايتات الفعلية (magic bytes) — طلب أحمد:
// قبل كده كان البرنامج بيعتمد على امتداد الاسم بس، فملف exe متسمّى .jpg كان بيتقبل
// وبيطمس صورة الطالب اللي بنفس الاسم. دلوقتي بنقرا أول بايتات الملف (ونهاية الصورة)
// وبنرفض أي حاجة مش صورة حقيقية برسالة عربية واضحة، والملف المرفوض مابيتحفظش خالص.

const fs = require('fs');
const path = require('path');

// أنواع الملفات اللي البرنامج بيعرفها من محتواها
const KINDS = {
  jpeg: { ext: '.jpg', mime: 'image/jpeg', label: 'صورة JPG' },
  png: { ext: '.png', mime: 'image/png', label: 'صورة PNG' },
  // WEBP بنعرفه من محتواه عشان نقول للمستخدم السبب بالظبط، بس مش بنقبله (2.20.8):
  // jimp 0.16 مابيدعموش، فالصورة كانت بتترفع وبعدين تفشل في الختم والإرسال.
  webp: { ext: '.webp', mime: 'image/webp', label: 'صورة WEBP' },
  gif: { ext: '.gif', mime: 'image/gif', label: 'صورة GIF' },
  pdf: { ext: '.pdf', mime: 'application/pdf', label: 'ملف PDF' },
  exe: { label: 'برنامج تنفيذي (EXE)' },
  zip: { label: 'ملف مضغوط (ZIP)' },
  office: { label: 'ملف أوفيس قديم (Word/Excel)' },
  rar: { label: 'ملف مضغوط (RAR)' },
  sevenz: { label: 'ملف مضغوط (7z)' },
  elf: { label: 'برنامج تنفيذي (Linux)' },
  html: { label: 'صفحة ويب (HTML)' },
  text: { label: 'ملف نصي' },
  empty: { label: 'ملف فاضي' },
  missing: { label: 'ملف مش موجود' },
  unknown: { label: 'ملف مش معروف' }
};

// الامتدادات اللي البرنامج بيعتبر الصورة بصيغتها
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png'];

function isImage(kind) { return kind === 'jpeg' || kind === 'png'; }
function isPdfKind(kind) { return kind === 'pdf'; }

function readBytes(filePath, length, position) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, position);
    return buf.slice(0, n);
  } finally {
    try { fs.closeSync(fd); } catch (e) { /* ignore */ }
  }
}

function startsWithLatin(buf, text) {
  return buf.slice(0, text.length).toString('latin1') === text;
}

// نوع الملف من أول بايتاته
function detect(head, size) {
  if (!size) return 'empty';
  if (head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF) return 'jpeg';
  if (head[0] === 0x89 && startsWithLatin(head.slice(1), 'PNG')) return 'png';
  if (startsWithLatin(head, 'RIFF') && head.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (startsWithLatin(head, 'GIF87a') || startsWithLatin(head, 'GIF89a')) return 'gif';
  if (startsWithLatin(head, '%PDF-')) return 'pdf';
  if (head[0] === 0x4D && head[1] === 0x5A) return 'exe';                    // MZ
  if (head[0] === 0x50 && head[1] === 0x4B) return 'zip';                    // PK (zip/docx/xlsx)
  if (head.slice(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') return 'office';
  if (startsWithLatin(head, 'Rar!')) return 'rar';
  if (head[0] === 0x37 && head[1] === 0x7A && head[2] === 0xBC && head[3] === 0xAF) return 'sevenz';
  if (head[0] === 0x7F && startsWithLatin(head.slice(1), 'ELF')) return 'elf';
  const txt = head.toString('latin1').replace(/^\uFEFF/, '').trim().toLowerCase();
  if (txt.indexOf('<!doctype html') === 0 || txt.indexOf('<html') === 0) return 'html';
  // نص عادي: مفيش بايتات تحكم (غير التاب والنقل والسطر الجديد)
  let printable = 0;
  for (let i = 0; i < head.length; i++) {
    const b = head[i];
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b !== 127)) printable++;
  }
  if (head.length && printable / head.length > 0.95) return 'text';
  return 'unknown';
}

// فحص بنية الملف: البايتات الأولى صح لكن الملف مقطوع أو تالف
// (بيرجّع نص عربي لو فيه مشكلة، أو '' لو سليم)
function structureProblem(kind, filePath, size) {
  const head = readBytes(filePath, 64, 0);
  // بنقرا آخر 64 كيلو: بعض صور واتساب بيبقى بعد نهاية الصورة بيانات زيادة (MPF)
  const tailSize = Math.min(65536, size);
  const tail = readBytes(filePath, tailSize, Math.max(0, size - tailSize));
  if (kind === 'jpeg') {
    if (size < 100) return 'أصغر من إنه يكون صورة كاملة';
    if (tail.indexOf(Buffer.from([0xFF, 0xD9])) === -1) return 'مقطوع: نهايته (FFD9) مش موجودة';
    return '';
  }
  if (kind === 'png') {
    if (head.slice(12, 16).toString('latin1') !== 'IHDR') return 'تالف: رأس الصورة (IHDR) مش موجود';
    if (tail.indexOf(Buffer.from('IEND', 'latin1')) === -1) return 'مقطوع: نهايته (IEND) مش موجودة';
    return '';
  }
  if (kind === 'webp') {
    const declared = head.readUInt32LE(4) + 8;
    if (Math.abs(declared - size) > 1) return 'تالف: الحجم المكتوب جواه (' + declared + ' بايت) مش مطابق لحجمه الحقيقي (' + size + ' بايت)';
    return '';
  }
  if (kind === 'pdf') {
    if (tail.toString('latin1').indexOf('%%EOF') === -1) return 'مقطوع: نهايته (%%EOF) مش موجودة';
    return '';
  }
  return '';
}

// الفحص الكامل: بيرجّع { kind, size, label, mime, ext, broken }
function inspect(filePath) {
  let size = 0;
  try { size = fs.statSync(filePath).size; } catch (e) { return { kind: 'missing', size: 0, label: KINDS.missing.label, mime: '', ext: '', broken: '' }; }
  if (!size) return { kind: 'empty', size: 0, label: KINDS.empty.label, mime: '', ext: '', broken: '' };
  const head = readBytes(filePath, 64, 0);
  const kind = detect(head, size);
  const meta = KINDS[kind] || KINDS.unknown;
  const out = { kind, size, label: meta.label, mime: meta.mime || '', ext: meta.ext || '', broken: '' };
  if (isImage(kind) || kind === 'pdf') out.broken = structureProblem(kind, filePath, size);
  return out;
}

const ALLOWED = 'المسموح: صور JPG أو PNG، أو ملف PDF.';

// اسم الملف للعرض في الرسالة: لو وصل مشوّه (latin1 بدل utf8) بنصلّحه، وبنشيل رموز التحكم
function displayName(n) {
  let s = String(n == null ? '' : n);
  // نص فيه حرف فوق U+00FF يونيكود سليم — مفيش داعي نصلّحه (الإيموجي كان بيتقصّ هنا)
  if (!/[^\x00-\xFF]/.test(s) && /[\u0080-\u009F]/.test(s)) {
    try {
      const dec = Buffer.from(s, 'latin1').toString('utf8');
      if (dec && dec.indexOf('\uFFFD') === -1) s = dec;
    } catch (e) { /* سيبها زي ما هي */ }
  }
  s = s.replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  return s || 'ملف';
}

// رسالة رفض عربية مفهومة — بتتقال للمستخدم بدل ما الملف يتقبل بصمت
function rejectMessage(name, info) {
  const nm = displayName(name);
  const k = (info && info.kind) || 'unknown';
  if (k === 'empty') return nm + ': الملف فاضي (صفر بايت) — ارفع الصورة الأصلية. ' + ALLOWED;
  if (k === 'missing') return nm + ': الملف مرفعش صح — جرّب ترفعه تاني.';
  if (k === 'exe') return nm + ': مرفوض — ده مش صورة، اللي جوه الملف برنامج تنفيذي (EXE) والاسم بس متسمّى صورة. ' + ALLOWED;
  if (k === 'elf') return nm + ': مرفوض — ده ملف تنفيذي مش صورة. ' + ALLOWED;
  if (k === 'zip') return nm + ': مرفوض — ده ملف مضغوط (ZIP) مش صورة. فك الضغط وارفع الصور نفسها. ' + ALLOWED;
  if (k === 'rar' || k === 'sevenz') return nm + ': مرفوض — ده ملف مضغوط (' + info.label + ') مش صورة. فك الضغط وارفع الصور نفسها. ' + ALLOWED;
  if (k === 'office') return nm + ': مرفوض — ده ملف Word/Excel مش صورة. ' + ALLOWED;
  if (k === 'html') return nm + ': مرفوض — ده ملف صفحة ويب مش صورة (غالبًا ده ملف اتحمّل من النت بالغلط). ' + ALLOWED;
  if (k === 'gif') return nm + ': مرفوض — صور GIF مش مدعومة في البرنامج. حوّلها JPG أو PNG وارفعها تاني. ' + ALLOWED;
  if (k === 'webp') return nm + ': مرفوض — صور WEBP مش مدعومة (البرنامج مابيعرفش يختم عليها كود الطالب). حوّلها JPG أو PNG وارفعها تاني. ' + ALLOWED;
  if (info && info.broken) return nm + ': مرفوض — الملف ' + info.broken + '. جرّب ترفع الملف الأصلي تاني. ' + ALLOWED;
  if (k === 'text') return nm + ': مرفوض — ده ملف نصي مش صورة. ' + ALLOWED;
  return nm + ': مرفوض — مش صورة معروفة، أول بايتات الملف مش صورة ولا PDF. ' + ALLOWED;
}

// اسم الملف اللي بيتحفظ: بنشيل أي رموز غريبة، ولو الامتداد غلط أو مفيش بنصلّحه
// حسب المحتوى الحقيقي — عشان اسم الملف مايكدبش على البرنامج.
function nameFor(originalName, info) {
  const raw = String(originalName || '');
  // الإيموجي وأي حرف يونيكود بيفضل زي ما هو — safeCode هي اللي بتشفّره لاسم آمن.
  // قبل كده كان بيتبدّل بـ«_» هنا قبل المطابقة، فـ«😀5.jpg» كانت تبقى «_5.jpg» وتضيع.
  const base = raw.split(/[\\/]/).pop()
    .replace(/[\\/:*?"<>|\x00-\x1F\x7F]/g, '_')
    .replace(/\s+/g, '_')          // المسافات زي الأول (كانت بتتحوّل لـ«_»)
    .replace(/^\.+/, '');
  const want = (info && info.ext) || '';
  if (!base) return 'img' + Date.now().toString(36) + want;
  const cur = path.extname(base).toLowerCase();
  if (cur === want) return base;
  if (IMAGE_EXTS.indexOf(cur) !== -1 || cur === '.pdf') return base;  // امتداد صح، بنسيبه زي ما هو
  return (base.replace(/\.[^.]*$/, '') || base) + want;
}

module.exports = { inspect, detect, isImage, isPdfKind, rejectMessage, nameFor, displayName, KINDS, ALLOWED, IMAGE_EXTS };

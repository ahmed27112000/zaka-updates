// بند 2.17.4 (طلب أحمد): أي خطأ يتعرض عربي مفهوم، والكود التقني في حقل منفصل.
// مفيش رسالة إنجليزي أو stack بيتعرض للمستخدم.
function arError(e, fallback) {
  const raw = String((e && e.message) || e || '').trim();
  const code = raw.slice(0, 400);
  const hasArabic = /[\u0600-\u06FF]/.test(raw);
  // بند 2.19.20: رسالة نظام (ENOENT/ENOTDIR...) ممكن تحتوي على اسم ملف عربي، فكانت
  // بتعدّي كأنها عربية وتطلع للمستخدم إنجليزي خام. بنفرّق بالكود التقني في أول الرسالة.
  const sysErr = /^(E[A-Z]{2,}|ERR_[A-Z_]+):/.test(raw) ||
    /\b(ENOENT|EACCES|EPERM|EBUSY|ENOSPC|ENOTDIR|EISDIR|EEXIST|EMFILE|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN)\b/.test(raw);
  if (hasArabic && !sysErr) return { error: raw, code: code };
  const known = [
    [/ENOENT/i, 'الملف أو الفولدر مش موجود على الجهاز'],
    [/EACCES|EPERM/i, 'مفيش صلاحية للوصول للملف — اقفل البرنامج أو شغّله كمسؤول'],
    [/EBUSY/i, 'الملف مفتوح في برنامج تاني — اقفله وجرّب تاني'],
    [/ENOTDIR|EISDIR|EEXIST/i, 'مسار على الجهاز مش صح — فيه ملف واخد مكان مجلد (أو العكس). شيل الملف اللي اسمه زي اسم المجلد وجرّب تاني'],
    [/ENOSPC/i, 'المساحة على القرص خلصت'],
    [/ETIMEDOUT|timeout/i, 'العملية خدت وقت أطول من المتوقع — جرّب تاني'],
    [/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET/i, 'مفيش اتصال بالشبكة أو السيرفر مش متاح دلوقتي'],
    [/ERR_REQUIRE_ESM|Cannot find module/i, 'فيه مشكلة في ملفات البرنامج نفسها — دوس UPDATE.bat تاني'],
    [/Unexpected token|JSON/i, 'البيانات اللي وصلت مش صحيحة — جرّب تاني'],
    [/out of memory|heap/i, 'الذاكرة خلصت — اقفل البرنامج وافتحه تاني']
  ];
  for (const [re, msg] of known) if (re.test(raw)) return { error: msg, code: code };
  return { error: (fallback || 'حصل خطأ غير متوقع') + (code ? ' — كود: ' + code.slice(0, 80) : ''), code: code };
}

module.exports = { arError };

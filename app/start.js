// نقطة تشغيل البرنامج (START.bat بينادي على الملف ده، مش server.js على طول).
// الفايدة: أي خطأ في التحميل — ملف ناقص من التحديث، مكتبة مش موجودة، صلاحيات، أو
// ملف مكسور — بيطلع رسالة عربية واضحة في النافذة السودة وفي data\last-start.log،
// بدل ما node يقفل بلا كلام والنافذة تفضل تقول "البرنامج شغال" والمتصفح يطلع شاشة بيضا.
const path = require('path');
const log = require('./lib/startlog');

const VERSION = (() => {
  try { return String(require('./package.json').version || ''); } catch (e) { return ''; }
})();

log.begin();
log.write('بدء التشغيل — إصدار ' + (VERSION || '؟') +
  ' — node ' + process.version + ' — ' + process.platform + ' — البورت ' + (process.env.PORT || 3210));

// اسم الملف اللي فيه المشكلة من الـstack (لو موجود)
function stackFile(e) {
  const st = String((e && e.stack) || '');
  const re = /\(([^()]+):\d+:\d+\)/g;
  let m;
  while ((m = re.exec(st))) {
    if (!/^node:/.test(m[1])) return m[1];
  }
  return '';
}

// رسالة عربية مفهومة لكل نوع خطأ شائع، ومعاها اسم الملف اللي فيه المشكلة
function explain(e) {
  const code = String((e && e.code) || '');
  const msg = String((e && e.message) || e || '');
  const file = stackFile(e);
  const where = file ? ' (' + file + ')' : '';

  if (code === 'MODULE_NOT_FOUND' || /Cannot find module/i.test(msg)) {
    const m = msg.match(/Cannot find module '([^']+)'/i);
    return 'ملف أو مكتبة ناقصة: ' + (m ? m[1] : '؟') + where +
      ' — التحديث غالبًا ماتفكّش كامل. فك ضغط ملف التحديث تاني فوق فولدر البرنامج ووافق على الاستبدال.';
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return 'الويندوز مانع البرنامج يقرا أو يكتب في: ' + (e && e.path ? e.path : 'فولدر البرنامج') +
      ' — انقل البرنامج لفولدر عادي على C: (مش Program Files) أو شغّله كمسؤول، وشوف برنامج الحماية.';
  }
  if (code === 'ENOENT') {
    return 'ملف مش موجود: ' + (e && e.path ? e.path : '؟') + where +
      ' — فك ضغط التحديث تاني كامل فوق فولدر البرنامج.';
  }
  if (code === 'EADDRINUSE') {
    return 'البورت ' + (process.env.PORT || 3210) + ' مشغول — فيه نسخة تانية من البرنامج شغالة. اقفلها وجرّب تاني.';
  }
  if (e && e.name === 'SyntaxError') {
    return 'ملف في البرنامج مكسور' + where + ': ' + msg + ' — فك ضغط التحديث تاني كامل.';
  }
  return 'البرنامج مش عارف يبدأ: ' + msg + where;
}

try {
  require('./server');
} catch (e) {
  const ar = explain(e);
  log.write('فشل التشغيل: ' + ar);
  log.write('تفاصيل تقنية: ' + ((e && e.stack) || e));
  // تحت المشغّل (launch.js) هو اللي بيطبع السبب من السجل — عشان مايتطبعش مرتين
  if (!process.env.ZAKA_PARENT_PID) {
    console.error('');
    console.error('  ' + ar);
    console.error('');
  }
  process.exit(4);
}

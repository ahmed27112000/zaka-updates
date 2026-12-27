// ضبط اختصار الديسكتوب (powershell + ie4uinit) بيتشغل في عملية لوحدها.
// قبل كده كان بيتشغل جوه السيرفر بـspawnSync، وده كان بيوقف السيرفر عن الرد
// لحد 30 ثانية بعد ما يبدأ — يعني الصفحة تفضل معلّقة والبرنامج يبان واقع.
try {
  const r = require('./shortcut').apply({ force: false });
  if (r && r.action) console.log('shortcut: ' + r.action + (r.note ? ' — ' + r.note : ''));
} catch (e) { /* الاختصار مش حرج */ }

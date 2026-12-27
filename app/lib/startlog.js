// سجل تشغيل البرنامج — بيتكتب في data\last-start.log
// الهدف: لو البرنامج مافتحش، يبقى فيه مكان واحد فيه سبب عربي واضح (البورت مشغول /
// ملف ناقص / وقوع) بدل ما المستخدم يشوف شاشة بيضا في المتصفح ومايفهمش حاجة.
// كل تشغيل بيضيف سطر فاصل، والملف بيتقصّر لو كبر — عشان لو فيه نسخة تانية شغالة
// مايمسحش سجلها، وفي نفس الوقت الملف مايكبرش بلا حدود.
const fs = require('fs');
const path = require('path');

const DATA = process.env.ZAKA_DATA
  ? path.resolve(process.env.ZAKA_DATA)
  : path.join(__dirname, '..', '..', 'data');
const FILE = path.join(DATA, 'last-start.log');

let ready = false;

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function begin() {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    let txt = '';
    try { txt = fs.readFileSync(FILE, 'utf8'); } catch (e) { txt = ''; }
    const lines = txt.split(/\r?\n/);
    if (lines.length > 400 || txt.length > 200000) {
      txt = lines.slice(-200).join('\n');
    }
    fs.writeFileSync(FILE, txt + (txt && !/\n$/.test(txt) ? '\n' : '') + '--------- تشغيل جديد ---------\n', 'utf8');
  } catch (e) { /* السجل مش حرج — البرنامج بيكمل */ }
}

// اسم قديم محفوظ للتوافق
function reset() { return begin(); }

function write(line) {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(FILE, '[' + stamp() + '] ' + String(line) + '\n', 'utf8');
  } catch (e) { /* السجل مش حرج */ }
}

function setReady() { ready = true; }
function isReady() { return ready; }
function filePath() { return FILE; }

module.exports = { begin, reset, write, setReady, isReady, filePath, DATA, FILE };

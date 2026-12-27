const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { explain, isValid } = require('./phone');

const KEYS = {
  code: ['كود', 'الكود', 'code', 'id', 'رقم الطالب', 'studentid', 'student id'],
  name: ['اسم', 'الاسم', 'student', 'name', 'اسم الطالب', 'الطالب'],
  grade: ['صف', 'الصف', 'grade', 'class', 'مرحلة', 'المرحلة', 'سنة'],
  group: ['مجموعة', 'المجموعة', 'جروب', 'group', 'section', 'شعبة', 'sec'],
  phone: ['رقم ولي', 'ولي الامر', 'ولي الأمر', 'هاتف', 'موبايل', 'تليفون', 'phone', 'mobile', 'whatsapp', 'واتس', 'رقم'],
  notes: ['ملاحظ', 'note', 'remark', 'comment']
};

const { codeKey } = require('./safename');
function matchKey(cell) {
  const c = String(cell || '').replace(/^\uFEFF/, '').trim().toLowerCase()
    .replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي');
  if (!c) return null;
  for (const field of Object.keys(KEYS)) {
    for (const k of KEYS[field]) {
      const kk = k.toLowerCase().replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي');
      if (c === kk) return field;
    }
  }
  for (const field of Object.keys(KEYS)) {
    for (const k of KEYS[field]) {
      const kk = k.toLowerCase().replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي');
      if (kk.length >= 3 && c.includes(kk)) return field;
    }
  }
  return null;
}

// ---------- قراءة الملف مع ترميز صح ----------
// CSV بيتقرا هنا بنفسنا: UTF-8 (بـ BOM أو من غيره) ولو مش UTF-8 نجرب Windows-1256.
// قبل كده كان بيقرا UTF-8 على إنه لاتيني فتطلع الأسماء رموز.
function decodeCsvBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return { text: buf.slice(3).toString('utf8'), encoding: 'UTF-8 (BOM)' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'UTF-8' };
  } catch (e) {
    try {
      return { text: new TextDecoder('windows-1256').decode(buf), encoding: 'Windows-1256' };
    } catch (e2) {
      return { text: buf.toString('utf8'), encoding: 'UTF-8 (غير مضمون)' };
    }
  }
}

// خلية من الإكسل -> نص مقروء. الأرقام بتتحوّل صح (كانت بتطلع 2.01E+11)
function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? v.toFixed(0) : String(v);
  }
  if (v instanceof Date) {
    const p = (n) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  return String(v).replace(/^\uFEFF/, '').trim();
}

// نوع الملف من أول بايتاته (الملفات المرفوعة بتوصل من غير امتداد)
function sniff(buf) {
  if (!buf || !buf.length) return 'empty';
  if (buf[0] === 0x50 && buf[1] === 0x4B) return 'zip';                     // xlsx
  if (buf[0] === 0xD0 && buf[1] === 0xCF && buf[2] === 0x11 && buf[3] === 0xE0) return 'xls'; // xls قديم
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return 'text';
}

function readRows(filePath) {
  const buf = fs.readFileSync(filePath);
  const kind = sniff(buf);
  let wb;
  let encoding = null;
  if (kind === 'text') {
    const dec = decodeCsvBuffer(buf);
    encoding = dec.encoding;
    wb = XLSX.read(dec.text, { type: 'string', raw: true });
  } else if (kind === 'zip' || kind === 'xls') {
    wb = XLSX.read(buf, { type: 'buffer', raw: true });
  } else {
    throw new Error('الملف مش إكسل ولا CSV');
  }
  const out = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false, raw: true });
    out.push({ sheet: name, rows });
  }
  return { sheets: out, encoding };
}

// يحوّل الأوراق إلى طلاب + كشف الأعمدة
function parseFile(filePath, cc) {
  const { sheets, encoding } = readRows(filePath);
  const students = [];
  const report = {
    sheets: [], headerRow: null, mapping: null, skipped: 0, duplicates: 0,
    skippedRows: [], duplicateCodes: [], warnings: [], encoding
  };
  const seen = new Set();

  for (const sh of sheets) {
    const rows = sh.rows;
    if (!rows.length) continue;

    // إيجاد صف العناوين: أول صف فيه على الأقل خانتان معروفتان
    let headerIdx = -1;
    let mapping = null;
    for (let i = 0; i < Math.min(rows.length, 12); i++) {
      const m = {};
      rows[i].forEach((cell, ci) => {
        const k = matchKey(cell);
        if (k && m[k] === undefined) m[k] = ci;
      });
      if (Object.keys(m).length >= 2) { headerIdx = i; mapping = m; break; }
    }

    let startRow;
    if (headerIdx === -1) {
      // مفيش عناوين: نفترض الترتيب كود | اسم | صف | مجموعة | رقم
      mapping = { code: 0, name: 1, grade: 2, group: 3, phone: 4, notes: 5 };
      startRow = 0;
      report.mapping = report.mapping || mapping;
      report.warnings.push('مفيش صف عناوين مفهوم في الورقة «' + sh.sheet + '» — البرنامج افترض ترتيب الأعمدة: كود، اسم، صف، مجموعة، رقم.');
    } else {
      startRow = headerIdx + 1;
      report.headerRow = headerIdx + 1;
      report.mapping = mapping;
    }

    let sheetCount = 0;
    for (let r = startRow; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.length) continue;
      const get = (f) => (mapping[f] === undefined ? '' : cellText(row[mapping[f]]));

      let code = get('code');
      const name = get('name');
      const grade = get('grade') || sh.sheet;
      const group = get('group');
      const phoneRaw = get('phone');
      const notes = get('notes');

      if (!name && !phoneRaw) continue;

      const ex = explain(phoneRaw, cc);
      if (!ex.ok || !isValid(ex.number)) {
        report.skipped++;
        if (report.skippedRows.length < 100) {
          report.skippedRows.push({
            row: r + 1, code, name, phone: phoneRaw || '(فاضي)',
            reason: ex.reason || 'رقم غير صالح'
          });
        }
        continue;
      }
      const phone = ex.number;
      let finalCode = code.replace(/\s+/g, '').normalize('NFC');
      if (!finalCode) {
        finalCode = 'S' + String(students.length + 1).padStart(4, '0');
      }
      if (seen.has(codeKey(finalCode))) {
        report.duplicates++;
        if (report.duplicateCodes.length < 50) {
          report.duplicateCodes.push({ code: finalCode, row: r + 1, name });
        }
        continue; // مانضيفهوش بكود متغيّر — الكود هو اللي على ورقة الطالب
      }
      seen.add(codeKey(finalCode));

      students.push({
        code: finalCode,
        name: name || ('طالب ' + finalCode),
        grade: grade || '',
        group: group || '',
        phone,
        phoneRaw,
        phoneNote: ex.note || '',
        notes,
        sheet: sh.sheet,
        row: r + 1
      });
      sheetCount++;
    }
    report.sheets.push({ name: sh.sheet, students: sheetCount });
  }

  // تحذيرات الترميز: أسماء فيها رموز غريبة معناها الملف اتقرا بترميز غلط
  const mojibake = students.filter(s => /[\uFFFD]/.test(s.name) || (/[\u00C0-\u00FF]/.test(s.name) && !/[\u0600-\u06FF]/.test(s.name)));
  if (mojibake.length) {
    report.warnings.push('فيه ' + mojibake.length + ' اسم طالع برموز غريبة — الملف غالبًا بترميز غلط. ارفعه xlsx أو CSV UTF-8.');
  }
  if (report.duplicateCodes.length) {
    report.warnings.push('فيه ' + report.duplicates + ' كود مكرر — الصفوف دي ماتضافتش: ' +
      report.duplicateCodes.slice(0, 10).map(d => d.code + ' (صف ' + d.row + ')').join(' , '));
  }

  // تنبيه على أرقام مش بشكل موبايل مصري متوقع (مش خطأ، بس يستاهل مراجعة)
  const odd = students.filter(s => s.phoneNote);
  if (odd.length) {
    report.warnings.push('فيه ' + odd.length + ' رقم مش شكل موبايل مصري متوقع (مثال: ' + odd[0].phone + ') — راجعها لو مش متأكد.');
  }

  return { students, report };
}

// تجميع بالرقم: كل ولي أمر = كرت واحد فيه كل ولاده
function buildGuardians(students) {
  const map = new Map();
  for (const s of students) {
    if (!map.has(s.phone)) {
      map.set(s.phone, { phone: s.phone, students: [], grades: new Set() });
    }
    const g = map.get(s.phone);
    g.students.push(s.code);
    if (s.grade) g.grades.add(s.grade);
    if (!g.groupKeys) g.groupKeys = new Set();
    g.groupKeys.add(String(s.grade || '') + '||' + String(s.group || ''));
  }
  const list = [];
  for (const [phone, g] of map) {
    const gk = Array.from(g.groupKeys || []);
    list.push({
      phone,
      students: g.students,
      count: g.students.length,
      grades: Array.from(g.grades),
      groupKeys: gk,
      groupKey: gk[0] || ''
    });
  }
  list.sort((a, b) => a.phone.localeCompare(b.phone));
  return list;
}

module.exports = { parseFile, buildGuardians, matchKey, decodeCsvBuffer, cellText };

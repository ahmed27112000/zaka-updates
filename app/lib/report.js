const XLSX = require('xlsx');
const path = require('path');
const store = require('./store');
const { buildGuardians } = require('./data');
const { resolveAssign, todayKey, codesState, isIgnored } = require('./engine');
const { pretty } = require('./phone');
const replies = require('./replies');

function fmt(ts) {
  if (!ts) return '';
  try { return new Date(ts).toLocaleString('ar-EG'); } catch (e) { return ''; }
}

// بند 2.19.21: نفس الحساب بيستخدمه Excel و PDF — عشان الأرقام تبقى متطابقة بالحرف.
function collectReport(opts) {
  const students = store.students();
  const guardians = buildGuardians(students);
  const assign = resolveAssign();
  const cfg = store.config();
  const log = store.readLog();
  const replied = replies.all();
  const welcomed = (store.welcomedPhones ? store.welcomedPhones() : (store.welcomed ? store.welcomed() : {}));
  // الحالة بقت من "أحدث حقيقة" لكل طالب (مش من أول سطر في السجل)
  // كان: أي سطر قديم "ناقص صور" بيفضل ظاهر حتى بعد ما الشيت اتبعت
  const { sent: codesSent, textOnly: codesTextOnly, partial: codesPartial } = codesState(log);
  // بند 2.19.2: أكواد اتوقف إرسالها في نص الصفحات — ناقصة ومحتاجة إكمال
  const partialCodes = new Set((codesPartial || []).map(r => r.code));
  const failMap = new Map();
  for (const l of log) if (l.status === 'failed') failMap.set(l.phone, l);
  const gOf = new Map(guardians.map(g => [g.phone, g]));

  const senderName = (id) => {
    const s = cfg.senders.find(x => x.id === id);
    return s ? (s.name || s.number) : '';
  };

  // حالة ولي الأمر من أحدث حقيقة: كام كود من أولاده اتبعت فعلًا
  const stateOf = (phone) => {
    const g = gOf.get(phone);
    if (!g || !g.students.length) return 'لم يُرسل';
    const done = g.students.filter(c => codesSent.has(c)).length;
    const textOnly = g.students.filter(c => codesTextOnly.has(c)).length;
    const partial = g.students.filter(c => partialCodes.has(String(c))).length;
    if (done === g.students.length) return 'تم الإرسال';
    if (done > 0) return 'تم (ناقص ' + (g.students.length - done) + ')';
    if (partial) return 'ناقص — محتاج إكمال';
    if (textOnly === g.students.length) return 'رسالة بدون شيت';
    if (failMap.has(phone)) return 'فشل';
    return 'لم يُرسل';
  };

  const missingOf = (phone) => {
    const g = gOf.get(phone);
    if (!g) return '';
    return g.students.filter(c => !codesSent.has(c) && !codesTextOnly.has(c)).join(' , ');
  };

  const sheet1 = students.map(s => {
    const r = replied[s.phone];
    const w = welcomed[s.phone];
    const wAt = w && (typeof w === 'number' ? w : w.at);
    const wCount = w && (typeof w === 'number' ? 1 : (w.count || 1));
    return {
      'كود الطالب': s.code,
      'اسم الطالب': s.name,
      'الصف': s.grade,
      'المجموعة': s.group,
      'رقم ولي الأمر': pretty(s.phone),
      'رقم الإرسال': senderName(assign[s.phone]),
      'الحالة': stateOf(s.phone),
      'حالة الطالب': codesSent.has(s.code) ? 'تم' : (partialCodes.has(String(s.code)) ? 'ناقص — محتاج إكمال' : (codesTextOnly.has(s.code) ? 'رسالة بس' : 'لسه')),
      'أكواد ناقصة': missingOf(s.phone),
      'رد؟': r ? 'رد' : 'لأ',
      'مردش؟': (wAt && !r) ? 'أيوة' : '',
      'تاريخ أول رد': r ? fmt(r.first) : '',
      'عدد الردود': r ? r.count : 0,
      'ترحيب اتبعت': wAt ? fmt(wAt) : '',
      'عدد الترحيب': wCount || 0,
      'ملاحظات': s.notes || ''
    };
  });

  const bySender = {};
  for (const s of cfg.senders) bySender[s.id] = { name: s.name || s.number, total: 0, sent: 0, replied: 0, ignored: 0, today: 0 };
  const today = todayKey();
  for (const l of log) {
    const n = Number(l.messages) || 0;
    if (n > 0 && bySender[l.senderId] && todayKey(l.ts) === today) bySender[l.senderId].today += n;
  }
  for (const g of guardians) {
    const sid = assign[g.phone];
    if (bySender[sid]) {
      bySender[sid].total++;
      if (g.students.length && g.students.every(c => codesSent.has(c))) bySender[sid].sent++;
      if (replied[g.phone]) bySender[sid].replied++;
      // «مردش» هنا بنفس تعريف شيت الطلاب: استلم ترحيبين وماردّش (بند 4 في تقرير 2.4)
      if (isIgnored(g.phone)) bySender[sid].ignored++;
    }
  }

  const sheet2 = Object.values(bySender).map(x => ({
    'الرقم': x.name,
    'عدد أولياء الأمور': x.total,
    'تم إرسالهم': x.sent,
    'الباقي': x.total - x.sent,
    'ردوا': x.replied,
    'مردش (مستثني)': x.ignored,
    'رسايل النهاردة': x.today
  }));

  const sheet3 = log.filter(l => l.status === 'failed').map(l => ({
    'رقم ولي الأمر': pretty(l.phone),
    'الكود': (l.codes || []).join(' , '),
    'الخطأ': l.error || '',
    'التاريخ': fmt(l.ts)
  }));

  // شيت الردود: كل ولي أمر رد، وعدد ردوده، وآخر رد
  const sheet4 = Object.keys(replied).map(phone => {
    const r = replied[phone];
    const g = guardians.find(x => x.phone === phone);
    const names = g ? g.students.map(c => (students.find(s => s.code === c) || {}).name).filter(Boolean).join(' , ') : '';
    return {
      'رقم ولي الأمر': pretty(phone),
      'الطلاب': names,
      'رقم الإرسال': senderName(assign[phone]),
      'عدد الردود': r.count || 0,
      'أول رد': fmt(r.first),
      'آخر رد': fmt(r.last),
      'آخر نص': r.lastText || ''
    };
  });

  return {
    sheet1: sheet1,
    sheet2: sheet2,
    sheet3: sheet3,
    sheet4: sheet4,
    meta: {
      generatedAt: Date.now(),
      day: today,
      examName: String((opts && opts.name) || '').trim(),
      senders: cfg.senders.map(s => ({ id: s.id, name: s.name || s.number }))
    }
  };
}

function buildReport(opts) {
  const d = collectReport(opts);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.sheet1), 'الطلاب');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.sheet2), 'ملخص الأرقام');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.sheet3.length ? d.sheet3 : [{ 'مفيش فشل': '—' }]), 'الفشل');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d.sheet4.length ? d.sheet4 : [{ 'مفيش ردود لسه': '—' }]), 'الردود');

  const out = path.join(store.dataDir('exports'), `تقرير-${todayKey()}-${Date.now()}.xlsx`);
  XLSX.writeFile(wb, out);
  return out;
}

module.exports = { buildReport, collectReport };

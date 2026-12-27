const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const store = require('./store');
// جزء التصحيح: الصور المصححة وسطر الدرجة (لو الامتحان اتصحح)
const gradingSend = require('./grading-import');
const { buildGuardians } = require('./data');
const { toJid, pretty } = require('./phone');
const { getSession, setLateAck } = require('./sessions');
const { prepare } = require('./images');
const replies = require('./replies');
const imageops = require('./imageops');
const safety = require('./safety');
const guard = require('./guard');

const IMAGES_DIR = path.join(store.DATA, 'images');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// الفاصل الأدنى بين وليّين من نفس الرقم (40 ثانية) هو حماية من الحظر — الاختبارات بس
// بتقدر تقلله بـallowTinyGaps في الإعدادات. قبل كده send-resume كانت بتفشل
// لأن المحرك بيفرض 40 ثانية والاختبار بيحط 5.
const MIN_GAP_SEC = 40;
function gapMin(cfg) {
  const raw = Number(cfg && cfg.delays && cfg.delays.min);
  const v = Number.isFinite(raw) ? raw : MIN_GAP_SEC;
  return cfg && cfg.allowTinyGaps === true ? Math.max(0, v) : Math.max(MIN_GAP_SEC, v);
}

function todayKey(d) {
  const t = d ? new Date(d) : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

function imageFiles() {
  try {
    return fs.readdirSync(IMAGES_DIR).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
  } catch (e) { return []; }
}

// خريطة الكود -> ملف الصورة (مطابقة ذكية: الاسم = الكود، أو الكود جزء من الاسم)
// بند 2.18.1 (تقرير المعاينة): لو اسم الملف فيه أكتر من كود، الملف بيتسجل «غامض»
// ومابيتأسندش لأي طالب. قبل كده كان بيتأسند لأول كود غير مربوط (تخمين)،
// ووقت الإرسال كان ممكن يتبعت لطالب مش صاحب الصورة.
// قايمة الصور والأكواد زي آخر مرة؟ النتيجة نفسها. من غير كده كل كارت كان بيطابق
// كل أسماء الصور بكل الأكواد من الأول (بطيء جدًا مع آلاف الطلاب).
let matchMemo = null;
function imageMatch(filesNow) {
  const map = new Map();
  const ambiguous = [];
  const codeList = store.students().map(s => s.code);
  const files = filesNow || imageFiles();
  if (matchMemo && matchMemo.flags === imageops.flagsVersion()
    && imageops.sameList(files, matchMemo.files) && imageops.sameList(codeList, matchMemo.codes)) return matchMemo.out;
  const codes = new Set(codeList);
  imageops.sweepAmbiguous(files);                 // أي ملف فيه أكتر من كود بيتسجل غامض
  const flagged = imageops.flagged();
  const skip = new Set(Object.keys(flagged));
  // ملف اتسجل غامض قبل كده بيفضل غامض لحد ما اسمه يتغيّر — حتى لو واحد من
  // الأكواد اختفى بعدين (تغيير كود أو حذف طالب) مايتحسبش لوحده بالغلط
  for (const f of files) {
    if (!flagged[f]) continue;
    ambiguous.push({ file: f, codes: flagged[f].codes || [], flagged: true });
  }
  // المرحلة 1: تطابق تام (اسم الملف = الكود) — مش غامض أبدًا
  for (const f of files) {
    if (skip.has(f)) continue;
    const base = f.replace(/\.[^.]+$/, '');
    if (codes.has(base) && !map.has(base)) map.set(base, f);
  }
  // المرحلة 1-ب: صفحة أولى للكود (code__p1) لو مفيش ملف أساسي بنفس الاسم
  for (const f of files) {
    if (skip.has(f)) continue;
    const m = imageops.matchName(f, codes);
    if (m.exact && !map.has(m.exact)) map.set(m.exact, f);
  }
  // المرحلة 2: الكود ظاهر جوه اسم الملف — كود واحد بس مسموح
  for (const f of files) {
    if (skip.has(f)) continue;
    const m = imageops.matchName(f, codes);
    if (m.exact) continue;
    if (m.codes.length > 1) {
      ambiguous.push({ file: f, codes: m.codes });
      imageops.flagAmbiguous(f, m.codes);   // بيفضل غامض لحد ما يتسمّى
      continue;
    }
    if (m.codes.length === 1 && !map.has(m.codes[0])) map.set(m.codes[0], f);
  }
  // المرحلة 3: لو مفيش قايمة طلاب، نعرض الأسماء زي ما هي
  if (!codes.size) for (const f of files) map.set(f.replace(/\.[^.]+$/, ''), f);
  const out = { map: map, ambiguous: ambiguous };
  matchMemo = { files: files.slice(), codes: codeList, flags: imageops.flagsVersion(), out };
  return out;
}

function imageMap(filesNow) { return imageMatch(filesNow).map; }

// ملفات الصور اللي فيها أكتر من كود — بترجع للواجهة عشان أحمد يسمّيها بكود واحد
function imageAmbiguous() { return imageMatch().ambiguous; }

// صفحات الطالب: ملف واحد، أو أكتر (code.jpg أو code__p1.jpg, code__p2.jpg ...)
function imagePages(code, filesNow) {
  return imageops.pagesOf(imageops.pageIndex(Array.isArray(filesNow) ? filesNow : imageFiles()), code);
}

function pagesMap(filesNow) {
  const m = new Map();
  const index = imageops.pageIndex(filesNow || imageFiles());
  for (const s of store.students()) {
    const pgs = imageops.pagesOf(index, s.code);
    if (pgs.length) m.set(s.code, pgs);
  }
  return m;
}

function studentIndex() {
  const m = new Map();
  for (const s of store.students()) m.set(s.code, s);
  return m;
}

function groupKeyOf(s) {
  return String(s && s.grade || '') + '||' + String(s && s.group || '');
}

// نطاق الإرسال: مصفوفة مفاتيح "الصف||المجموعة". فاضية = الكل
function scopeKeys() {
  const cfg = store.config();
  const s = cfg.scope || {};
  return Array.isArray(s.keys) ? s.keys.filter(k => typeof k === 'string' && k.includes('||')) : [];
}

function scopedStudents(keys) {
  const all = store.students();
  if (!keys || !keys.length) return all;
  const set = new Set(keys);
  return all.filter(s => set.has(groupKeyOf(s)));
}

// ---------- التوزيع ----------
function autoAssignGuardians(guardians, senders, mode, cap, baseLoad) {
  const active = senders.filter(s => s.active !== false);
  const map = {};
  if (!active.length) return map;
  cap = Math.max(1, Number(cap) || 50);
  // حد كل رقم لوحده (sender.dailyCap) — قبل كده كان حد واحد للكل، فرقم حده 10
  // كان بياخد نفس عدد رسايل رقم حده 100 ويتأجل عليه أولياء أمور لبكرة.
  const capOf = (s) => Math.max(1, Number(s && s.dailyCap) || cap);

  // التحميل بيتحسب بعدد الرسائل المتوقعة (شيت لكل طالب) مش بعدد أولياء الأمور.
  // قبل كده كان ولي الأمر اللي عنده 4 طلاب بيتحسب زي اللي عنده طالب واحد،
  // فرقم واحد كان ممكن يتكدس عليه أولياء أمور كتير ويعدّي الحد اليومي.
  const weight = g => Math.max(1, (g.students || []).length);

  if (mode === 'group') {
    // كل مجموعة/صف بياخد بلوك أرقام، لكن الحد اليومي لكل رقم بيتحسب **إجمالًا**
    // على كل المجموعات — مش جوه كل مجموعة لوحدها. قبل كده رقم حده 2 كان بياخد
    // 2 من كل مجموعة، فبقى 16 ولي أمر لو عنده 8 مجموعات.
    const blocks = new Map();
    for (const g of guardians) {
      const k = g.groupKey || '';
      if (!blocks.has(k)) blocks.set(k, []);
      blocks.get(k).push(g);
    }
    const keys = Array.from(blocks.keys()).sort();
    // التحميل المبدئي: اللي متثبت أصلاً على الأرقام (ونفسه اللي بيتحسب في التوزيع التلقائي)
    const load = {};
    for (const s of active) load[s.id] = Number((baseLoad && baseLoad[s.id]) || 0);
    // اختيار الأقل نسبةً لسعته، وبس من الأرقام اللي لسه فيها مساحة تكفي الرسالة دي
    const pickIn = (pool, w) => {
      let best = null;
      for (const s of pool) {
        if ((load[s.id] || 0) + w > capOf(s)) continue;
        if (!best || ((load[s.id] || 0) / capOf(s)) < ((load[best.id] || 0) / capOf(best))) best = s;
      }
      if (best) return best;
      // كل أرقام البلوك وصلت حدها: الفائض بيتوزع بالنسبة لسعة كل رقم (load / cap)
      // — الرقم اللي سعته 50 بياخد أكتر من اللي سعته 2 بنسبة سعاتهم، مش بالتساوي
      // الأعمى (التساوي الأعملي بيدي 50/50 لرقم حده 2، وده كسر للحد).
      best = pool[0];
      for (const s of pool) if (((load[s.id] || 0) / capOf(s)) < ((load[best.id] || 0) / capOf(best))) best = s;
      return best;
    };
    // الجداد بس اللي بيتوزعوا (المثبت أصلاً محسوب في التحميل الابتدائي، مايتعدّش مرتين)
    const freshSet = (baseLoad && baseLoad.__fresh) ? new Set(baseLoad.__fresh) : null;
    const freshOf = (list) => (freshSet ? list.filter(g => freshSet.has(g.phone)) : list);
    let cursor = 0;
    for (const k of keys) {
      const list = freshOf(blocks.get(k));
      const msgs = list.reduce((a, g) => a + weight(g), 0);
      if (!msgs) continue;
      // بلوك الأرقام: أرقام متتالية لسه فيها سعة فاضية (على مستوى كل المجموعات)
      const block = [];
      let room = 0;
      for (let i = 0; i < active.length && room < msgs; i++) {
        const s = active[(cursor + i) % active.length];
        const free = Math.max(0, capOf(s) - (load[s.id] || 0));
        if (!free) continue;
        block.push(s);
        room += free;
      }
      // لو سعة البلوك مش كافية للمجموعة (يعني كل الأرقام وصلت حدها اليومي)،
      // الفائض بيتوزع على كل الأرقام — مش بيتكبّ على رقم واحد. قبل كده كانت
      // المجموعة كلها بتقع على أول رقم فبيطلع 3/1 بدل 2/2.
      if (room < msgs) for (const s of active) if (block.indexOf(s) === -1) block.push(s);
      if (!block.length) block.push(...active);
      cursor = (cursor + Math.max(1, block.length)) % active.length;
      list.slice().sort((a, b) => weight(b) - weight(a)).forEach(g => {
        const best = pickIn(block, weight(g));
        map[g.phone] = best.id;
        load[best.id] = (load[best.id] || 0) + weight(g);
      });
    }
    return map;
  }

  // الأقل تحميلاً بالرسائل، وبرقم لسه فيه مساحة في الحد اليومي لو موجود
  const load = {};
  for (const s of active) load[s.id] = Number((baseLoad && baseLoad[s.id]) || 0);
  // baseLoad فيه تحميل المثبتين أصلاً، فلو عدّيناهم هنا تاني يبقى عد مزدوج
  const fresh = (baseLoad && baseLoad.__fresh) ? guardians.filter(g => baseLoad.__fresh.indexOf(g.phone) !== -1) : guardians;
  const sorted = fresh.slice().sort((a, b) => weight(b) - weight(a));
  for (const g of sorted) {
    const w = weight(g);
    const fits = active.filter(s => load[s.id] + w <= capOf(s));
    let best;
    if (fits.length) {
      // الأقل نسبةً لسعته من الأرقام اللي لسه فيها مساحة
      best = fits[0];
      for (const s of fits) if ((load[s.id] / capOf(s)) < (load[best.id] / capOf(best))) best = s;
    } else {
      // كل الأرقام وصلت حدها: الفائض بيتوزع بالنسبة لسعة كل رقم (load / cap)
      best = active[0];
      for (const s of active) if ((load[s.id] / capOf(s)) < (load[best.id] / capOf(best))) best = s;
    }
    map[g.phone] = best.id;
    load[best.id] += w;
  }
  return map;
}

// نستبدل المتغيرات في نص الرسالة (الترحيب / رسالة مفيش صورة)
// بند 2.12-1: قايمة صياغات الترحيب من الإعدادات (مع الرجوع للنص الواحد القديم)
function welcomeVariants(cfg) {
  const w = (cfg && cfg.welcome) || {};
  let list = Array.isArray(w.variants) ? w.variants : [];
  list = list.map(x => String(x == null ? '' : x)).filter(x => x.trim());
  if (!list.length && String(w.text || '').trim()) list = [String(w.text)];
  return list;
}

function captionVariants(cfg) {
  let list = Array.isArray(cfg && cfg.captions) ? cfg.captions : [];
  return list.map(x => String(x == null ? '' : x)).filter(x => x.trim());
}

// تنظيف الكابشن بعد التبديل: لو الصف/المجموعة فاضيين بنشيل الفواصل الفاضية
// ("شيت محمد -  / " تبقى "شيت محمد") من غير ما نلمس باقي النص.
function tidyCaption(s) {
  let out = String(s == null ? '' : s);
  for (let i = 0; i < 3; i++) {
    const before = out;
    out = out.replace(/\(\s*[-\/]?\s*\)/g, '');
    out = out.replace(/[ \t]*[-\/][ \t]*(?=\n|$)/g, '');
    out = out.replace(/[ \t]*[-\/][ \t]*(?=[-\/])/g, '');
    out = out.replace(/[ \t]{2,}/g, ' ');
    if (out === before) break;
  }
  return out.split('\n').map(l => l.replace(/[ \t]+$/, '')).join('\n').trim();
}

function renderTemplate(text, opts) {
  const o = opts || {};
  const map = {
    '{الطالب}': o.name || '', '{name}': o.name || '',
    '{الصف}': o.grade || '', '{grade}': o.grade || '',
    '{المجموعة}': o.group || '', '{group}': o.group || '',
    // {الرقم} = اسم الرقم (زي "مستر أحمد")، و{رقم الموبايل} = الرقم الفعلي
    '{الرقم}': o.sender || '', '{sender}': o.sender || '',
    '{رقم الموبايل}': o.phone || '', '{phone}': o.phone || '',
    '{اسم الرقم}': o.sender || '',
    '{الكود}': o.code || '', '{code}': o.code || '',
    '{العدد}': String(o.count == null ? 1 : o.count), '{count}': String(o.count == null ? 1 : o.count)
  };
  let out = String(text == null ? '' : text);
  for (const k of Object.keys(map)) out = out.split(k).join(map[k]);
  return out.trim();
}

// التوزيع: الربط بيتحفظ بأمر صريح من المستخدم (تلقائي / حسب المجموعة / يدوي)
// أو لحظة أول إرسال فعلي لولي الأمر — مش عند فتح البرنامج أو عرض البيانات.
// العرض بيحسب رقم مؤقت متوازن من غير ما يكتب حاجة في ملف التوزيع.
let lastAssignInfo = { missing: {}, at: 0 };

function assignInfo() { return lastAssignInfo; }

// ترتيب ثابت لولي الأمر (هاش على الرقم) — عشان الرقم المؤقت مايتغيّرش
// مع ترتيب الطلاب في الملف ولا مع إعادة تشغيل البرنامج.
function provisionalKey(phone) {
  let h = 2166136261;
  const s = String(phone || '');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

function resolveAssign() {
  const cfg = store.config();
  const guardians = buildGuardians(store.students());
  const doc = store.assignDoc();
  const manual = doc.manual || {};
  const pinned = doc.pinned || {};
  const rules = doc.rules || { grades: {}, groups: {} };
  const sIdx = studentIndex();
  const valid = new Set(cfg.senders.map(s => s.id));
  const out = {};
  const missing = {}; // ولي أمر مربوط برقم اتشال — منغيّروش، بنبلّغ بس
  // التحميل بعدد الرسائل المتوقعة (شيت لكل طالب) مش بعدد أولياء الأمور — بند 2.6-5
  // ولو ولي الأمر عنده تثبيت يدوي ودائم في نفس الوقت بيتحسب مرة واحدة بس
  const gWeight = {};
  for (const g of guardians) gWeight[g.phone] = Math.max(1, (g.students || []).length);
  const load = {};
  for (const s of cfg.senders) load[s.id] = 0;
  for (const p of Object.keys(pinned)) if (load[pinned[p]] !== undefined) load[pinned[p]] += (gWeight[p] || 1);
  for (const p of Object.keys(manual)) if (!pinned[p] && load[manual[p]] !== undefined) load[manual[p]] += (gWeight[p] || 1);

  const rest = [];
  for (const g of guardians) {
    // 1) اليدوي، وبعده المثبّت — دول ما بيتغيّروش أبدًا
    let sid = '';
    for (const cand of [manual[g.phone], pinned[g.phone]]) {
      if (cand && valid.has(cand)) { sid = cand; break; }
    }
    // فيه دائم صالح ويدوي ميت؟ بنسيبه زي ما هو (الميت بيتشال وقت التوزيع الصريح)
    if (!sid) {
      const dead = manual[g.phone] || pinned[g.phone] || '';
      if (dead) {
        missing[g.phone] = dead;
        out[g.phone] = dead;
        continue;
      }
    }
    let fromRules = false;
    if (!sid) {
      const gs = g.students.map(c => sIdx.get(c)).filter(Boolean);
      // 2) قاعدة المجموعة (للجديد بس)
      for (const s of gs) {
        const k = String(s.grade || '') + '||' + String(s.group || '');
        const r = rules.groups && rules.groups[k];
        if (r && valid.has(r)) { sid = r; fromRules = true; break; }
      }
      // 3) قاعدة الصف (للجديد بس)
      if (!sid) {
        for (const s of gs) {
          const r = rules.grades && rules.grades[String(s.grade || '')];
          if (r && valid.has(r)) { sid = r; fromRules = true; break; }
        }
      }
    }
    if (sid) {
      out[g.phone] = sid;
      // قواعد الصف/المجموعة جزء من التحميل عشان الرقم المؤقت يبقى متوازن
      if (fromRules) load[sid] = (load[sid] || 0) + (gWeight[g.phone] || 1);
      continue;
    }
    rest.push(g);
  }

  // 4) اللي لسه من غير رقم: رقم مؤقت للعرض والإرسال بس — مش بيتحفظ في ملف التوزيع.
  // أول إرسال فعلي بيثبّت الرقم (pinGuardian)، والتوزيع الصريح بيثبّت الكل.
  const active = cfg.senders.filter(s => s.active !== false);
  if (active.length && rest.length) {
    // الرقم المؤقت كمان بيحترم الحد اليومي لكل رقم: قبل كده كان بيقسم بالتساوي
    // من غير حدود، فرقم حده 2 كان بياخد نص الأولياء في العرض والاختيار المؤقت.
    const capOf = (s) => Math.max(1, Number(s && s.dailyCap) || Number(cfg.dailyCap) || 50);
    const prov = {};
    for (const s of active) prov[s.id] = load[s.id] || 0;
    rest.sort((a, b) => (provisionalKey(a.phone) - provisionalKey(b.phone)) || String(a.phone).localeCompare(String(b.phone)));
    for (const g of rest) {
      const w = gWeight[g.phone] || 1;
      let best = null;
      for (const s of active) {
        if ((prov[s.id] || 0) + w > capOf(s)) continue;   // مفيش مساحة في حده
        if (!best || ((prov[s.id] || 0) / capOf(s)) < ((prov[best.id] || 0) / capOf(best))) best = s;
      }
      if (!best) {
        // كل الأرقام وصلت حدها — الفائض بيتوزع بالنسبة لسعة كل رقم (load / cap)
        best = active[0];
        for (const s of active) if (((prov[s.id] || 0) / capOf(s)) < ((prov[best.id] || 0) / capOf(best))) best = s;
      }
      out[g.phone] = best.id;
      prov[best.id] = (prov[best.id] || 0) + w;
    }
  }
  lastAssignInfo = { missing: missing, at: Date.now() };
  return out;
}

// تثبيت رقم ولي الأمر لحظة الاستخدام الفعلي (أول رسالة بتتبعت له) — ده اللي
// بيخلي الرقم يثبت طول السنة من غير أي توزيع ضمني وقت فتح البرنامج.
// المثبّت يدويًا مايتغيّرش، والمثبّت اللي اتبعت له قبل كده مقفول.
function pinGuardian(phone, senderId, src) {
  const p = String(phone || '');
  if (!p || !senderId) return false;
  const doc = store.assignDoc();
  const valid = new Set(store.config().senders.map(s => s.id));
  if (doc.manual[p] && valid.has(doc.manual[p])) return false;
  const cur = doc.pinned[p];
  if (cur) {
    if (cur !== senderId) return false;
    if (doc.src[p] === 'send') return false;
    doc.src[p] = 'send';
    store.saveAssignDoc(doc);
    return true;
  }
  doc.pinned[p] = senderId;
  doc.src[p] = src || 'send';
  store.saveAssignDoc(doc);
  return true;
}

// كل رسالة خرجت من الرقم بتتحسب على الحد اليومي — حتى لو المحاولة فشلت بعد ما بعتت جزء.
// قبل كده كان بيحسب الناجح بس، فالحد اليومي كان بيقل عن الحقيقة.
// بند 2.16-4: نفس مصدر الحقيقة للعدّاد، بوحدتين واضحتين:
// الرسايل (اللي بتحسب على الحد اليومي) والأولياء اللي اتبعتلهم.
function todayGuardiansBySender() {
  // بند 2.17: بنعدّ أولياء الأمور المميزين (بالرقم) مش سطور السجل —
  // لو نفس الولي استلم في جولتين، بيتحسب مرة واحدة.
  const seen = {};
  const key = todayKey();
  const carry = store.dailyCarry(key).phones;
  for (const sid of Object.keys(carry)) seen[sid] = new Set(carry[sid]);
  const from = new Date().setHours(0, 0, 0, 0);
  for (const l of store.readLog()) {
    if (l.ts < from || todayKey(l.ts) !== key) continue;
    if (!l.senderId || !l.phone) continue;
    if (l.status === 'deferred') continue;
    if (!(Number(l.messages) > 0)) continue;
    if (!seen[l.senderId]) seen[l.senderId] = new Set();
    seen[l.senderId].add(String(l.phone));
  }
  const counts = {};
  for (const k of Object.keys(seen)) counts[k] = seen[k].size;
  return counts;
}

function sentTodayBySender() {
  const key = todayKey();
  const counts = Object.assign({}, store.dailyCarry(key).counts);
  const from = new Date().setHours(0, 0, 0, 0);
  for (const l of store.readLog()) {
    if (l.ts < from || todayKey(l.ts) !== key) continue;
    // بند 2.18: رسائل وضع التجربة ماتاكلش من حصة الرقم الحقيقية
    if (l.test) continue;
    const n = Number(l.messages) || 0;
    if (n > 0) counts[l.senderId] = (counts[l.senderId] || 0) + n;
  }
  return counts;
}

// مسح السجل من غير ما الحد اليومي يرجع لصفر
function clearLogKeepToday() {
  const counts = sentTodayBySender();
  const phones = {};
  const from = new Date().setHours(0, 0, 0, 0);
  const old = store.dailyCarry(todayKey()).phones;
  for (const sid of Object.keys(old)) phones[sid] = new Set(old[sid]);
  for (const l of store.readLog()) {
    if (l.ts < from || !l.senderId || !l.phone || l.status === 'deferred' || !(Number(l.messages) > 0)) continue;
    (phones[l.senderId] = phones[l.senderId] || new Set()).add(String(l.phone));
  }
  for (const sid of Object.keys(phones)) phones[sid] = Array.from(phones[sid]);
  store.saveDailyCarry({ day: todayKey(), counts, phones });
  store.truncateLog();
  store.clearPages();
}

// حالة الإرسال لكل كود طالب على حدة (مش لكل ولي أمر)
// ده بيحل مشكلتين: الإرسال الجزئي، وإسقاط الأخ لو بعتنا لمجموعة واحدة بس
//
// بند 2.19.2: الكود مابيتحسبش «اتبعت» غير لما كل صفحاته تبقى وصلت.
// المصدر: دفتر الصفحات (store.pagesDone) + كابشنات سطور السجل الجديدة،
// والعدد المطلوب من ملفات الصور الحالية.
// السطور القديمة (قبل 2.19.2) مالهاش تفصيل صفحات، فبتفضل زي ما كانت.
function pagesDelivered(log) {
  const m = new Map();
  const add = (code, page) => {
    const k = String(code);
    if (!m.has(k)) m.set(k, new Set());
    m.get(k).add(Number(page) || 1);
  };
  const doc = (typeof store.pagesDone === 'function' ? store.pagesDone() : {}) || {};
  for (const k of Object.keys(doc)) {
    const e = doc[k];
    for (const p of ((e && e.pages) || [])) add(k, p);
  }
  for (const l of (log || [])) {
    if (!l || !l.pageAware) continue;
    for (const c of (l.captions || [])) if (c && c.code) add(c.code, c.page);
  }
  return m;
}

// عدد صفحات كل كود من ملفات الصور الحالية — مروة واحدة على الملفات
// (بدل ما نلف على كل طالب ونفلتر الملفات كلها، عشان الشاشة ماتتقلش مع الأعداد الكبيرة)
function pagesNeeded(filesNow) {
  const index = imageops.pageIndex(filesNow || imageFiles());
  const m = new Map();
  for (const s of store.students()) m.set(String(s.code), imageops.pagesOf(index, s.code).length);
  return m;
}

// الكود خلص؟ (كل صفحاته وصلت). لو مفيش له صور، الحالة مش حالة صفحات.
function codeComplete(code, have, need) {
  const n = need instanceof Map ? (need.get(String(code)) || 0) : Number(need) || 0;
  if (!n) return true;
  const s = have && have.get ? have.get(String(code)) : null;
  if (!s || !s.size) return false;
  for (let i = 1; i <= n; i++) if (!s.has(i)) return false;
  return true;
}

function codesState(log, filesNow) {
  const sent = new Set();
  const textOnly = new Set();
  const haveAll = pagesDelivered(log);
  const need = pagesNeeded(filesNow);
  // بند 2.19.3: الدفتر مايتحسبش لوحده — الكود لازم يكون ظاهر في السجل برضه.
  // لو السجل اتمسح/اترجّع، الكود مش هيبان فيه والدفتر بيتجاهل (الصفحات تتبعت تاني).
  const mentioned = new Set();
  for (const l of log) {
    if (!l) continue;
    for (const c of (l.codes || [])) mentioned.add(String(c));
    for (const c of (l.sentCodes || [])) mentioned.add(String(c));
    for (const c of (l.captions || [])) if (c && c.code) mentioned.add(String(c.code));
  }
  const have = new Map();
  for (const [k, v] of haveAll) if (mentioned.has(k)) have.set(k, v);
  const partial = [];      // {code, pages:[اللي وصل], need} — كود بدأ ولسه ناقص
  const partialSet = new Set();
  const notePartial = (code) => {
    const k = String(code);
    if (partialSet.has(k)) return;
    const got = Array.from((have.get(k) || new Set())).sort((a, b) => a - b);
    if (!got.length) return;
    partialSet.add(k);
    partial.push({ code: k, pages: got, need: need.get(k) || 0 });
  };
  for (const l of log) {
    if (l.status === 'sent' || l.status === 'partial') {
      const codes = Array.isArray(l.sentCodes)
        ? l.sentCodes
        : (Array.isArray(l.codes) ? l.codes.filter(c => (l.missing || []).indexOf(c) === -1) : []);
      for (const c of codes) {
        // السطور القديمة (قبل 2.19.2) مالهاش تفصيل صفحات: زي ما كانت
        if (!l.pageAware && !have.has(String(c))) { sent.add(c); continue; }
        if (codeComplete(c, have, need)) sent.add(c);
        else notePartial(c);
      }
    }
    if (l.status === 'textonly' && Array.isArray(l.codes)) l.codes.forEach(c => textOnly.add(c));
  }
  // أي كود عنده صفحات وصلت ولسه مش كامل = محتاج إكمال (حتى لو سطره لسه ماتكتبش)
  for (const k of have.keys()) if (!sent.has(k) && !codeComplete(k, have, need)) notePartial(k);
  return { sent, textOnly, partial, have, need };
}

const DAY_MS = 24 * 60 * 60 * 1000;

const NOT_SURE = 'مش مؤكد إنها وصلت — البرنامج أو النت وقف لحظة الإرسال. اسأل ولي الأمر قبل ما تعيدها';

// بعد فتح البرنامج: صفحة طلعت قبل القفل ومفيش تأكيد عليها بتتسجل «فشل» بسبب واضح،
// فمابتتبعتش لوحدها. الإعادة قرار المستخدم (زر إعادة محاولة الفاشل).
let flightsChecked = false;
function checkFlights() {
  if (flightsChecked) return;
  flightsChecked = true;
  const d = store.flights(), byPhone = new Map();
  for (const k of Object.keys(d)) {
    if (d[k].noted) continue;
    const code = k.slice(0, k.lastIndexOf('|')), page = Number(k.slice(k.lastIndexOf('|') + 1));
    if (store.pageDone(code, page)) { store.endPage(code, page); continue; }
    const key = d[k].phone + '|' + d[k].senderId;
    if (!byPhone.has(key)) byPhone.set(key, []);
    byPhone.get(key).push(code);
    d[k].noted = true;
  }
  for (const [key, codes] of byPhone) {
    const [phone, senderId] = key.split('|');
    try { pinGuardian(phone, senderId, 'send'); } catch (e) {}   // الإعادة لازم من نفس الرقم
    const s = (store.config().senders || []).find(x => x.id === senderId);
    store.appendLog({ ts: Date.now(), phone, senderId, senderName: (s && (s.name || s.number)) || '', status: 'failed', pageAware: 1,
      codes: Array.from(new Set(codes)), sentCodes: [], error: NOT_SURE, unsure: true, messages: codes.length });
  }
  if (byPhone.size) store.set('inflight', d);
}

// تأكيد وصل متأخر (بعد رجوع النت): الصفحة وصلت فعلًا، فبتتسجل ومابتتبعتش تاني
function lateAck(id) {
  const d = store.flights();
  const k = Object.keys(d).find(x => d[x].id === id);
  if (!k) return;
  const f = d[k], code = k.slice(0, k.lastIndexOf('|')), page = Number(k.slice(k.lastIndexOf('|') + 1));
  store.markPageDone(code, page);
  store.endPage(code, page);
  const files = pagesMap(imageFiles()).get(code) || [];
  const done = files.filter((_, i) => store.pageDone(code, i + 1)).length;
  const all = done >= files.length;
  const s = (store.config().senders || []).find(x => x.id === f.senderId);
  store.appendLog({ ts: Date.now(), phone: f.phone, senderId: f.senderId, senderName: (s && (s.name || s.number)) || '',
    status: all ? 'sent' : 'partial', pageAware: 1, codes: [code], sentCodes: all ? [code] : [],
    pageLeft: all ? undefined : [{ code, done, total: files.length }],
    captions: [{ code, page, text: 'واتساب أكد الوصول بعد رجوع النت' }], messages: 0 });
}
setLateAck(lateAck);

// بند 2.20.2: الترحيب مربوط بـ(رقم المرسل + ولي الأمر). من غير رقم مرسل
// (زي العدادات القديمة) بنرجع لأي ترحيب اتعمل لولي الأمر من أي رقم.
function welcomedInfo(phone, senderId) {
  const w = store.welcomeInfo ? store.welcomeInfo(senderId || '', phone) : null;
  if (!w) return null;
  if (typeof w === 'number') return { at: w, count: 1 };
  return { at: Number(w.at) || 0, count: Number(w.count) || 1 };
}

// هل لازم نبعت ترحيب لولي الأمر ده؟
// - أول مرة: أيوه
// - تاني مرة: واحدة بس، وبعد X يوم، وبس لو مردش ولسه مجالهوش شيت
// «مردش» = استلم ترحيبين (الأول + التاني) وماردّش ولا عمل أي حاجة
// دول مايتبعتلهمش شيتات أوتوماتيك مع الباقي — لازم قرار يدوي من المستخدم
function isIgnored(phone) {
  // «مردش» = رقم مرسل واحد بعتله ترحيبين (الأول + التاني) وماردّش
  const list = store.welcomedAll ? store.welcomedAll(phone) : [];
  const two = list.some(x => (Number(x && x.count) || 0) >= 2);
  if (!two) {
    const one = welcomedInfo(phone);
    if (!one || one.count < 2) return false;
  }
  return !replies.get(phone);
}

// بند 2.20.1 (طلب أحمد): الترحيب مابقاش مربوط بمربع «قبل الشيت».
// الشرط الوحيد إن فيه نص ترحيب. اللي بيشغّله: زر «الترحيب فقط» أو المؤقت التلقائي.
function welcomeDue(g, cfg, ctx, senderId) {
  if (safety.isOut(g.phone)) return false;
  const w = (cfg && cfg.welcome) || {};
  if (!String(w.text || '').trim() && !welcomeVariants(cfg).length) return false;
  const info = welcomedInfo(g.phone, senderId);
  if (!info) return true;
  return welcomeRepeatDue(g, cfg, ctx, senderId);
}

// مستحق الترحيب التاني: استلم ترحيب واحد بالظبط، عدّت الأيام، ماردّش،
// ولسه مجالهوش شيتات. ده اللي المؤقت التلقائي بيدوّر عليه.
function welcomeRepeatDue(g, cfg, ctx, senderId) {
  if (safety.isOut(g.phone)) return false;
  const w = (cfg && cfg.welcome) || {};
  if (!String(w.text || '').trim() && !welcomeVariants(cfg).length) return false;
  const rep = w.repeat || {};
  if (rep.enabled === false) return false;
  const info = welcomedInfo(g.phone, senderId);
  if (!info || info.count !== 1) return false;
  const days = Math.max(1, Number(rep.days) || 4);
  if (Date.now() - info.at < days * DAY_MS) return false;
  if (replies.get(g.phone)) return false;
  const cs = ctx && ctx.codesSent;
  if (cs && g.students && g.students.length && g.students.every(c => cs.has(c))) return false;
  return true;
}

function buildStatus() {
  const cfg = store.config();
  const students = store.students();
  const guardians = buildGuardians(students);
  const assign = resolveAssign();
  const log = store.readLog();
  const files = imageFiles();   // قراية واحدة للمجلد لكل حساب
  const { sent: codesSent, textOnly: codesTextOnly, partial: codesPartial } = codesState(log, files);
  const imgsNow = imageMap(files);
  const pendingCodesOf = (g) => g.students.filter(c => !codesSent.has(c) && !(codesTextOnly.has(c) && !imgsNow.has(c)));
  const donePhones = new Set(guardians.filter(g => !pendingCodesOf(g).length).map(g => g.phone));
  const sentSet = new Set(guardians.filter(g => g.students.length && g.students.every(c => codesSent.has(c))).map(g => g.phone));
  const textOnlySet = new Set(guardians.filter(g => !sentSet.has(g.phone) && !pendingCodesOf(g).length).map(g => g.phone));
  const repliedAll = replies.all();
  const failedMap = new Map();
  for (const l of log) if (l.status === 'failed') failedMap.set(l.phone, l);

  const perSender = {};
  for (const s of cfg.senders) perSender[s.id] = { total: 0, sent: 0, today: 0, replied: 0, pinned: 0 };

  let sentGuardians = 0, pending = 0, repliedGuardians = 0;
  for (const g of guardians) {
    const sid = assign[g.phone];
    if (sid && perSender[sid]) perSender[sid].total++;
    if (sentSet.has(g.phone)) {
      sentGuardians++;
      if (sid && perSender[sid]) perSender[sid].sent++;
    }
    if (!donePhones.has(g.phone)) pending++;
    if (repliedAll[g.phone]) {
      repliedGuardians++;
      if (sid && perSender[sid]) perSender[sid].replied++;
    }
  }
  const todayCounts = sentTodayBySender();
  const todayGuardians = todayGuardiansBySender();
  for (const s of cfg.senders) {
    if (perSender[s.id]) {
      perSender[s.id].today = todayCounts[s.id] || 0;
      perSender[s.id].capToday = safety.capOf(s, cfg);
      perSender[s.id].todayGuardians = todayGuardians[s.id] || 0;
    }
  }
  // بند 2.18 (الواجهة الجديدة): عدد أولياء الأمور المثبتين على كل رقم — قراءة فقط
  // من ملف التوزيع، مفيش أي تغيير في منطق التوزيع نفسه.
  // assignSaved = عدد أولياء الأمور اللي لهم توزيع محفوظ فعلاً (مش رقم مقترح).
  let assignSaved = 0;
  try {
    const pdoc = store.assignDoc() || {};
    const pinnedMap = pdoc.pinned || {};
    const manualMap = pdoc.manual || {};
    for (const ph of Object.keys(pinnedMap)) {
      const sid = pinnedMap[ph];
      if (perSender[sid]) perSender[sid].pinned = (perSender[sid].pinned || 0) + 1;
    }
    for (const g of guardians) if (pinnedMap[g.phone] || manualMap[g.phone]) assignSaved++;
  } catch (e) {}

  // اللي استلم ترحيب ولسه مردش، واللي أخد ترحيبين وماردّش (مستثنى من الإرسال الجماعي)
  let notReplied = 0;
  let ignored = 0;
  let welcomeDueCount = 0;
  const wctx = { codesSent };
  for (const g of guardians) {
    const info = welcomedInfo(g.phone, assign[g.phone]);
    if (info && !repliedAll[g.phone]) notReplied++;
    if (isIgnored(g.phone)) ignored++;
    if (welcomeDue(g, cfg, wctx, assign[g.phone])) welcomeDueCount++;
  }

  const keys = scopeKeys();
  const scopeGuardians = keys.length ? buildGuardians(scopedStudents(keys)) : guardians;
  const scopeSent = scopeGuardians.filter(g => sentSet.has(g.phone)).length;

  return {
    students: students.length,
    guardians: guardians.length,
    assignSaved,
    messagesNeeded: students.length,
    sentGuardians,
    textOnly: textOnlySet.size,
    // بند 2.19.2: كود بدأ ومكملش — محتاج إكمال (الصفحات اللي وصلت والباقي)
    incomplete: codesPartial,
    incompleteCount: codesPartial.length,
    repliedGuardians,
    notReplied,
    ignored,
    welcomeDue: welcomeDueCount,
    pending,
    failed: failedMap.size,
    perSender,
    engine: engine.publicState(),
    today: todayKey(),
    scope: { keys, guardians: scopeGuardians.length, sent: scopeSent, pending: scopeGuardians.length - scopeSent }
  };
}

// ---------- محرك الإرسال (عدد أرقام متوازية) ----------
const engine = {
  running: false,
  status: 'idle',       // idle | running | paused | done | waiting
  runToken: 0,
  // رقم متسلسل لجولات الإرسال (بيزيد في start بس، مش في الإيقاف) —
  // عشان نعرف المطالبة دي من جولة إيه من غير ما نتلخبط مع runToken
  runSeq: 0,
  startedAt: null,
  sentThisRun: 0,
  failedThisRun: 0,
  lastError: '',
  waitReason: '',
  retryFailed: false,
  concurrency: 1,
  workers: new Map(),
  startDelay: new Map(),   // workerId → {until, total} (عدّاد البدء المتدرج)
  busySenders: new Set(),
  attempted: new Set(),
  // بند 2.19.2: الصفحات اللي في الطريق دلوقتي (كود|رقم صفحة).
  // الإيقاف مش بيلغي إرسال جوه واتساب خلاص، فالبدء السريع كان بيبعت نفس
  // الصفحة تاني. اللي لسه في الطريق بيستنى هنا بدل ما يتكرر.
  claims: new Map(),

  publicState() {
    const workers = Array.from(this.workers.values());
    let status = this.status;
    if (this.running) status = workers.length ? 'running' : (this.status === 'done' ? 'done' : 'waiting');
    return {
      status,
      running: this.running,
      current: workers[0] || null,
      workers,
      startedAt: this.startedAt,
      sentThisRun: this.sentThisRun,
      failedThisRun: this.failedThisRun,
      lastError: this.lastError,
      waitReason: this.waitReason,
      concurrency: this.concurrency,
      welcomeOnly: !!this.welcomeOnly,
      includeIgnored: !!this.includeIgnored,
      testDone: this.testDone || 0,
      // المؤجلون لبكرة بسبب الحد اليومي (الواجهة بتوضّح العدد والسبب)
      // بند 2.16-1: عدّاد البدء المتدرج — الواجهة بتعرضه بدل الانتظار الصامت
      starting: Array.from((this.startDelay || new Map()).entries()).map(([w, e]) => ({
        worker: w,
        secondsLeft: Math.max(0, Math.ceil((e.until - Date.now()) / 1000)),
        totalSeconds: Math.round((e.total || 0) / 1000)
      })).sort((a, b) => a.secondsLeft - b.secondsLeft)
        // المسارات ممكن تبقى أكتر من الأرقام؛ العدّاد بيعد الأرقام بس
        .slice(0, Math.max(1, store.config().senders.filter(s => s.active !== false).length)),
      heldCount: this.heldCount || 0,
      noImageCount: this.noImageCount || 0,
      unsureCount: new Set(Object.values(store.flights()).filter(f => f.noted).map(f => f.phone)).size,
      optoutCount: Object.keys(safety.optouts()).length,
      deferredCount: this.deferred ? this.deferred.size : 0,
      deferred: this.deferred ? this.deferredList().slice(0, 200) : []
    };
  },

  async start(opts) {
    opts = opts || {};
    if (this.running) return this.publicState();
    checkFlights();
    const cfg = store.config();
    const n = Math.min(10, Math.max(1, Number(opts.concurrency || cfg.concurrency || 3) || 3));
    if (cfg.testMode && !cfg.testNumber) {
      this.status = 'error';
      this.waitReason = 'وضع التجربة شغال ومفيش رقم تجربة — اكتب رقمك أو اقفل الوضع التجريبي';
      return this.publicState();
    }
    this.testKey = cfg.testMode ? String(cfg.testNumber) : '';
    this.concurrency = n;
    this.running = true;
    this.status = 'running';
    this.startedAt = Date.now();
    this.sentThisRun = 0;
    this.failedThisRun = 0;
    this.lastError = '';
    this.waitReason = '';
    this.retryFailed = !!opts.retryFailed;
    this.retryUnsure = !!opts.retryUnsure;
    this.welcomeOnly = !!opts.welcomeOnly;
    // بند 2.20.1: جولة الترحيب التلقائي بتبعت الترحيب التاني بس
    this.repeatOnly = !!opts.repeatOnly;
    this.includeIgnored = !!opts.includeIgnored;
    this.testDone = 0;
    this.testWelcomeSent = false;
    this.testLimitHit = false;
    this.workers.clear();
    this.busySenders.clear();
    this.attempted = new Set();
    this.deferred = new Map();   // اللي اتأجلوا لبكرة بسبب الحد اليومي
    // بند 2.12-2: بدء متدرج — كل رقم بيبدأ بعد تأخير عشوائي مختلف،
    // عشان الأرقام ماتبعتش أول رسالة في نفس اللحظة بالظبط.
    this.startDelay = new Map();   // workerId → {until, total} للعدّاد التنازلي في الواجهة
    // «تجاوز الحد اليومي» قرار يدوي: بيشتغل للجولة دي بس وبعدها بيرجع مقفول لوحده
    this.ignoreCapOnce = !!cfg.ignoreDailyCap;
    if (cfg.ignoreDailyCap) {
      const c2 = store.config(); c2.ignoreDailyCap = false; store.saveConfig(c2);
    }
    this.seedGaps(cfg);
    const token = ++this.runToken;
    const seq = ++this.runSeq;
    // بند 2.19.6: المطالبات اللي خلصت بس هي اللي تتشال. أي صفحة لسه في الطريق
    // بتفضل مقفولة لحد ما تخلص — حتى لو المستخدم داس إيقاف وبدء مرتين ورا بعض.
    // (قبل كده كانت بتتشال بعد جولتين، فالوقفة والبدء المتكررين كانوا بيفتحوا
    // الباب لإرسال نسخة تانية من نفس الصفحة.)
    for (const [k, c] of this.claims.entries()) {
      if (!c || c.done) this.claims.delete(k);
    }
    for (let i = 0; i < n; i++) {
      this.runWorker(i + 1, token, seq);
    }
    return this.publicState();
  },

  // بند 2.16-1: «ابدأ فورًا» — بنلغي باقي تأخير البدء المتدرج
  startNow() {
    let n = 0;
    if (this.startDelay) {
      for (const e of this.startDelay.values()) {
        if (e.until > Date.now()) { e.until = Date.now(); n++; }
      }
    }
    return { ok: true, skipped: n, engine: this.publicState() };
  },

  // بند 2.18 (تقرير المعاينة): الإيقاف لازم يوقف الإرسال الجاري نفسه، مش بس
  // بين رقم ورقم. كل لوب جوه الكارت بيسأل alive(token) قبل كل رسالة.
  alive(token) {
    return !!(this.running && (token === undefined || token === this.runToken));
  },

  // بند 2.19.2: مطالبة بصفحة قبل ما تتبعت، عشان محاولتين ما يبعتوش نفس الصفحة
  newClaim(key, seq, senderId) {
    let resolve = null;
    const promise = new Promise(r => { resolve = r; });
    const claim = { done: false, ok: false, promise: promise, resolve: resolve, at: Date.now(), seq: seq, senderId: senderId };
    this.claims.set(key, claim);
    return claim;
  },

  // نستنى الصفحة اللي في الطريق من محاولة قديمة (بحد أقصى 30 ثانية — لو علّقت
  // أكتر من كده بنعتبرها فشلت وبنبعت بدالها بدل ما نقف مستنيين للأبد)
  // نستنى الصفحة اللي في الطريق من محاولة قديمة. مفيش استيلاء بالوقت لوحده:
  // إرسال بطيء لكن حي مايتكررش. بنستنى 45 ثانية، ولو لسه مخلصتش بنسيب الصفحة
  // للجولة اللي بعدها (بترجع done:false فالمحاولة الحالية مش بتبعت).
  // الاستيلاء مسموح بس لو الدليل قاطع إن المحاولة القديمة ماتت: عدّى 90 ثانية
  // **و** جلسة الرقم مش متصلة (يعني الإرسال نفسه انقطع، مش بيتأخر).
  async waitClaim(key, token, seq) {
    const claim = this.claims.get(key);
    if (!claim) return null;
    if (claim.done) return claim;
    if (claim.seq !== undefined && claim.seq === seq) return claim;   // نفس الجولة
    const until = Date.now() + 45000;
    while (!claim.done && Date.now() < until && this.alive(token)) await sleep(100);
    if (!claim.done) {
      const old = Date.now() - (claim.at || 0) > 90000;
      let live = true;
      try {
        const s = claim.senderId ? store.config().senders.find(x => x.id === claim.senderId) : null;
        if (s && typeof getSession === 'function') live = getSession(s).status === 'connected';
        else if (claim.senderId) live = false;
      } catch (e) { live = true; }
      // ماتت فعلًا؟ نسمح بمحاولة جديدة. غير كده: الصفحة تستنى الجولة الجاية.
      if (old && !live) return { done: true, ok: false, dead: true };
    }
    return claim;
  },

  pause() {
    this.running = false;
    this.status = 'paused';
    this.runToken++;
    this.workers.clear();
    this.busySenders.clear();
    return this.publicState();
  },

  stop() {
    this.running = false;
    this.status = 'idle';
    this.runToken++;
    this.workers.clear();
    this.busySenders.clear();
    return this.publicState();
  },

  snapshot() {
    const cfg = store.config();
    const keys = scopeKeys();
    const all = store.students();
    let pool = all;
    if (keys.length) {
      const set = new Set(keys);
      const inScope = all.filter(s => set.has(groupKeyOf(s)));
      if (cfg.combineAll) {
        // نجمع كل أبناء أي ولي أمر عنده طالب جوه النطاق
        const phones = new Set(inScope.map(s => s.phone));
        pool = all.filter(s => phones.has(s.phone));
      } else {
        pool = inScope;
      }
    }
    const guardians = buildGuardians(pool);
    const assign = resolveAssign();
    const log = store.readLog();
    const files = imageFiles();
    const imgs = imageMap(files);
    const { sent: codesSent, textOnly: codesTextOnly, have: pagesHave } = codesState(log, files);
    // الأكواد اللي لسه محتاجة إرسال: مش متبعتة، وفيه لها صورة أو ماتبعتش لها رسالة بديلة
    // متصححين ولسه الرسم ماخلصش: بيستنوا، والباقي بيتبعت عادي
    const held = gradingSend.undrawnCodes();
    this.heldCount = held.size;
    const pendingOf = (g) => g.students.filter(c => !held.has(c) && !codesSent.has(c) && !(codesTextOnly.has(c) && !imgs.has(c)));
    const sentSet = new Set();
    for (const g of guardians) {
      if (!pendingOf(g).length) sentSet.add(g.phone);
    }
    const failedSet = new Set(log.filter(l => l.status === 'failed').map(l => l.phone));
    // ورق مش مؤكد وصوله: مابيتبعتش مع «ابدأ» ولا مع «إعادة الفاشل»، ليه زر لوحده
    const fl = store.flights();
    const unsureSet = new Set(Object.keys(fl).filter(k => fl[k].noted).map(k => fl[k].phone));
    const repliedAll = replies.all();
    // اللي رد بيتقدّم، واللي مردش يفضل آخر القايمة
    const ordered = guardians.slice().sort((a, b) => {
      const ra = repliedAll[a.phone] ? 1 : 0;
      const rb = repliedAll[b.phone] ? 1 : 0;
      return rb - ra;
    });
    const wctx = { codesSent };
    const sidOf = (g) => assign[g.phone] || '';
    const due = (g) => welcomeDue(g, cfg, wctx, sidOf(g)) && (cfg.testMode || !guard.welcomeRecent(g.phone));
    const ignored = ordered.filter(g => isIgnored(g.phone));
    // بند 2.20.1: جولة الترحيب التلقائي بتبعت الترحيب التاني بس (مش ترحيب أول لأرقام جديدة)
    const pages = pagesMap(files);
    // مفيش صورة لأي طالب من ولاده، ورسالة «مش جاهز» مقفولة: مفيش داعي لرسالة
    const nothing = (g) => !cfg.sendMissingText && !pendingOf(g).some(c => pages.has(c) || imgs.has(c));
    this.noImageCount = this.welcomeOnly ? 0 : ordered.filter(g => !sentSet.has(g.phone) && !safety.isOut(g.phone) && nothing(g)).length;
    const pending = this.welcomeOnly
      ? ordered.filter(g => (this.repeatOnly ? welcomeRepeatDue(g, cfg, wctx, sidOf(g)) : due(g)))
      : ordered.filter(g => !sentSet.has(g.phone) && !safety.isOut(g.phone) && !nothing(g)
          && (this.retryUnsure ? unsureSet.has(g.phone) : !unsureSet.has(g.phone) && !(failedSet.has(g.phone) && !this.retryFailed))
          && (this.includeIgnored || !isIgnored(g.phone)));
    return {
      guardians: ordered, assign, sentSet, failedSet, pending, ignored,
      todayCounts: sentTodayBySender(),
      imgs,
      pages,
      pagesHave: pagesHave,        // بند 2.19.2: الصفحات اللي وصلت فعلًا لكل كود
      sIdx: studentIndex(),
      keys, pendingOf, codesSent, repliedAll,
      welcomeDue: due
    };
  },

  // المؤجلون لبكرة: [{phone, senderId, reason, count, cap}]
  deferredList() {
    const out = [];
    for (const [phone, info] of this.deferred.entries()) out.push(Object.assign({ phone: phone }, info));
    return out;
  },

  // ---------- فواصل الحماية من الحظر (لكل رقم لوحده) ----------
  // الفاصل كان على العامل، فلو العمال أكتر من الأرقام كان الرقم الواحد بيبعت لاتنين
  // ورا بعض من غير فاصل. دلوقتي الرقم نفسه مقفول لحد nextAt، والإيقاف والبدء مابيصفّروش ده.
  nextAt: new Map(),      // senderId → أقرب وقت يبعت فيه لولي أمر جديد
  inCard: new Set(),      // أرقام لسه في نص كارت — الإيقاف والبدء مابيمسحوش ده، فمايبدأش كارت تاني عليه
  restLeft: new Map(),    // senderId → فاضل كام ولي أمر على الاستراحة
  restUntil: new Map(),   // senderId → نهاية الاستراحة (للعرض)

  // بعد فتح البرنامج من جديد: آخر رسالة في السجل بتتحسب عليها الفاصل
  seedGaps(cfg) {
    const min = gapMin(cfg) * 1000;
    for (const s of cfg.senders) if (!this.nextAt.has(s.id)) this.nextAt.set(s.id, 0);
    if (this.gapsSeeded) return;
    this.gapsSeeded = true;
    // أيام شغل كل رقم من السجل
    for (const l of store.readLog().filter(l => l.senderId && Number(l.messages) > 0 && l.status !== 'test').sort((a, b) => a.ts - b.ts)) safety.noteUse(l.senderId, l.ts);
    for (const l of store.readLog()) {
      if (l.senderId && Number(l.messages) > 0 && l.ts + min > Date.now()) this.nextAt.set(l.senderId, l.ts + min);
    }
  },

  // بعد كل ولي أمر: فاصل عشوائي، أو استراحة طويلة لو جه دورها
  coolDown(sid, cfg) {
    const min = gapMin(cfg);
    const max = Math.max(min, Number(cfg.delays && cfg.delays.max) || 90);
    let ms = (min + Math.random() * (max - min)) * 1000;
    const every = Math.max(0, Number(cfg.restEvery) || 0);
    const mins = Math.max(0, Number(cfg.restMinutes) || 0);
    if (every && mins) {
      const fresh = () => Math.max(1, Math.round(every * (0.8 + Math.random() * 0.4)));
      const cur = this.restLeft.has(sid) ? this.restLeft.get(sid) : fresh();
      const left = Math.min(cur, Math.ceil(every * 1.2)) - 1;
      if (left <= 0) {
        ms = Math.max(ms, mins * 60000 * (0.8 + Math.random() * 0.4));
        this.restUntil.set(sid, Date.now() + ms);
        this.restLeft.set(sid, fresh());
      } else this.restLeft.set(sid, left);
    }
    // 3 فشل ورا بعض من نفس الرقم = فيه مشكلة، فالرقم يقف ساعتين بدل ما يفضل يحاول
    if ((this.failStreak.get(sid) || 0) >= 3) {
      this.failStreak.delete(sid);
      ms = Math.max(ms, 2 * 3600000);
      this.restUntil.set(sid, Date.now() + ms);
    }
    this.nextAt.set(sid, Date.now() + ms);
  },

  failStreak: new Map(),   // senderId → فشل ورا بعض

  // رقم اتحظر والإرسال شغال: كل الأرقام تقف، بدل ما الباقي يكمل بنفس الطريقة ويتحظر
  bannedSender(cfg) {
    return cfg.senders.find(s => (getSession(s).forbiddenAt || 0) >= (this.startedAt || Infinity)) || null;
  },

  pick(snap, cfg) {
    const retry = this.retryFailed;
    // وضع الاختبار: عدد محدود من أولياء الأمور عشان رقم الاختبار مايغرقش
    if (cfg.testMode && cfg.testNumber) {
      const lim = Math.max(1, Number(cfg.testLimit) || 1);
      if (this.testDone >= lim) { this.testLimitHit = true; return null; }
    }
    const testing = !!(cfg.testMode && cfg.testNumber);   // التجربة بتروح لرقمك إنت
    if (!testing && safety.outsideHours(cfg)) return null;
    for (const g of snap.pending) {
      if (this.attempted.has(g.phone)) continue;
      const sid = snap.assign[g.phone];
      if (!sid || this.busySenders.has(sid) || this.inCard.has(sid)) continue;
      if (Date.now() < (this.nextAt.get(sid) || 0)) continue;   // لسه في الفاصل أو الاستراحة
      const sender = cfg.senders.find(s => s.id === sid && s.active !== false);
      if (!sender) continue;
      if (getSession(sender).status !== 'connected') continue;
      if (!testing && safety.openingWait(cfg, sid, this.startedAt)) continue;
      const cap = testing ? (Number(sender.dailyCap) || Number(cfg.dailyCap) || 50) : safety.capOf(sender, cfg);
      // الحد اليومي حماية من الحظر. لو الرقم وصل حده، ولي الأمر بيتأجل لبكرة على نفس الرقم
      // (مش بيتنقل لرقم تاني). وخيار «تجاوز الحد» اليدوي بيلغي التأجيل لمرة واحدة.
      // بند 2.18: الحد بيتحسب بعدد الرسايل اللي الكارت ده هيبعتها (صور + ترحيب)
      const usedNow = snap.todayCounts[sid] || 0;
      const cardCodes = (typeof snap.pendingOf === 'function' ? snap.pendingOf(g) : g.students) || [];
      let needMsgs = 0;
      // جولة الترحيب رسالة واحدة، وجولة الشيتات مابتبعتش ترحيب
      if (this.welcomeOnly) needMsgs = 1;
      else for (const c of cardCodes) {
        const pg = snap.pages && snap.pages.get(c);
        // بند 2.19.2: الصفحات اللي وصلت قبل كده مابتتحسبش على الحد اليومي تاني
        if (!pg || !pg.length) { needMsgs += 1; continue; }
        const got = (snap.pagesHave && snap.pagesHave.get(String(c))) || new Set();
        let left = 0;
        for (let i = 0; i < pg.length; i++) if (!got.has(i + 1)) left++;
        // بند 2.19.3: أي كود مستحق يتحسب عليه رسالة واحدة على الأقل — الحد اليومي
        // مايسمحش أبدًا بعدد صفر رسايل لكود لسه محتاج إرسال (حماية من الحالات الغلط)
        needMsgs += Math.max(1, left);
      }
      const capped = !cfg.ignoreDailyCap && !this.ignoreCapOnce;
      // كارت أكبر من حد يوم كامل مش هيدخل أبدًا، فبيتقسم على أيام: المتاح النهاردة
      // بيتبعت والباقي بكرة. الكارت اللي بيدخل في يوم بيفضل يتبعت مرة واحدة.
      const split = capped && needMsgs > cap && usedNow < cap;
      if (capped && !split && (usedNow >= cap || usedNow + needMsgs > cap)) {
        if (!this.deferred.has(g.phone)) {
          this.deferred.set(g.phone, { senderId: sid, senderName: sender.name || '', cap: cap, count: snap.todayCounts[sid] || 0, reason: 'الحد اليومي' });
          // سطر واضح في سجل الإرسال: اتأجل لبكرة وليه
          store.appendLog({
            ts: Date.now(), phone: g.phone, senderId: sid, senderName: sender.name || '',
            status: 'deferred', deferred: true,
            reason: 'الحد اليومي — الرقم وصل ' + (snap.todayCounts[sid] || 0) + '/' + cap + '، اتأجل لبكرة على نفس الرقم',
            count: snap.todayCounts[sid] || 0, cap: cap
          });
        }
        continue;
      }
      // سقف ولي الأمر في اليوم، وسقف الرقم اللي «تجاوز الحد» مابيلغيهوش
      const room = Math.min(testing ? Infinity : guard.phoneLeft(g.phone, cfg), guard.senderLeft(sender.number || sid));
      if (room <= 0) {
        if (!this.deferred.has(g.phone)) this.deferred.set(g.phone, { senderId: sid, senderName: sender.name || '', cap, count: usedNow, reason: guard.senderLeft(sender.number || sid) <= 0 ? 'الرقم وصل ' + guard.SENDER_DAY_MAX + ' رسالة النهاردة' : 'ولي الأمر وصل أقصى رسايل في اليوم' });
        continue;
      }
      this.deferred.delete(g.phone);
      const budget = Math.min(split ? cap - usedNow : Infinity, needMsgs > room ? room : Infinity);
      return { g, sender, budget };
    }
    return null;
  },

  // سبب دقيق للتوقف (كان بيقول "الأرقام المتصلة وصلت حدها اليومي" حتى لو السبب رقم مش متصل)
  explainWait(snap, cfg) {
    if (safety.outsideHours(cfg)) return '🌙 برّه ساعات الإرسال — هيكمل لوحده الساعة ' + cfg.hourFrom + ':00';
    const active = cfg.senders.filter(s => s.active !== false);
    if (!active.length) return 'مفيش أرقام مضافة — ضيف رقم من تبويب الأرقام';
    const connected = active.filter(s => getSession(s).status === 'connected');
    const senderOf = (g) => active.find(x => x.id === snap.assign[g.phone]);
    const noAssign = snap.pending.filter(g => !snap.assign[g.phone]).length;
    const offCount = snap.pending.filter(g => {
      const s = senderOf(g);
      return s && getSession(s).status !== 'connected';
    }).length;
    const goneCount = snap.pending.filter(g => {
      const sid = snap.assign[g.phone];
      return sid && !cfg.senders.some(x => x.id === sid);
    }).length;
    // الرقم المعطّل مش رقم اتشال: لسه موجود في القايمة وكل بياناته مكانها،
    // بس مابياخدش رسايل. (قبل كده كان بيتحسب «اتشال» في السبب اللي بيتعرض)
    const disabledCount = snap.pending.filter(g => {
      const sid = snap.assign[g.phone];
      if (!sid) return false;
      const s = cfg.senders.find(x => x.id === sid);
      return !!(s && s.active === false);
    }).length;
    const capped = snap.pending.filter(g => {
      const s = senderOf(g);
      if (!s || getSession(s).status !== 'connected') return false;
      const cap = safety.capOf(s, cfg);
      return (snap.todayCounts[s.id] || 0) >= cap;
    }).length;
    const parts = [];
    if (!connected.length) parts.push('مفيش أرقام متصلة دلوقتي — اربط الأرقام من تبويب الأرقام');
    if (goneCount) parts.push(goneCount + ' ولي أمر مربوطين برقم اتشال — اختار لهم رقم تاني من التوزيع');
    if (disabledCount) parts.push(disabledCount + ' ولي أمر على رقم معطّل — شغّله من تبويب الأرقام أو وزّعهم على رقم تاني');
    if (offCount) parts.push(offCount + ' ولي أمر مخصصين لأرقام مش متصلة');
    if (capped) parts.push(capped + ' ولي أمر اتأجلوا لبكرة — أرقامهم وصلت الحد اليومي');
    const full = snap.pending.filter(g => guard.phoneLeft(g.phone, cfg) <= 0).length;
    if (full) parts.push(full + ' ولي أمر وصلوا أقصى رسايل في اليوم — الباقي بكرة');
    const mine = new Set(snap.pending.map(g => snap.assign[g.phone]));
    const resting = connected.filter(s => mine.has(s.id) && (this.restUntil.get(s.id) || 0) > Date.now());
    if (resting.length) {
      const first = Math.min(...resting.map(s => this.restUntil.get(s.id)));
      parts.push('☕ ' + resting.length + ' رقم في استراحة حماية — أقرب رقم هيكمل بعد ' + Math.max(1, Math.ceil((first - Date.now()) / 60000)) + ' دقيقة');
    } else if (connected.some(s => mine.has(s.id) && (this.nextAt.get(s.id) || 0) > Date.now())) parts.push('فاصل الحماية بين أولياء الأمور');
    if (noAssign) parts.push(noAssign + ' ولي أمر من غير رقم — وزّعهم من تبويب التوزيع');
    return parts.length ? (parts.join(' · ') + ' — البرنامج مستني') : 'مفيش حد مستحق للإرسال دلوقتي';
  },

  // خطأ عابر (ملف مقفول من الأنتي فيرس مثلًا) كان بيوقف العامل للأبد والشاشة تفضل
  // «شغال». دلوقتي بيعيد المحاولة، ولو الخطأ ثابت الجولة بتقف بحالة «خطأ» وسبب ظاهر.
  async runWorker(id, token, seq) {
    let fails = 0;
    while (this.alive(token)) {
      const t0 = Date.now();
      try { await this.worker(id, token, seq, fails > 0); return; } catch (e) {
        this.lastError = String((e && e.message) || e);
        if (e && e.fatal) break;
        if (Date.now() - t0 > 60000) fails = 0;
        if (++fails >= 5) break;
        await sleep(2000 * fails);
      }
    }
    if (!this.alive(token)) return;
    this.pause();
    this.status = 'error';
    this.waitReason = 'الإرسال وقف بسبب خطأ: ' + this.lastError + ' — صلّح السبب واضغط «ابدأ»';
  },

  async worker(id, token, seq, resumed) {
    // بند 2.12-2: بدء متدرج — العامل بياخد تأخير عشوائي من 0 لحد «تأخير البدء»
    // قبل أول رسالة، عشان الأرقام ماتنطلقش مع بعض في نفس الثانية.
    {
      const c0 = store.config();
      const spreadMin = resumed ? 0 : Math.max(0, Math.min(15, Number(c0.startSpreadMin) || 0));
      if (spreadMin > 0) {
        const d = Math.round(Math.random() * spreadMin * 60 * 1000);
        const entry = { until: Date.now() + d, total: d };
        this.startDelay.set(id, entry);
        while (this.running && token === this.runToken && Date.now() < entry.until) {
          await sleep(Math.min(1000, Math.max(50, entry.until - Date.now())));
        }
        if (!(this.running && token === this.runToken)) { this.startDelay.delete(id); return; }
      }
      this.startDelay.delete(id);
    }
    while (this.running && token === this.runToken) {
      const cfg = store.config();
      const banned = this.bannedSender(cfg);
      if (banned) {
        this.pause();
        this.status = 'error';
        this.waitReason = '⛔ واتساب حظر الرقم ' + (banned.name || banned.number) + ' — وقفت كل الأرقام لحماية الباقي. ماتكمّلش النهاردة، وقلّل الحد اليومي قبل ما تبدأ تاني';
        return;
      }
      // الوضع التجريبي اتغيّر والإرسال شغال: التجربة ماتتحولش لإرسال حقيقي
      if ((cfg.testMode ? String(cfg.testNumber) : '') !== this.testKey) {
        this.pause();
        this.waitReason = 'الوضع التجريبي اتغيّر — الإرسال وقف. اضغط «ابدأ» لو عايز تكمّل بالوضع الجديد';
        return;
      }
      const snap = this.snapshot();
      const retry = this.retryFailed;

      const pending = snap.pending;
      // كل المستحقين اتحاولوا خلاص؟ نقفل الجولة (بند 6)
      if (this.alive(token) && pending.length && pending.every(g => this.attempted.has(g.phone)) && this.workers.size === 0 && this.busySenders.size === 0) {
        this.status = 'done';
        this.running = false;
        this.runToken++;
        this.workers.clear();
        this.busySenders.clear();
        this.waitReason = this.welcomeOnly ? 'مفيش حد مستحق ترحيب دلوقتي' : 'خلص كل المستحقين في الجولة دي';
        break;
      }
      if (this.alive(token) && !pending.length && this.workers.size === 0 && this.busySenders.size === 0) {
        this.status = 'done';
        this.running = false;
        this.runToken++;
        this.workers.clear();
        this.busySenders.clear();
        break;
      }

      const picked = this.pick(snap, cfg);
      if (!picked) {
        // وضع الاختبار خلص عدده؟ نوقف بدل ما نفضل مستنيين
        // كارت التجربة لسه بيتبعت من مسار تاني: نستناه يخلص، وإلا الترحيب يطلع والورقة لأ
        if (this.testLimitHit && this.busySenders.size) { await sleep(300); continue; }
        if (this.testLimitHit) {
          this.status = 'done';
          this.running = false;
          this.runToken++;
          this.workers.clear();
          this.busySenders.clear();
          break;
        }
        this.waitReason = this.explainWait(snap, cfg);
        await sleep(5000);
        continue;
      }

      this.waitReason = '';
      // ملاحظة: تثبيت رقم ولي الأمر مابيحصلش هنا — بيحصل جوه sendCard بعد ما
      // أول رسالة توصل فعلًا. قبل كده كان بيتحفظ قبل الإرسال، فلو الرسالة فشلت
      // كان ولي الأمر بيتقفل على رقم مابعتش له حاجة.
      this.busySenders.add(picked.sender.id);
      this.inCard.add(picked.sender.id);
      this.attempted.add(picked.g.phone);
      this.workers.set(id, {
        id,
        senderId: picked.sender.id,
        senderName: picked.sender.name || picked.sender.number,
        phone: pretty(picked.g.phone),
        count: picked.g.count,
        since: Date.now()
      });
      try {
        await this.sendCard(picked, snap, cfg, id, token, seq);
      } catch (e) {
        // sendCard بيمسك أخطاء الإرسال بنفسه. اللي بيوصل هنا معناه إن سجل الإرسال
        // نفسه مش بيتكتب، والإرسال من غير سجل = تكرار وتخطي للحد اليومي.
        e.fatal = true;
        throw e;
      } finally {
        this.coolDown(picked.sender.id, cfg);
        this.inCard.delete(picked.sender.id);
        this.busySenders.delete(picked.sender.id);
        this.workers.delete(id);
      }
      // كارت اتقسم على أيام: بيفضل في الجولة عشان الباقي يتبعت بكرة لوحده
      if (picked.partDone) this.attempted.delete(picked.g.phone);

      // فاصل مستقل لكل رقم: كل عامل بياخد انحراف بسيط خاص بيه جوه النطاق،
      // فالأرقام مابتقعش في نفس الإيقاع مع بعض.
      // بند 2.16-2: لو مفيش حد مستحق تاني، بنعلن «خلص» فورًا بعد آخر رسالة
      // (الفاصل بين الرسائل يخص الرسالة الجاية بس، مش نهاية الجولة).
      {
        const after = this.snapshot();
        const stillPending = after.pending.some(g => !this.attempted.has(g.phone));
        if (this.alive(token) && !stillPending && this.workers.size === 0 && this.busySenders.size === 0) {
          this.status = 'done';
          this.running = false;
          this.runToken++;
          this.workers.clear();
          this.busySenders.clear();
          this.waitReason = this.welcomeOnly ? 'مفيش حد مستحق ترحيب دلوقتي' : 'خلص كل المستحقين في الجولة دي';
          break;
        }
      }

      const min = gapMin(cfg);
      const max = Math.max(min, Number(cfg.delays && cfg.delays.max) || 90);
      if (!this.gapBias) this.gapBias = new Map();
      if (!this.gapBias.has(id)) this.gapBias.set(id, 0.85 + Math.random() * 0.3);
      const bias = this.gapBias.get(id);
      const raw = (min + Math.random() * (max - min)) * bias;
      const wait = Math.round(Math.min(max * 1.2, Math.max(min * 0.8, raw)) * 1000);
      let waited = 0;
      while (this.running && token === this.runToken && waited < wait) {
        await sleep(1000);
        waited += 1000;
      }
    }
  },

  async sendCard(picked, snap, cfg, workerId, token, seq) {
    const { g, sender } = picked;
    const budget = picked.budget === undefined ? Infinity : picked.budget;
    const codesToSend = (typeof snap.pendingOf === 'function' ? snap.pendingOf(g) : g.students) || [];
    let studentsOf = codesToSend.map(c => snap.sIdx.get(c)).filter(Boolean);
    // (بند 6 في تقرير 2.4) في «الترحيب فقط» بنجهّز النص من كل أولاده حتى لو الشيتات اتبعتت خلاص
    if (!studentsOf.length && this.welcomeOnly) {
      studentsOf = (g.students || []).map(c => snap.sIdx.get(c)).filter(Boolean);
    }
    if (!studentsOf.length) return;

    if (cfg.testMode && !cfg.testNumber) return;      // تجربة من غير رقم: ممنوع تروح لولي أمر
    const isTest = !!(cfg.testMode && cfg.testNumber);
    if (isTest) this.testDone = (this.testDone || 0) + 1;
    const target = isTest ? cfg.testNumber : g.phone; // الجلسة بتحوّل الرقم لـ LID
    const sess = getSession(sender);
    const senderName = sender.name || sender.number || '';
    const tpl = {
      name: studentsOf.map(s => s.name).join(' و '),
      grade: Array.from(new Set(studentsOf.map(s => s.grade).filter(Boolean))).join(' / '),
      group: Array.from(new Set(studentsOf.map(s => s.group).filter(Boolean))).join(' / '),
      sender: senderName,
      phone: pretty(sender.number || ''),
      count: studentsOf.length
    };

    let sentMsgs = 0;
    let unsureMsgs = 0;
    let welcomeSent = false;
    let welcomeVariantNo = 0;
    let welcomeVariantText = '';
    let welcomeVariantTotal = 0;
    let captionVariantNo = 0;
    let captionVariantTotal = 0;
    const sentCaptions = [];
    let textOnly = false;
    const sentCodes = [];
    const pageLeft = [];       // {code, done, total} — كود اتوقف في نص صفحاته (محتاج إكمال)
    const missing = [];
    // أول رسالة توصل فعلًا هي اللي بتثبّت رقم ولي الأمر. التثبيت قبل الإرسال كان
    // بيقفل ولي الأمر على رقم حتى لو الرسالة فشلت (ومحاولة فاشلة مكانت تستاهل قفل).
    const noteSent = () => {
      if (!isTest && sentMsgs === 1) { safety.noteUse(sender.id); this.failStreak.delete(sender.id); }
      if (sentMsgs !== 1 || isTest) return;
      try { pinGuardian(g.phone, sender.id, 'send'); } catch (e) {}
    };
    try {
      // هل ولي الأمر ده استلم ترحيب قبل كده؟ (لازم نعرف قبل ما نبعت، مش بعد)
      const hadWelcome = !!welcomedInfo(g.phone, sender.id);

      // 1) رسالة الترحيب — بقت في جولة لوحدها بس (بند 2.20.1).
      //    إرسال الشيت مابيبعتش ترحيب أبدًا ومابيتأجلش عشانه.
      //    (في وضع الاختبار: ترحيب واحد بس في التشغيلة كلها عشان رقم الاختبار مايغرقش)
      const w = cfg.welcome || {};
      const wantWelcome = isTest
        ? (!this.testWelcomeSent && !!String(w.text || '').trim())
        : (this.welcomeOnly && welcomeDue(g, cfg, { codesSent: snap.codesSent }, sender.id));
      if (wantWelcome) {
        const wlist = welcomeVariants(cfg);
        welcomeVariantTotal = wlist.length;
        const wIdx = wlist.length
          ? store.nextVariant('welcome', g.phone, { count: wlist.length, avoidLast: hadWelcome })
          : 0;
        welcomeVariantNo = wlist.length ? wIdx + 1 : 0;
        const raw = renderTemplate(wlist[wIdx] || '', tpl);
        const text = raw ? safety.withStopLine(raw) : '';
        welcomeVariantText = text;
        if (text && this.alive(token)) {
          // ترحيب مش مؤكد بيتحسب اتبعت: ضياعه أهون من تكراره. وبيتسجّل قبل ما يطلع،
          // فلو البرنامج اتقفل في اللحظة دي مابيتبعتش تاني.
          const undo = isTest ? null : store.welcomeUndo(sender.id, g.phone);
          if (!isTest) store.markWelcomed(sender.id, g.phone);
          try { await guard.send({ senderId: sender.number || sender.id, phone: target, test: isTest, welcome: true }, () => sess.sendText(target, text)); }
          catch (e) { if (!e.unsure && undo) undo(); if (!e.unsure || isTest) throw e; }
          sentMsgs++;
          noteSent();
          welcomeSent = true;
          if (isTest) this.testWelcomeSent = true;
          await sleep(2500 + Math.random() * 2500);
        }
      }

      // جولة الترحيب (أول أو تاني) مابتبعتش شيتات — ومسار الشيت مابيدخلش هنا خلاص
      const wasWelcomedBefore = hadWelcome;
      const onlyWelcome = this.welcomeOnly;

      // وضع «الترحيب فقط» / الترحيب التاني: نقف هنا — مفيش صور ولا رسالة بديلة،
      // وحالة الشيتات ماتتغيرش
      if (onlyWelcome) {
        if (welcomeSent) {
          store.appendLog({
            ts: Date.now(),
            phone: g.phone,
            senderId: sender.id,
            senderName,
            status: isTest ? 'test' : 'welcome',
            welcome: true,
            welcomeOnly: true,
            repeat: (wasWelcomedBefore && !isTest) || undefined,
            test: isTest || undefined,
            welcomeVariant: welcomeVariantNo || undefined,
            welcomeVariantTotal: welcomeVariantTotal || undefined,
            // بند 2.12-1: في وضع الاختبار بنعرض الصياغة المختارة فعلاً في السجل
            variantText: isTest ? String(welcomeVariantText).slice(0, 300) : undefined,
            testTo: isTest ? cfg.testNumber : undefined,
            codes: [],
            sentCodes: [],
            missing: [],
            messages: sentMsgs,
            worker: workerId
          });
          this.sentThisRun += sentMsgs;
        }
        return;
      }

      // بند 2.17.8 (طلب أحمد): صور نفس الرقم (صفحات الطالب، وابن ورا ابن على نفس
      // الرقم) تتبعت ورا بعض بسرعة — افتراضي نص ثانية. الفاصل الكبير بين رقم ورقم
      // (cfg.delays 40-90 ث) زي ما هو بالحرف، وهو اللي بيحمي من الحظر.
      const gapCfg = Number(cfg.sameNumberGap);
      const sameGapMs = Math.round((Number.isFinite(gapCfg) ? Math.max(0, Math.min(10, gapCfg)) : 0.5) * 1000);

      // بند 2.18: الصفحات اللي وصلت فعلًا في محاولة سابقة ما تتبعتش تاني
      // (فشل جزئي كان بيعيد إرسال كل الصور، وده كان بيزعّج ولي الأمر ويكرر الرسايل)
      const alreadyPages = new Map();
      for (const l of store.readLog()) {
        // أي محاولة (وصلت ولا فشلت) — الصفحات اللي اتبعتت فيها بتتحسب واصلة
        if (l.status !== 'sent' && l.status !== 'partial' && l.status !== 'failed') continue;
        for (const c of (l.captions || [])) {
          if (!c || !c.code) continue;
          if (!alreadyPages.has(c.code)) alreadyPages.set(c.code, new Set());
          alreadyPages.get(c.code).add(Number(c.page) || 1);
        }
      }
      // بند 2.19.2: دفتر الصفحات هو الحقيقة — بيتكتب لحظة وصول كل صفحة،
      // فمش محتاجين نستنى سطر السجل (اللي كان بيضيّع الصفحات لو الإيقاف جه في النص)
      const pagesLedger = (typeof store.pagesDone === 'function' ? store.pagesDone() : {}) || {};
      for (const code of Object.keys(pagesLedger)) {
        if (!alreadyPages.has(code)) alreadyPages.set(code, new Set());
        for (const p of ((pagesLedger[code] && pagesLedger[code].pages) || [])) alreadyPages.get(code).add(Number(p) || 1);
      }
      // الصفحة وصلت؟ (سجل قديم أو دفتر الصفحات)
      const pageAlready = (code, page) => alreadyPages.has(code) && alreadyPages.get(code).has(Number(page) || 1)
        || (typeof store.pageDone === 'function' && store.pageDone(code, page));

      // 2) صور الشيتات — بس اللي لسه ماتبعتتش
      for (let i = 0; i < studentsOf.length; i++) {
        if (!this.alive(token) || sentMsgs >= budget) break;
        const st = studentsOf[i];
        if (snap.codesSent && snap.codesSent.has(st.code)) continue;
        // كل صفحات الطالب (لو عنده أكتر من ورقة في نفس الامتحان) بتتبعت ورا بعض
        const files = (snap.pages && snap.pages.get(st.code)) || (snap.imgs.get(st.code) ? [snap.imgs.get(st.code)] : []);
        if (!files.length) { missing.push(st.code); continue; }

        // الدرجة اتغيرت والإرسال شغال؟ نستنى الرسم الجديد بدل ما نبعت ورقة من غيره
        if (gradingSend.undrawnCodes(st.code).size) { pageLeft.push({ code: st.code, done: 0, total: files.length }); continue; }

        // لو الطالب ده اتصحح، الرسالة بتبقى سطر الدرجة المتفق عليه مع ولي الأمر،
        // والصور اللي بتتبعت هي النسخ المصححة (عليها العلامات والأسباب).
        let gradedPaths = [];
        let gradeText = null;
        try { gradedPaths = gradingSend.gradedFiles(st.code) || []; } catch (e) { gradedPaths = []; }
        try { gradeText = gradingSend.captionFor(st.code); } catch (e) { gradeText = null; }
        let captionBase;
        if (gradeText) {
          captionBase = gradeText;
          captionVariantNo = 0;
          captionVariantTotal = 0;
        } else {
          const caps = captionVariants(cfg);
          const capIdx = caps.length ? store.nextVariant('caption', g.phone, { count: caps.length }) : -1;
          if (capIdx >= 0) { captionVariantNo = capIdx + 1; captionVariantTotal = caps.length; }
          const capTpl = capIdx >= 0 ? caps[capIdx] : '';
          captionBase = capTpl
            ? (tidyCaption(renderTemplate(capTpl, Object.assign({}, tpl, { code: st.code }))) || `شيت ${st.name}\nكود: ${st.code}`)
            : `شيت ${st.name}${st.grade ? ' - ' + st.grade : ''}${st.group ? ' / ' + st.group : ''}\nكود: ${st.code}`;
        }
        const donePages = alreadyPages.get(st.code) || new Set();
        for (let k = 0; k < files.length; k++) {
          if (!this.alive(token) || sentMsgs >= budget) break;
          if (donePages.has(k + 1) || pageAlready(st.code, k + 1)) continue;   // الصفحة دي وصلت قبل كده
          // بند 2.19.2: لو نفس الصفحة في الطريق من محاولة قديمة (إيقاف + بدء فوري)،
          // بنستناها بدل ما نبعت نسخة تانية منها
          const claimKey = st.code + '|' + (k + 1);
          const prior = await this.waitClaim(claimKey, token, seq);
          if (!this.alive(token)) break;
          if (prior) {
            if (prior.done && prior.ok) { donePages.add(k + 1); continue; }   // وصلت من المحاولة اللي في الطريق
            if (!prior.done) break;      // بند 2.19.6: لسه في الطريق — ممنوع نبعت نسخة تانية
            this.claims.delete(claimKey);      // فشلت أو ميتة — نبعت بدالها
          }
          // الصورة المصححة (لو موجودة) هي اللي بتتبعت — مالهاش ختم كود، العلامات عليها
          const graded = gradedPaths[k];
          let sendPath = graded && fs.existsSync(graded) ? graded : path.join(IMAGES_DIR, files[k]);
          if (!(graded && fs.existsSync(graded)) && cfg.stampCode !== false) {
            // ممنوع إرسال صورة من غير ختم: لو التحضير فشل، الورقة ماتتبعتش والسبب يتسجل
            // (قبل كده كان الخطأ بيتكتم والصورة الأصلية بتتبعت من غير كود الطالب)
            const stamped = await prepare(sendPath, st.code, files.length > 1 ? k + 1 : 0);
            if (!stamped || !fs.existsSync(stamped)) {
              throw new Error('مش قادر أجهّز صورة الطالب ' + st.code + ' (' + files[k] + ') — الورقة ماتبعتتش عشان ماتطلعش من غير كود الطالب');
            }
            sendPath = stamped;
          }
          const caption = k === 0 ? captionBase : `ورقة ${k + 1} من ${files.length} — ${st.name}\nكود: ${st.code}`;
          const sig = isTest ? '' : crypto.createHash('md5').update(await fs.promises.readFile(sendPath)).digest('hex');
          if (!this.alive(token)) break;
          // محاولة قديمة للصفحة دي خلصت «مش مؤكد» واحنا مستنيينها: ممنوع تتبعت غير من زرها
          if (!isTest && !this.retryUnsure && store.flightNoted(st.code, k + 1)) break;
          const claim = this.newClaim(claimKey, seq, sender.id);
          let delivered = false;
          try {
            const messageId = isTest ? undefined : store.beginPage(st.code, k + 1, { senderId: sender.id, phone: g.phone, sig });
            await guard.send({ senderId: sender.number || sender.id, phone: target, test: isTest, code: st.code }, () => sess.sendImage(target, sendPath, caption, messageId));
            delivered = true;
            claim.ok = true;
            // بند 2.19.2: بنسجّل الصفحة لحظة وصولها — لو الإيقاف جه بعدها
            // الباقي بس اللي هيتعاد، والطالب مايتعلّمش «اتبعت» وهو ناقص
            if (!isTest && typeof store.markPageDone === 'function') store.markPageDone(st.code, k + 1);
            if (!isTest) store.endPage(st.code, k + 1);
          } catch (e) {
            // وصلت بس تسجيلها على القرص فشل: مش «فشل»، وإلا هتتبعت تاني
            if (delivered && e) e.unsure = true;
            if (!isTest) {
              if (e && e.unsure) { unsureMsgs = 1; store.noteFlight(st.code, k + 1); try { pinGuardian(g.phone, sender.id, 'send'); } catch (e2) {} }
              else if (!store.flightNoted(st.code, k + 1)) store.endPage(st.code, k + 1);   // المش مؤكد بيفضل محمي
            }
            throw e;
          } finally {
            claim.done = true;
            if (claim.resolve) claim.resolve();
          }
          donePages.add(k + 1);
          // بند 2.16-3 + 2.18: بنسجّل الكابشن بعد ما الصورة تتبعت فعلًا (عشان لو
          // الإرسال فشل مايتحسبش إنها وصلت وتتبعت تاني في إعادة المحاولة)
          if (sentCaptions.length < 40) sentCaptions.push({ code: st.code, page: k + 1, text: String(caption) });
          sentMsgs++;
          noteSent();
          if (k < files.length - 1) await sleep(sameGapMs + Math.round(Math.random() * Math.max(200, sameGapMs * 0.5)));
        }
        // الكود مابيتحسبش «اتبعت» غير لما كل صفحاته تكون وصلت
        const doneCount = files.reduce((n, f, idx) => n + (donePages.has(idx + 1) || pageAlready(st.code, idx + 1) ? 1 : 0), 0);
        if (doneCount >= files.length) {
          sentCodes.push(st.code);
        } else {
          pageLeft.push({ code: st.code, done: doneCount, total: files.length });
        }
        if (i < studentsOf.length - 1) {
          await sleep(sameGapMs + Math.round(Math.random() * Math.max(200, sameGapMs * 0.5)));
        }
      }
      // 3) مفيش أي صورة: رسالة بديلة بدل ما المحاولة تفشل
      if (!sentCodes.length && !pageLeft.length) {
        const fallback = renderTemplate(cfg.missingImageText || '', tpl);
        if (missing.length && fallback) {
          await guard.send({ senderId: sender.number || sender.id, phone: target, test: isTest }, () => sess.sendText(target, fallback));
          sentMsgs++;
          noteSent();
          textOnly = true;
        } else if (!sentMsgs) {
          throw new Error('مفيش صورة للكود: ' + (missing.join(', ') || codesToSend.join(', ')));
        }
      }

      // بند 2.19.2: لو الطالب اتوقف في نص صفحاته (إيقاف أو انقطاع)، السطر بيتسجّل
      // «ناقص» بسبب واضح — مش «تم» — والباقي هيكمل أول ما الإرسال يرجع
      const leftText = pageLeft.map(x => x.code + ' ' + x.done + '/' + x.total).join(' , ');
      const stoppedMid = pageLeft.length > 0;
      store.appendLog({
        ts: Date.now(),
        phone: g.phone,
        senderId: sender.id,
        senderName,
        // وضع التجربة بيتسجّل لوحده، عشان مايتحسبش "تم الإرسال" لولي الأمر الحقيقي
        status: isTest ? 'test' : (textOnly ? 'textonly' : ((missing.length || stoppedMid) ? 'partial' : 'sent')),
        // السطر ده فيه تفصيل صفحات — حالة الكود بتتحسب منه هو ومن دفتر الصفحات
        pageAware: isTest ? undefined : 1,
        welcome: welcomeSent || undefined,
        test: isTest || undefined,
        testTo: isTest ? cfg.testNumber : undefined,
        welcomeVariant: welcomeVariantNo || undefined,
        welcomeVariantTotal: welcomeVariantTotal || undefined,
        variantText: isTest && welcomeVariantText ? String(welcomeVariantText).slice(0, 300) : undefined,
        captionVariant: captionVariantNo || undefined,
        captionVariantTotal: captionVariantTotal || undefined,
        captions: sentCaptions.length ? sentCaptions : undefined,
        welcomeText: welcomeSent && welcomeVariantText ? String(welcomeVariantText).slice(0, 500) : undefined,
        codes: codesToSend,
        sentCodes,
        pageLeft: stoppedMid ? pageLeft : undefined,
        missing,
        messages: sentMsgs,
        worker: workerId,
        error: isTest ? undefined : (textOnly ? 'مفيش صور — اتبعتت رسالة بس'
          : (stoppedMid ? ('ناقص — محتاج إكمال: ' + leftText + ' ' + (sentMsgs >= budget ? '(وصل الحد اليومي، والباقي هيتبعت بكرة)' : '(اتوقف في نص الصفحات، والباقي هيكمل لما ترجّع الإرسال)'))
            : (missing.length ? ('ناقص صور: ' + missing.join(', ')) : undefined)))
      });
      this.sentThisRun += sentMsgs;
      picked.partDone = budget !== Infinity && sentMsgs > 0;
    } catch (e) {
      store.appendLog({
        ts: Date.now(),
        phone: g.phone,
        senderId: sender.id,
        senderName,
        // فشل وضع التجربة بيتسجّل لوحده عشان مايلوّثش سجل الفشل الحقيقي.
        // رفض قفل الأمان مش فشل: ولي الأمر بيفضل مستحق في «ابدأ» الجاي
        status: isTest ? 'testfailed' : (e && e.guard ? (sentMsgs ? 'partial' : 'deferred') : 'failed'),
        deferred: e && e.guard && !sentMsgs ? true : undefined,
        reason: e && e.guard ? String(e.message) : undefined,
        pageAware: isTest ? undefined : 1,
        test: isTest || undefined,
        testTo: isTest ? cfg.testNumber : undefined,
        welcome: welcomeSent || undefined,
        codes: codesToSend,
        sentCodes,
        pageLeft: pageLeft.length ? pageLeft : undefined,
        captions: sentCaptions.length ? sentCaptions : undefined,
        error: String((e && e.message) || e),
        unsure: unsureMsgs ? true : undefined,
        messages: sentMsgs + unsureMsgs,   // الحد اليومي بيحسب المش مؤكد كأنه وصل
        worker: workerId
      });
      if (!isTest && !(e && e.guard)) this.failedThisRun++;
      if (e && e.stopAll) { this.pause(); this.status = 'error'; this.waitReason = '⛔ ' + e.message; }
      if (!isTest && !(e && e.guard) && !/مش موجود على واتساب|مفيش صورة/.test(String((e && e.message) || e))) this.failStreak.set(sender.id, (this.failStreak.get(sender.id) || 0) + 1);
      this.lastError = String((e && e.message) || e);
    }
  }
};

module.exports = {
  checkFlights,
  engine, buildStatus, imageMap, imageMatch, imageAmbiguous, imageFiles, resolveAssign, pinGuardian, buildGuardians,
  todayKey, sentTodayBySender, todayGuardiansBySender, autoAssignGuardians, IMAGES_DIR, groupKeyOf, scopeKeys, imagePages, pagesMap,
  renderTemplate, codesState, welcomeDue, welcomeRepeatDue, welcomedInfo, isIgnored, assignInfo,
  clearLogKeepToday, pagesDelivered, pagesNeeded, codeComplete,
  welcomeVariants, captionVariants, tidyCaption
};

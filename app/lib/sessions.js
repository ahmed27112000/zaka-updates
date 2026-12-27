const fs = require('fs');
const path = require('path');
const pino = require('pino');

// مكتبة واتساب 7.x بقت ESM، وnode المضمّن مع البرنامج (20) مش بيعرف يعمل require لـESM.
// فبنحمّلها بـimport() (شغال من CJS)، ولو فشلت بنرجع لنسخة 6 المحفوظة جنبها (baileys-legacy6).
let baileys = null;
let baileysSource = '';
let makeWASocket = null;
let useMultiFileAuthState = null;
let DisconnectReason = {};
let Browsers = null;
let fetchLatestBaileysVersion = null;
let FALLBACK_VERSION = [2, 3000, 1043857760];

function pick(mod, key) {
  if (!mod) return undefined;
  if (typeof mod[key] !== 'undefined') return mod[key];
  if (mod.default && typeof mod.default[key] !== 'undefined') return mod.default[key];
  return undefined;
}

async function initBaileys() {
  if (baileys) return baileys;
  let mod = null;
  try {
    mod = await import('@whiskeysockets/baileys');
    baileysSource = 'baileys-7';
  } catch (e) {
    mod = null;
  }
  if (!mod || typeof pick(mod, 'makeWASocket') !== 'function') {
    // النسخة الاحتياطية 6.7.22 نفسها ESM، فبنجرّب require الأول (لو فيه نسخة قديمة CJS)
    // وبعدها import(). الاتنين شغالين على node 20 المضمّن.
    let firstErr = null;
    try {
      mod = require('@whiskeysockets/baileys-legacy6');
      baileysSource = 'baileys-6';
    } catch (e) {
      firstErr = e;
      try {
        mod = await import('@whiskeysockets/baileys-legacy6');
        baileysSource = 'baileys-6';
      } catch (e2) {
        throw new Error('مش عارف أحمّل مكتبة واتساب (لا 7 ولا النسخة الاحتياطية): '
          + (e2 && e2.message ? e2.message : e2) + ' | الأول: ' + (firstErr && firstErr.message ? firstErr.message : firstErr));
      }
    }
  }
  baileys = (mod && mod.default && typeof mod.makeWASocket === 'undefined')
    ? Object.assign({}, mod.default, mod)
    : mod;
  makeWASocket = pick(baileys, 'makeWASocket') || baileys.default;
  useMultiFileAuthState = pick(baileys, 'useMultiFileAuthState');
  DisconnectReason = pick(baileys, 'DisconnectReason') || {};
  Browsers = pick(baileys, 'Browsers') || { ubuntu: () => undefined };
  fetchLatestBaileysVersion = pick(baileys, 'fetchLatestBaileysVersion');
  FALLBACK_VERSION = computeFallback();
  initStopCodes();
  return baileys;
}

const SESSIONS_DIR = require('./store').dataDir('sessions');
const proxyLib = require('./proxy');
const replies = require('./replies');
const safety = require('./safety');
const jidmap = require('./jidmap');
const logger = pino({ level: 'silent' });

let waVersion = null;
let versionSource = '';

// النسخة الاحتياطية بتتقرأ من ملف المكتبة نفسها وقت التشغيل،
// فأول ما نحدّث مكتبة واتساب في أي إصدار النسخة الاحتياطية بتتحدّث معاها لوحدها
// (قبل كده كان رقم مكتوب في الكود وبيقصر فيبقى سبب رسالة 405).
// آخر قيمة معروفة شغالة (من أحدث نسخة 6.x من المكتبة) — آخر حل بس
const KNOWN_GOOD = [2, 3000, 1043857760];

function bundledVersion() {
  try {
    const p = require.resolve('@whiskeysockets/baileys/lib/Defaults/baileys-version.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const v = Array.isArray(j) ? j : j && j.version;
    if (Array.isArray(v) && v.length === 3 && v.every(n => Number(n) > 0)) return v;
  } catch (e) {}
  try {
    const p2 = require.resolve('@whiskeysockets/baileys/lib/Defaults/baileys-version');
    const j2 = require(p2);
    const v2 = j2 && j2.version;
    if (Array.isArray(v2) && v2.length === 3) return v2;
  } catch (e) {}
  return null;
}

// بناخد الأحدث بين: نسخة المكتبة المضمنة، ونسخة المكتبة اللي شايلها الكود، وآخر قيمة معروفة شغالة.
function newerOf(a, b) {
  if (!validVersion(a)) return validVersion(b) ? b.slice() : null;
  if (!validVersion(b)) return a.slice();
  for (let i = 0; i < 3; i++) {
    const x = Number(a[i]), y = Number(b[i]);
    if (x !== y) return x > y ? a.slice() : b.slice();
  }
  return a.slice();
}

function computeFallback() {
  let v = KNOWN_GOOD.slice();
  try { v = newerOf(v, bundledVersion()); } catch (e) {}
  try { v = newerOf(v, baileys && baileys.DEFAULT_CONNECTION_CONFIG && baileys.DEFAULT_CONNECTION_CONFIG.version); } catch (e) {}
  return v;
}

const VERSION_FILE = () => require('path').join(require('./store').DATA, 'wa-version.json');

function validVersion(v) {
  return Array.isArray(v) && v.length === 3 && v.every(n => Number(n) > 0);
}

// آخر نسخة نجحت عند المستخدم — بتتحفظ عشان لو النت قطع أو المصادر محجوبة
function readSavedVersion() {
  try {
    const j = JSON.parse(fs.readFileSync(VERSION_FILE(), 'utf8'));
    if (validVersion(j && j.version)) return j;
  } catch (e) {}
  return null;
}

function saveVersion(v, source) {
  try {
    fs.writeFileSync(VERSION_FILE(), JSON.stringify({ version: v, source: source, at: Date.now() }, null, 1));
  } catch (e) {}
}

// مصدر بديل: ملف النسخة في مستودع المكتبة على GitHub
function fetchGithubVersion(ms) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(t); err ? reject(err) : resolve(val); };
    const t = setTimeout(() => finish(new Error('انتهت المهلة')), ms || 5000);
    try {
      const https = require('https');
      const req = https.get(
        'https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/baileys-version.json',
        { timeout: ms || 5000 },
        (res) => {
          let body = '';
          res.on('data', (c) => { body += c; if (body.length > 5000) req.destroy(); });
          res.on('end', () => {
            try { finish(null, JSON.parse(body).version); } catch (e) { finish(e); }
          });
        }
      );
      req.on('error', finish);
      req.on('timeout', () => { req.destroy(); finish(new Error('انتهت المهلة')); });
    } catch (e) { finish(e); }
  });
}

// جلب نسخة واتساب من السيرفر بمهلة: لو النت بطيء/محجوب، مانعلّقش الربط
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('انتهت المهلة')), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

// ترتيب المحاولات: واتساب الرسمي ← GitHub ← آخر نسخة نجحت عند المستخدم ← نسخة المكتبة
async function getVersion() {
  if (waVersion) return waVersion;
  try {
    const v = await withTimeout(fetchLatestBaileysVersion(), 5000);
    if (validVersion(v && v.version)) {
      waVersion = v.version;
      versionSource = 'server';
      saveVersion(waVersion, 'server');
      return waVersion;
    }
  } catch (e) { /* مهلة أو سيرفر محجوب */ }
  try {
    const v = await fetchGithubVersion(5000);
    if (validVersion(v)) {
      waVersion = v;
      versionSource = 'github';
      saveVersion(waVersion, 'github');
      return waVersion;
    }
  } catch (e) { /* المصدر البديل كمان مش متاح */ }
  const saved = readSavedVersion();
  if (saved) {
    waVersion = saved.version;
    versionSource = 'saved';
    return waVersion;
  }
  waVersion = FALLBACK_VERSION;
  versionSource = 'bundled';
  return waVersion;
}

// نبضة كل 30 ثانية: لو الجهاز نام أو الاتصال وقع من غير ما واتساب يبلّغ، بنلقطها ونعيد الربط.
const WATCHDOG_MS = 30 * 1000;
// لو عدّى أكتر من دقيقتين بين نبضتين، يعني الجهاز كان في وضع السكون (sleep).
const SLEEP_JUMP_MS = 2 * 60 * 1000;
// لو الاتصال قعد "بيتصل" أكتر من 90 ثانية من غير نتيجة، نعيد المحاولة.
const CONNECT_STUCK_MS = 90 * 1000;

const STOP_CODES = new Set();
function initStopCodes() {
  STOP_CODES.clear();
  [
    DisconnectReason.loggedOut,
    DisconnectReason.badSession,
    DisconnectReason.multideviceMismatch,
    DisconnectReason.forbidden,
    DisconnectReason.connectionReplaced
  ].forEach(c => { if (c !== undefined) STOP_CODES.add(c); });
}

function stopMessage(code) {
  if (code === DisconnectReason.loggedOut) return 'الرقم اتفصل من واتساب (تسجيل خروج) — اضغط «فصل» ثم «ربط» تاني.';
  if (code === DisconnectReason.badSession) return 'جلسة الواتساب باظت — اضغط «فصل» ثم «ربط» من جديد.';
  if (code === DisconnectReason.multideviceMismatch) return 'الجهاز مش متوافق مع نسخة واتساب — حدّث واتساب على الموبايل واربط تاني.';
  if (code === DisconnectReason.forbidden) return 'واتساب رفض الرقم (غالبًا محظور أو موقوف) — جرّب رقم تاني.';
  if (code === DisconnectReason.connectionReplaced) return 'الرقم اتفتح من جهاز تاني — سيب البرنامج شغال على جهاز واحد بس، أو اربط تاني.';
  return 'الاتصال وقف — اضغط «ربط» من جديد.';
}

class Session {
  constructor(id, number) {
    this.id = id;
    this.number = String(number).replace(/[^\d]/g, '');
    this.status = 'disconnected';   // disconnected | connecting | code | connected | loggedout
    this.code = null;
    this.error = '';
    this.sock = null;
    this.authDir = path.join(SESSIONS_DIR, id);
    this.me = null;
    this.sentToday = 0;
    this.lastSendAt = 0;
    this.closing = false;
    this._gen = 0;
    this._connecting = null;
    this.wantConnected = false;
    this.askedCode = false;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.reconnects = 0;
    this.lastAlive = 0;
    this.connectStartedAt = 0;
    this.lastStopReason = '';
    this.watchdog = null;
  }

  snapshot() {
    return {
      id: this.id, number: this.number, status: this.status,
      code: this.code, error: this.error, me: this.me,
      sentToday: this.sentToday, reconnects: this.reconnects,
      lastAlive: this.lastAlive || null
    };
  }

  _clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _stopWatchdog() {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }

  _socketAlive() {
    const s = this.sock;
    if (!s) return false;
    try {
      const ws = s.ws;
      if (ws && typeof ws.isOpen === 'boolean') return ws.isOpen;
      if (ws && typeof ws.readyState === 'number') return ws.readyState === 1;
      return !!s.user;
    } catch (e) {
      return false;
    }
  }

  _startWatchdog() {
    if (this.watchdog) return;
    this._lastTick = Date.now();
    this.watchdog = setInterval(() => this._tick(), WATCHDOG_MS);
    if (this.watchdog.unref) this.watchdog.unref();
  }

  _tick() {
    const now = Date.now();
    const gap = now - (this._lastTick || now);
    this._lastTick = now;
    if (!this.wantConnected) return;

    // الجهاز كان في وضع السكون (أو البرنامج كان متجمّد) — الاتصال ميت أكيد
    if (gap > SLEEP_JUMP_MS) {
      this._reconnect('الجهاز كان في وضع السكون — إعادة ربط', true);
      return;
    }
    if (this.status === 'connected') {
      if (!this._socketAlive()) {
        this._reconnect('الاتصال بالواتساب وقع — إعادة ربط');
      } else {
        this.lastAlive = now;
      }
      return;
    }
    // "بيتصل" من غير نتيجة لوقت طويل
    if ((this.status === 'connecting' || this.status === 'disconnected') &&
        this.connectStartedAt && now - this.connectStartedAt > CONNECT_STUCK_MS) {
      this._reconnect('الاتصال واقف من غير استجابة — إعادة ربط', true);
    }
  }

  _reconnect(reason, force) {
    if (!this.wantConnected || this.closing) return;
    if (this.reconnectTimer) return;
    if (force) {
      try { if (this.sock) this.sock.end(undefined); } catch (e) {}
      this.sock = null;
    }
    this.error = reason;
    this.lastStopReason = reason;
    this.status = 'connecting';
    const delay = Math.min(60000, 4000 * Math.pow(2, Math.min(this.reconnectAttempts, 4)));
    this.reconnectAttempts++;
    this.reconnects++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((e) => {
        this.error = 'فشل إعادة الربط: ' + ((e && e.message) || e);
      });
    }, delay);
    if (this.reconnectTimer.unref) this.reconnectTimer.unref();
  }

  // ربط واحد في المرة: ضغطتين «ربط» (أو زر + مراقب الاتصال) كانوا بيفتحوا اتصالين
  // لنفس الرقم. وأي فصل بيزوّد الرقم المتسلسل، فالربط اللي لسه في الطريق بيقف.
  connect() {
    if (this._connecting) return this._connecting;
    const gen = this._gen;
    const p = this._connect(gen).finally(() => { if (this._connecting === p) this._connecting = null; });
    this._connecting = p;
    return p;
  }

  _cancelConnect() { this._gen++; this._connecting = null; }

  async _connect(gen) {
    const cancelled = () => gen !== this._gen;
    this.wantConnected = true;
    this.closing = false;
    this._clearReconnect();

    // نقفل أي سوكيت قديم الأول (كان بيسيب سوكيتات مفتوحة مع كل إعادة محاولة)
    const old = this.sock;
    this.sock = null;
    if (old) {
      try {
        old.ev.removeAllListeners('connection.update');
        old.ev.removeAllListeners('creds.update');
      } catch (e) {}
      try { old.end(undefined); } catch (e) {}
    }

    fs.mkdirSync(this.authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    if (cancelled()) return this.snapshot();
    const version = await getVersion();
    if (cancelled()) return this.snapshot();

    this.status = 'connecting';
    this.connectStartedAt = Date.now();
    this.askedCode = false;
    if (this.error && this.reconnectAttempts === 0) this.error = '';

    // بند 2.13: لو الرقم له بروكسي، بنفحصه فحص سريع الأول وبعدها بنمرّر الاتصال والميديا عليه.
    // لو البروكسي غلط بنقف فورًا برسالة واضحة — مش بنعلّق الرقم ولا بنتصل مباشر من غير ما تعرف.
    const proxyUrl = this._proxyUrl();
    let wsAgent = null;
    let httpDispatcher = null;
    if (proxyUrl) {
      const chk = proxyLib.parseProxy(proxyUrl);
      if (!chk.ok) {
        this.status = 'disconnected';
        this.error = 'البروكسي: ' + chk.error;
        return this.snapshot();
      }
      this.status = 'connecting';
      this.error = 'بختبر البروكسي قبل الاتصال…';
      const pre = await proxyLib.testProxy(proxyUrl, 8000);
      if (cancelled()) return this.snapshot();
      if (!pre.ok) {
        this.status = 'disconnected';
        this.error = 'البروكسي مش شغال: ' + String(pre.error || 'مفيش رد') + ' — الرقم مابيتصلش لحد ما تصلّحه أو تفضّي خانة البروكسي.';
        return this.snapshot();
      }
      try {
        wsAgent = proxyLib.wsAgent(proxyUrl);
        httpDispatcher = proxyLib.httpDispatcher(proxyUrl);
      } catch (e) {
        this.status = 'disconnected';
        this.error = 'مش عارف أجهّز البروكسي: ' + String((e && e.message) || e);
        return this.snapshot();
      }
      this.error = '';
    }
    this.proxy = proxyUrl;

    const sock = makeWASocket({
      version,
      agent: wsAgent || undefined,
      options: httpDispatcher ? { dispatcher: httpDispatcher } : undefined,
      auth: { creds: state.creds, keys: state.keys },
      logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      defaultQueryTimeoutMs: 60000,
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 25000,
      retryRequestDelayMs: 250
    });
    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (u) => this._onUpdate(sock, u, state));
    sock.ev.on('messages.upsert', (ev) => this._onIncoming(sock, ev));
    // تأكيد السيرفر لكل رسالة، وتأكيد الوصول المتأخر (بييجي بعد رجوع النت)
    if (sock.ws && typeof sock.ws.on === 'function') {
      sock.ws.on('CB:ack,class:message', (n) => { const a = (n && n.attrs) || {}; if (!a.edit) this._acked(a.id, a.error); });
    }
    sock.ev.on('messages.update', (list) => {
      for (const m of (list || [])) if (m && m.key && m.key.fromMe && m.update && Number(m.update.status) >= 2) this._acked(m.key.id);
    });
    this._startWatchdog();

    return this.snapshot();
  }

  // بند 2.13: بروكسي الرقم (فاضي = اتصال مباشر زي الأول)
  _proxyUrl() {
    try {
      const cfg = require('./store').config();
      const s = (cfg.senders || []).find(x => x.id === this.id);
      return s && s.proxy ? String(s.proxy).trim() : '';
    } catch (e) { return ''; }
  }

  // رقم ولي الأمر من رسالة جاية (بنستبعد الجروبات والحالات)
  _phoneFromMessage(m) {
    const cands = [
      m && m.key && m.key.remoteJid,
      m && m.key && m.key.remoteJidAlt,
      m && m.participant,
      m && m.key && m.key.participant
    ].filter(Boolean).map(String);

    // لو الرسالة فيها الرقم والـ LID مع بعض، نتعلم الربط
    const pn = cands.find(j => j.endsWith('@s.whatsapp.net'));
    const lid = cands.find(j => j.endsWith('@lid'));
    if (pn && lid) jidmap.learn(pn.split('@')[0], lid);

    if (pn) return pn.split('@')[0].replace(/\D/g, '');
    if (lid) {
      const known = jidmap.phoneForLid(lid);
      if (known) return known;
    }
    for (const j of cands) {
      if (j.endsWith('@g.us') || j.endsWith('@broadcast') || j.endsWith('@lid') || j.endsWith('@newsletter')) continue;
      const d = j.split('@')[0].replace(/\D/g, '');
      if (d) return d;
    }
    return '';
  }

  // بيرجّع العنوان اللي نبعت عليه: LID لو عرفناه، وإلا رقم الموبايل
  async resolveTarget(phone) {
    const p = String(phone || '').replace(/\D/g, '');
    if (!p) throw new Error('رقم فاضي');
    if (!this.sock || this.status !== 'connected') throw new Error('الرقم غير متصل');

    const cached = jidmap.get(p);
    if (cached && cached.lid && jidmap.isFresh(cached)) return cached.lid;
    if (cached && cached.exists === false && jidmap.isFresh(cached)) {
      throw new Error('الرقم مش موجود على واتساب');
    }

    // الفحص فشل = مانعرفش الرقم صح ولا لأ، فمابنبعتش (الإرسال لأرقام مش موجودة من أقوى
    // علامات الـspam). والقايمة الفاضية معناها إن واتساب رد إن الرقم مش مسجّل.
    let list = null;
    try { list = await this.sock.onWhatsApp(p); } catch (e) { list = null; }
    if (!Array.isArray(list)) throw new Error('فحص الرقم على واتساب فشل — هيتحاول تاني مع «إعادة محاولة الفاشل»');
    if (!list.length) {
      jidmap.set(p, { lid: null, exists: false });
      throw new Error('الرقم مش موجود على واتساب');
    }
    const hit = (Array.isArray(list) ? list : []).find(x => x && String(x.jid || '').startsWith(p));
    if (hit && hit.exists) {
      jidmap.set(p, { lid: hit.lid || null, exists: true });
      return jidmap.lidJid(hit.lid) || (p + '@s.whatsapp.net');
    }
    if (hit && hit.exists === false) {
      jidmap.set(p, { lid: null, exists: false });
      throw new Error('الرقم مش موجود على واتساب');
    }
    // مفيش نتيجة من الفحص — بنجرّب رقم الموبايل زي الأول
    return p + '@s.whatsapp.net';
  }

  async _target(jidOrPhone) {
    const s = String(jidOrPhone || '');
    if (s.includes('@')) return s;
    return this.resolveTarget(s);
  }

  _textOf(m) {
    const msg = m && m.message;
    if (!msg) return '';
    return msg.conversation
      || (msg.extendedTextMessage && msg.extendedTextMessage.text)
      || (msg.imageMessage && (msg.imageMessage.caption || '[صورة]'))
      || (msg.documentMessage && '[ملف]')
      || (msg.audioMessage && '[رسالة صوتية]')
      || (msg.videoMessage && '[فيديو]')
      || '';
  }

  // أرقام أولياء الأمور الحاليين (كاش 30 ثانية) — عشان مانحسبش أي حد يراسل الرقم
  _guardianPhones() {
    const now = Date.now();
    if (this._gCache && now - (this._gAt || 0) < 30000) return this._gCache;
    try {
      const store = require('./store');
      const { buildGuardians } = require('./data');
      this._gCache = new Set(buildGuardians(store.students()).map(g => g.phone));
    } catch (e) {
      this._gCache = new Set();
    }
    this._gAt = now;
    return this._gCache;
  }

  // بنسجّل الردود الجاية من أولياء الأمور بس (عشان تقرير «رد؟» وسجل الإرسال)
  _onIncoming(sock, ev) {
    if (sock !== this.sock) return;
    try {
      const list = (ev && ev.messages) || [];
      for (const m of list) {
        if (!m || !m.key) continue;
        if (m.key.fromMe) continue;
        const phone = this._phoneFromMessage(m);
        if (!phone) continue;
        // مفيش بيانات طلاب؟ مانسجّلش أي رد خالص (بند 5 في تقرير 2.4)
        const known = this._guardianPhones();
        if (!known.size) continue;
        // أي حد مش ولي أمر (صاحب محل، رقم غلط، صديق) مايتحسبش "رد"
        if (!known.has(phone)) continue;
        // وقت الرسالة نفسها (مش وقت ما البرنامج شافها بعد إعادة الاتصال)
        const ts = Number(m.messageTimestamp || 0);
        const when = ts > 0 ? (ts > 1e12 ? ts : ts * 1000) : Date.now();
        const text = this._textOf(m);
        replies.record(phone, when, text, this.id);
        if (safety.isStopText(text)) safety.setOut(phone, true, text);   // طلب وقف الرسايل
      }
    } catch (e) { /* مايوقفش البرنامج لو رسالة غريبة */ }
  }

  async _onUpdate(sock, u, state) {
    if (sock !== this.sock) return; // حدث قديم من سوكيت اتقفل
    const { connection, lastDisconnect, qr } = u;

    if (qr && !state.creds.registered && !this.askedCode) {
      this.askedCode = true;
      try {
        const raw = await sock.requestPairingCode(this.number);
        this.code = String(raw || '').match(/.{1,4}/g)?.join('-') || raw;
        this.status = 'code';
        this.error = '';
      } catch (e) {
        this.error = 'تعذر توليد كود الربط: ' + ((e && e.message) || e);
        this.status = 'disconnected';
        this._reconnect('تعذر توليد كود الربط');
      }
    }

    if (connection === 'open') {
      this.status = 'connected';
      this.code = null;
      this.error = '';
      this.reconnectAttempts = 0;
      this.lastAlive = Date.now();
      try { this.me = sock.user && sock.user.id ? String(sock.user.id).split(':')[0] : this.number; } catch (e) {}
      return;
    }

    if (connection === 'close') {
      const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
        ? lastDisconnect.error.output.statusCode : 0;

      if (STOP_CODES.has(code)) {
        if (code === DisconnectReason.forbidden) this.forbiddenAt = Date.now();   // المحرك بيوقف كل الأرقام
        this.wantConnected = false;
        this._clearReconnect();
        this.status = 'loggedout';
        this.error = stopMessage(code);
        this.lastStopReason = this.error;
        try { if (this.sock) this.sock.end(undefined); } catch (e) {}
        this.sock = null;
        return;
      }

      if (code === 405) {
        this.error = 'واتساب رفض نسخة المكتبة (405) — اقفل البرنامج وافتحه تاني، ولو كرر، نزّل آخر تحديث للبرنامج';
      }
      this.status = 'connecting';
      this._reconnect('انقطع الاتصال' + (code ? ' (' + code + ')' : '') + ' — إعادة ربط');
    }
  }

  _acked(id, error) {
    if (!id) return;
    const w = acks.get(id);
    if (w) { w(error); return; }
    if (!error && onLateAck) { try { onLateAck(id); } catch (e) {} }
  }

  // الرسالة مابتتحسبش وصلت غير لما سيرفر واتساب يأكدها. sendMessage بترجع أول ما
  // الرسالة تطلع من الجهاز، فلو النت فصل ساعتها محدش كان بيعرف وصلت ولا لأ.
  // unsure = طلعت ومفيش تأكيد؛ refused = واتساب رفضها (يعني أكيد ماوصلتش).
  async _sendAcked(jid, content, messageId) {
    const sock = this.sock;
    const id = messageId || ('3EB0' + require('crypto').randomBytes(9).toString('hex').toUpperCase());
    let timer = null;
    const answer = new Promise((resolve) => { acks.set(id, (error) => resolve({ error })); });
    try {
      try { await sock.sendMessage(jid, content, { messageId: id }); }
      catch (e) {
        // الخطأين دول بييجوا قبل ما الرسالة تطلع أصلًا، فإعادتها مابتكررش حاجة
        if (/^Connection Closed$|upload failed/i.test(String((e && e.message) || ''))) throw new Error('النت فصل قبل ما الورقة تطلع — ماوصلتش');
        const x = new Error('مش مؤكد إنها وصلت (' + String((e && e.message) || e).slice(0, 120) + '). اسأل ولي الأمر قبل ما تعيدها');
        x.unsure = true;
        throw x;
      }
      const until = Date.now() + ACK_MS;
      const lost = new Promise((resolve) => {
        timer = setInterval(() => {
          if (Date.now() > until || this.sock !== sock || this.status !== 'connected') resolve({ lost: true });
        }, 250);
      });
      const r = await Promise.race([answer, lost]);
      if (r.lost) { const e = new Error('مش مؤكد إنها وصلت — النت فصل قبل رد واتساب. اسأل ولي الأمر قبل ما تعيدها'); e.unsure = true; throw e; }
      if (r.error) { const e = new Error('واتساب رفض الرسالة (' + r.error + ')'); e.refused = true; throw e; }
    } finally { clearInterval(timer); acks.delete(id); }
  }

  async sendImage(jidOrPhone, filePath, caption, messageId) {
    if (!this.sock || this.status !== 'connected') throw new Error('الرقم غير متصل');
    const jid = await this._target(jidOrPhone);
    try { await this.sock.sendPresenceUpdate('composing', jid); } catch (e) {}
    await this._sendAcked(jid, { image: { url: filePath }, caption: caption || '' }, messageId);
    this.sentToday++;
    this.lastSendAt = Date.now();
    this.lastAlive = Date.now();
  }

  async sendText(jidOrPhone, text) {
    if (!this.sock || this.status !== 'connected') throw new Error('الرقم غير متصل');
    const jid = await this._target(jidOrPhone);
    await this._sendAcked(jid, { text });
    this.lastAlive = Date.now();
  }

  async logout() {
    this._cancelConnect();
    this.closing = true;
    this.wantConnected = false;
    this._clearReconnect();
    this._stopWatchdog();
    try { if (this.sock) await this.sock.logout(); } catch (e) {}
    try { if (this.sock) this.sock.end(undefined); } catch (e) {}
    this.sock = null;
    this.status = 'disconnected';
    this.me = null;
    this.code = null;
    this.error = '';
    this.reconnectAttempts = 0;
    try { fs.rmSync(this.authDir, { recursive: true, force: true }); } catch (e) {}
    this.closing = false;
  }

  disconnect() {
    this._cancelConnect();
    this.closing = true;
    this.wantConnected = false;
    this._clearReconnect();
    this._stopWatchdog();
    try { if (this.sock) this.sock.end(undefined); } catch (e) {}
    this.sock = null;
    this.status = 'disconnected';
    setTimeout(() => { this.closing = false; }, 1000);
  }
}

const sessions = new Map();
const ACK_MS = 30000;
const acks = new Map();      // رقم الرسالة → اللي مستني تأكيدها
let onLateAck = null;
function setLateAck(fn) { onLateAck = fn; }

function getSession(sender) {
  let s = sessions.get(sender.id);
  if (!s) {
    s = new Session(sender.id, sender.number);
    sessions.set(sender.id, s);
  }
  return s;
}

function allSessions() { return Array.from(sessions.values()); }

// إعادة توصيل الأرقام المحفوظة اللي ليها جلسة مسجلة
async function autoRestore(senders) {
  for (const s of senders) {
    // الرقم المعطّل مايتصلش لوحده عند فتح البرنامج — بيفضل معطّل لحد ما المستخدم يشغّله
    if (s.active === false) continue;
    const dir = path.join(SESSIONS_DIR, s.id);
    if (fs.existsSync(path.join(dir, 'creds.json'))) {
      try {
        const sess = getSession(s);
        await sess.connect();
      } catch (e) {}
    }
  }
}

module.exports = { setLateAck, Session, getSession, allSessions, autoRestore, SESSIONS_DIR, getVersionInfo, getVersion, initBaileys, baileysSource: () => baileysSource };

function getVersionInfo() {
  return { version: waVersion, source: versionSource, fallback: FALLBACK_VERSION };
}

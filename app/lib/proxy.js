// بند 2.12-3: بروكسي اختياري لكل رقم.
// الرقم اللي مالوش بروكسي بيفضل شغال مباشر زي الأول بالظبط.
//
// اللي بيحصل فعليًا مع بروكسي:
//  - اتصال واتساب نفسه (WebSocket) بيعدّي من البروكسي.
//  - طلبات الميديا (رفع/تنزيل صور الشيتات) بتعدّي من البروكسي كمان.
//  - لو البروكسي وقع أو البيانات غلط، بنطلّع رسالة واضحة بدل ما الرقم يتصل مباشر من غير ما تعرف.

const tls = require('tls');

const KINDS = ['http:', 'https:', 'socks5:', 'socks4:'];

// بنقرا نص البروكسي اللي المستخدم كتبه. أمثلة مقبولة:
//   http://1.2.3.4:8080
//   http://user:pass@1.2.3.4:8080
//   socks5://1.2.3.4:1080
function parseProxy(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { ok: true, empty: true, kind: '', url: '' };
  let url;
  try {
    url = new URL(s);
  } catch (e) {
    return { ok: false, error: 'صيغة البروكسي غير مفهومة. اكتبه بالشكل ده: http://IP:PORT أو socks5://IP:PORT' };
  }
  const kind = url.protocol;
  if (KINDS.indexOf(kind) === -1) {
    return { ok: false, error: 'نوع البروكسي مش مدعوم (' + kind + '). المدعوم: http أو https أو socks5' };
  }
  if (!url.hostname) return { ok: false, error: 'البروكسي ناقص عنوان السيرفر (IP)' };
  const port = Number(url.port);
  if (!port || port < 1 || port > 65535) return { ok: false, error: 'البروكسي ناقص بورت صحيح' };
  return { ok: true, empty: false, kind: kind.replace(':', ''), url: url.toString() };
}

// وكيل الاتصال لواتساب (مكتبة ws بتاخد https.Agent عادي)
function wsAgent(proxyUrl) {
  const p = parseProxy(proxyUrl);
  if (!p.ok || p.empty) return null;
  if (p.kind === 'socks5' || p.kind === 'socks4') {
    const { SocksProxyAgent } = require('socks-proxy-agent');
    return new SocksProxyAgent(p.url);
  }
  const { HttpsProxyAgent } = require('https-proxy-agent');
  return new HttpsProxyAgent(p.url);
}

// موزّع الطلبات (undici Dispatcher) لطلبات الميديا جوه مكتبة واتساب
function httpDispatcher(proxyUrl) {
  const p = parseProxy(proxyUrl);
  if (!p.ok || p.empty) return null;
  const undici = require('undici');
  if (p.kind === 'socks5' || p.kind === 'socks4') return socksDispatcher(p.url, undici);
  return new undici.ProxyAgent(p.url);
}

// undici مابيعرفش SOCKS، فبنبني موزّع بنفسه: بنفتح نفق من البروكسي
// وبعدين بنلفّه TLS لو الاتصال مؤمّن.
function socksDispatcher(proxyUrl, undici) {
  const u = new URL(proxyUrl);
  const { SocksClient } = require('socks');
  const base = undici.buildConnector ? undici.buildConnector({}) : null;
  return new undici.Agent({
    connect(opts, cb) {
      const done = (err, socket) => { if (cb) { const f = cb; cb = null; f(err, socket); } };
      const dest = { host: opts.hostname, port: Number(opts.port) };
      const proxy = {
        host: u.hostname,
        port: Number(u.port) || 1080,
        type: u.protocol === 'socks4:' ? 4 : 5
      };
      if (u.username) proxy.userId = decodeURIComponent(u.username);
      if (u.password) proxy.password = decodeURIComponent(u.password);
      SocksClient.createConnection({ proxy, command: 'connect', destination: dest })
        .then(({ socket }) => {
          if (!opts.secureEndpoint) return done(null, socket);
          const t = tls.connect({
            socket,
            servername: opts.servername || opts.hostname,
            // نفس شهادة الموقع اللي بنوصله، مش شهادة البروكسي
            rejectUnauthorized: opts.rejectUnauthorized !== false
          });
          t.once('error', (e) => done(e));
          t.once('secureConnect', () => done(null, t));
        })
        .catch((e) => done(e));
    }
  });
  void base;
}

// بند 2.14-2: كل مسارات فشل البروكسي بترجع رسالة عربية واضحة (مفيش إنجليزي للمستخدم)
function explainFailure(e) {
  // بنلمّ كل الأكواد والرسايل من سلسلة الأخطاء (cause) عشان نلاقي السبب الحقيقي
  const bits = [];
  let cur = e, guard = 0;
  while (cur && guard++ < 6) {
    if (cur.code) bits.push(String(cur.code));
    if (cur.message) bits.push(String(cur.message));
    cur = cur.cause;
  }
  const all = bits.join(' ').toUpperCase();
  const has = (re) => re.test(all);
  if (/ABORT|ETIMEDOUT|TIMEOUT|TIME_OUT/.test(all)) {
    return 'البروكسي ماردّش في الوقت المسموح — اتأكد من الـIP والبورت ومن إن الشبكة واصلة له';
  }
  if (has(/ECONNREFUSED/)) return 'البروكسي رفض الاتصال — البورت غالبًا غلط أو السيرفر مقفول';
  if (has(/ENOTFOUND|EAI_AGAIN|ENODATA/)) return 'عنوان البروكسي مش موجود — اتأكد من الـIP أو اسم السيرفر';
  if (has(/EHOSTUNREACH|ENETUNREACH|EHOSTDOWN/)) return 'الشبكة مش واصلة للبروكسي — اتأكد إنه متاح من جهازك';
  if (has(/ECONNRESET|EPIPE|SOCKET HANG UP/)) return 'البروكسي قطع الاتصال فجأة — جرّب تاني أو غيّره';
  if (/407|AUTH|USERNAME|PASSWORD|CREDENTIAL/.test(all)) {
    return 'البروكسي طالب يوزر وباسورد — ضيفهم بالشكل http://user:pass@IP:PORT';
  }
  if (/SOCKS/.test(all)) return 'البروكسي من نوع SOCKS بس مش بيرد صح — جرّب http:// بدل socks5://';
  if (/CERT|SELF SIGNED|TLS|SSL/.test(all)) return 'شهادة الأمان بتاعة البروكسي مش مقبولة — اتأكد إنه بروكسي سليم';
  if (has(/EACCES|EPERM/)) return 'الجهاز رفض الاتصال بالبروكسي — اتأكد من إعدادات الشبكة أو الجدار الناري';
  return 'البروكسي مش شغال — مفيش رد منه. اتأكد من الـIP والبورت، أو جرّب «اختبار اتصال» تاني بعد شوية';
}

// زرار «اختبار البروكسي»: بنعدّي طلب بسيط من البروكسي وبنقول نجح ولا لأ وليه
async function testProxy(raw, timeoutMs) {
  const p = parseProxy(raw);
  if (!p.ok) return { ok: false, error: p.error };
  if (p.empty) return { ok: false, error: 'مفيش بروكسي مكتوب — الرقم ده شغال مباشر' };
  const ms = Math.max(2000, Math.min(30000, Number(timeoutMs) || 10000));
  const started = Date.now();
  let dispatcher = null;
  try {
    dispatcher = httpDispatcher(p.url);
  } catch (e) {
    return { ok: false, error: 'مش عارف أجهّز البروكسي: ' + String((e && e.message) || e) };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetch('https://www.google.com/generate_204', {
      dispatcher,
      signal: ac.signal,
      method: 'GET',
      redirect: 'manual'
    });
    const took = Date.now() - started;
    if (res.status >= 200 && res.status < 400) {
      return { ok: true, ms: took, note: 'البروكسي شغال (رد في ' + took + ' مللي ثانية)' };
    }
    return { ok: false, ms: took, error: 'البروكسي رد بكود غير متوقع (' + res.status + ') — غالبًا البروكسي مش بيدعم التمرير للخارج' };
  } catch (e) {
    return { ok: false, ms: Date.now() - started, error: explainFailure(e) };
  } finally {
    clearTimeout(timer);
    try { if (dispatcher && typeof dispatcher.close === 'function') dispatcher.close().catch(() => {}); } catch (e) {}
  }
}

module.exports = { parseProxy, wsAgent, httpDispatcher, testProxy };

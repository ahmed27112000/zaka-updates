// تجربة حقيقية برقم واحد: الرقم بيتربط ويبعت لنفسه ترحيب وورقة.
// صفحة محلية بتكلم البرنامج المفتوح. الرقم مابيتكتبش في أي سجل هنا.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const API = 'http://127.0.0.1:' + (process.env.PORT || 3210);
const DATA = process.env.ZAKA_DATA || path.join(ROOT, 'data');
const KEY = crypto.randomBytes(16).toString('hex'), CODE = 'SELFTEST';
const wait = ms => new Promise(r => setTimeout(r, ms));
const S = { step: 'form', msg: '', code: '', lines: [], senderId: '' };
const say = m => { S.msg = m; };

async function api(p, body) {
  const r = await fetch(API + p, body === undefined ? {} : body instanceof FormData ? { method: 'POST', body }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('خطأ ' + r.status));
  return j;
}
const live = async () => ((await api('/api/senders/live')).senders || []).find(x => x.id === S.senderId) || {};
function logSince(t) {
  try { return fs.readFileSync(path.join(DATA, 'sendlog.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x)).filter(l => l.ts >= t && l.test); } catch (e) { return []; }
}
async function sheet() {
  const J = require(path.join(ROOT, 'app/node_modules/jimp'));
  const im = await new J(900, 1200, 0xffffffff);
  im.print(await J.loadFont(J.FONT_SANS_64_BLACK), 150, 300, 'Bostagy TEST');
  im.print(await J.loadFont(J.FONT_SANS_32_BLACK), 150, 420, 'If you can read this, sending works');
  return im.getBufferAsync('image/jpeg');
}

async function run(number) {
  let before = null, added = false;
  S.step = 'work'; S.code = ''; S.lines = [];
  try {
    say('بيراجع البرنامج…');
    const st = await api('/api/state');
    if (st.status.engine.running) throw new Error('فيه إرسال شغال — وقّفه الأول');
    if (st.status.students) throw new Error('فيه طلاب في البرنامج. التجربة دي للبرنامج الفاضي بس، عشان ورق طالب حقيقي مايدخلش فيها');
    before = { testMode: !!st.config.testMode, testNumber: st.config.testNumber || '', testLimit: st.config.testLimit || 1 };
    const digits = number.replace(/\D/g, ''), tail = digits.slice(-10);
    if (tail.length < 10) throw new Error('الرقم ناقص');
    let me = st.config.senders.find(x => String(x.number).endsWith(tail));
    if (!me) {
      await api('/api/senders', { number, name: 'تجربة' });
      me = (await api('/api/state')).config.senders.find(x => String(x.number).endsWith(tail));
    }
    S.senderId = me.id;
    if ((await live()).status !== 'connected') {
      say('بيطلب كود الربط من واتساب…');
      await api('/api/senders/' + me.id + '/connect', {});
      const end = Date.now() + 5 * 60000;
      for (;;) {
        const l = await live();
        if (l.status === 'connected') break;
        S.code = l.code || '';
        if (l.code) say('اكتب الكود ده في واتساب على موبايلك');
        else if (l.error) say(l.error);
        if (Date.now() > end) throw new Error('عدّى 5 دقايق والرقم ماتربطش. جرّب تاني');
        await wait(1000);
      }
    }
    S.code = ''; S.lines.push('✔ الرقم اتربط');
    say('بيجهز ورقة التجربة…');
    await api('/api/students/add', { code: CODE, name: 'طالب تجربة', grade: 'تجربة', group: 'تجربة', phone: number });
    added = true;
    const fd = new FormData();
    fd.append('files', new Blob([await sheet()], { type: 'image/jpeg' }), CODE + '.jpg');
    await api('/api/images/upload', fd);
    await api('/api/config', { testMode: true, testNumber: number, testLimit: 1 });
    const c = (await api('/api/state')).config;
    if (!c.testMode || !String(c.testNumber).endsWith(tail)) throw new Error('الوضع التجريبي ماتفعّلش، فمابعتناش حاجة');
    const t0 = Date.now();
    await wait(5000);                       // واتساب بيخلص مزامنة بعد الربط
    say('بيبعت الترحيب والورقة لرقمك…');
    await api('/api/send/start', { concurrency: 1 });
    await api('/api/send/start-now', {});
    let hit = [];
    for (let i = 0; i < 180 && !hit.length; i++) { await wait(1000); hit = logSince(t0); }
    if (!hit.length) throw new Error('مفيش نتيجة بعد 3 دقايق: ' + ((await api('/api/send/status')).engine.waitReason || 'سبب غير معروف'));
    const l = hit[hit.length - 1];
    if (l.status !== 'test') throw new Error(l.error || 'الإرسال فشل');
    if (!(l.sentCodes || []).includes(CODE)) throw new Error('الترحيب طلع والورقة لأ');
    S.lines.push('✔ واتساب أكد استلام الترحيب والورقة');
    S.step = 'done'; say('نجحت. افتح محادثتك مع نفسك في واتساب: المفروض تلاقي ترحيب واحد وورقة واحدة.');
  } catch (e) { S.step = 'fail'; say(String((e && e.message) || e)); }
  S.code = '';
  try { if (before) { await api('/api/send/stop', {}); await api('/api/config', before); } } catch (e) { S.lines.push('⚠ راجع «وضع تجريبي» في تبويب الإرسال بنفسك'); }
  if (added) try { await api('/api/students/delete', { code: CODE, images: 'delete' }); S.lines.push('✔ طالب التجربة اتمسح'); } catch (e) { S.lines.push('⚠ امسح الطالب ' + CODE + ' بنفسك'); }
}

const PAGE = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>تجربة بوسطجي</title><style>body{font:18px/1.7 "Segoe UI",Tahoma,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;color:#1c1a2e;background:#f4f5fb}h1{font-size:26px}input{font:22px monospace;padding:10px;width:240px;direction:ltr;border:1px solid #888;border-radius:8px}button{font:inherit;font-weight:700;padding:10px 20px;border:0;border-radius:8px;background:#6741e0;color:#fff;cursor:pointer}#code{font:700 44px monospace;direction:ltr;text-align:center;letter-spacing:4px;margin:20px 0}#msg{font-weight:700}[hidden]{display:none}</style>
<h1>تجربة إرسال حقيقية</h1><div id="form"><p>اكتب رقم الواتساب بتاعك. هيتربط بالبرنامج ويبعت <b>لنفسه</b> رسالتين: ترحيب وورقة تجربة.</p><p>الربط غير رسمي، فالخطر على الرقم قليل بس مش صفر.</p><input id="n" inputmode="numeric" placeholder="01xxxxxxxxx" aria-label="رقم الواتساب"> <button id="go">ابدأ التجربة</button></div>
<p id="msg" role="status"></p><div id="code" hidden></div><p id="how" hidden>واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف</p><div id="lines"></div><button id="again" hidden>جرّب تاني</button> <button id="rm" hidden>افصل الرقم وامسحه من البرنامج</button>
<script>const $=i=>document.getElementById(i),K='${KEY}';const post=(p,b)=>fetch(p,{method:'POST',headers:{'x-key':K},body:JSON.stringify(b||{})});let forceForm=false;
$('go').onclick=()=>{const n=$('n').value.trim();if(!n)return;forceForm=false;post('/go',{number:n})};$('again').onclick=()=>{forceForm=true;tick()};$('rm').onclick=()=>post('/remove');
async function tick(){try{const s=await(await fetch('/state',{headers:{'x-key':K}})).json();const f=s.step==='form'||forceForm;$('form').hidden=!f;$('msg').textContent=f?'':(s.step==='fail'?'✖ ':'')+s.msg;$('code').hidden=$('how').hidden=!s.code;$('code').textContent=s.code;$('lines').innerHTML='';for(const l of s.lines){const d=document.createElement('div');d.textContent=l;$('lines').append(d)}$('again').hidden=f||s.step!=='fail';$('rm').hidden=!s.senderId||s.step==='work'}catch(e){$('msg').textContent='صفحة التجربة اتقفلت'}}setInterval(tick,1000);tick()</script></html>`;

const srv = http.createServer((q, r) => {
  const mine = q.headers.host === '127.0.0.1:' + srv.address().port;
  if (mine && q.method === 'GET' && q.url === '/') { r.setHeader('Content-Type', 'text/html; charset=utf-8'); return r.end(PAGE); }
  if (!mine || q.headers['x-key'] !== KEY) { r.statusCode = 403; return r.end(); }
  let b = ''; q.on('data', d => { b += d; if (b.length > 1000) q.destroy(); }).on('end', async () => {
    if (q.url === '/go' && S.step !== 'work') { let n = ''; try { n = String(JSON.parse(b).number || ''); } catch (e) {} run(n); }
    if (q.url === '/remove' && S.step !== 'work' && S.senderId) {
      try { await api('/api/senders/' + S.senderId + '/delete', {}); S.senderId = ''; S.lines.push('✔ الرقم اتفصل واتمسح. اتأكد إنه اختفى من «الأجهزة المرتبطة» في الموبايل'); } catch (e) { S.lines.push('⚠ ' + e.message); }
    }
    r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify(S));
  });
});
(async () => {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await api('/api/ping')).ok; } catch (e) { await wait(500); } }
  if (!up) { console.log('Bostagy is not running. Open START.bat first.'); await wait(8000); process.exit(1); }
  srv.listen(Number(process.env.SELFTEST_PORT) || 0, '127.0.0.1', () => {
    const u = 'http://127.0.0.1:' + srv.address().port + '/';
    console.log('Test page: ' + u + '  (close this window when finished)');
    if (!process.env.SELFTEST_PORT) spawn('cmd', ['/c', 'start', '', u], { stdio: 'ignore', windowsHide: true });
  });
})();

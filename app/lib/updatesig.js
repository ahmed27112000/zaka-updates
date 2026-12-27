// توقيع التحديثات (Ed25519). المفتاح العام بيتوزع مع البرنامج في app/assets/update-public.pem،
// والمفتاح السري بيفضل عند صاحب البرنامج بس. لو المفتاح العام موجود، أي تحديث من غير
// توقيع سليم بيترفض. لو مش موجود، التوقيع لسه مااتفعّلش.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PUBLIC_FILE = path.join(__dirname, '..', 'assets', 'update-public.pem');
const payload = (man) => Buffer.from('bostagy-update\n' + String(man.version || '').trim() + '\n' + String(man.sha256 || '').trim().toLowerCase());

function sign(man, privatePem) { return crypto.sign(null, payload(man), privatePem).toString('base64'); }

// بيرجّع: off (مفيش مفتاح) / ok / bad
function check(man, publicFile) {
  let pem;
  try { pem = fs.readFileSync(publicFile || PUBLIC_FILE, 'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? 'off' : 'bad'; }
  try { return man.sig && crypto.verify(null, payload(man), pem, Buffer.from(String(man.sig), 'base64')) ? 'ok' : 'bad'; }
  catch (e) { return 'bad'; }
}
module.exports = { sign, check, PUBLIC_FILE };

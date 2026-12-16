// بيولّد صور QR حقيقية للأكواد ZK3000..ZK3029 باستخدام مكتبة qrcode اللي جوه البرنامج.
// الاستخدام: node mkqr.js <appRoot> <outDir>
const fs = require('fs');
const path = require('path');
const APP = process.argv[2];
const OUT = process.argv[3];
const QRCode = require(path.join(APP, 'node_modules', 'qrcode'));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (let i = 0; i < 30; i++) {
    const code = 'ZK' + (3000 + i);
    const url = await QRCode.toDataURL(code, { errorCorrectionLevel: 'M', margin: 1, width: 420 });
    fs.writeFileSync(path.join(OUT, code + '.png'), Buffer.from(url.split(',')[1], 'base64'));
  }
  console.log('qr codes:', 30);
})();

// بيبني PDF من صور JPEG بنفس ترتيب الملفات.
// الاستخدام: node mkpdf.js <appRoot> <out.pdf> <file1> <file2> ...
const fs = require('fs');
const path = require('path');
const APP = process.argv[2];
const OUT = process.argv[3];
const files = process.argv.slice(4);
const { PDFDocument } = require(path.join(APP, 'node_modules', 'pdf-lib'));

(async () => {
  const doc = await PDFDocument.create();
  for (const f of files) {
    const img = await doc.embedJpg(fs.readFileSync(f));
    const p = doc.addPage([595.28, 841.89]);
    p.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  fs.writeFileSync(OUT, await doc.save());
  console.log('pdf', OUT, files.length, 'pages');
})();

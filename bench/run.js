// قياس مسح دفعة صفحات: الزمن + ذروة الذاكرة + بصمة الملفات الناتجة.
// الاستخدام: node run.js <appRoot> <pdf> <workers> [label]
const APP = process.argv[2];
const PDF = process.argv[3];
const WORKERS = process.argv[4] || '1';
const LABEL = process.argv[5] || '';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

process.env.ZAKA_SCAN_WORKERS = String(WORKERS);
const scanner = require(path.join(APP, 'lib', 'scanner'));

(async () => {
  const buf = fs.readFileSync(PDF);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'));
  const known = new Set(Array.from({ length: 40 }, (_, i) => 'ZK' + (3000 + i)));
  const t0 = Date.now();
  const r = await scanner.scanBatch({ pdfBuffer: buf }, { knownCodes: known, outDir });
  const ms = Date.now() - t0;
  const peak = Math.round(process.resourceUsage().maxRSS / 1024);
  const files = fs.readdirSync(outDir).sort();
  const h = crypto.createHash('md5');
  for (const f of files) h.update(f + ':' + crypto.createHash('md5').update(fs.readFileSync(path.join(outDir, f))).digest('hex'));
  console.log(JSON.stringify({
    label: LABEL, workers: Number(WORKERS), cores: os.availableParallelism ? os.availableParallelism() : os.cpus().length,
    pages: r.stats.pages, students: r.stats.students, attached: r.stats.attached, duplicates: r.stats.duplicates,
    unknown: r.stats.unknown, files: files.length, ms, secPerPage: +(ms / 1000 / Math.max(1, r.stats.pages)).toFixed(2),
    peakRssMB: peak, filesMd5: h.digest('hex').slice(0, 16)
  }));
})().catch(e => { console.error('ERR', e && e.message); process.exit(1); });

قياس worker threads على GitHub Actions (4 أنوية) — النسخة المنشورة 2.19.17
==========================================================================

الفكرة: الرنر بتاع GitHub Actions فيه 4 أنوية. بنقيس النسخة المنشورة 2.19.17
نفسها (مش نسخة + باتش) بـ1 و2 و4 عوامل، على 12 و60 و90 صفحة.

الملفات:
  .github/workflows/bench-scan.yml   ← الـworkflow (بيتشغّل يدوي من تبويب Actions)
  bench/run.js                       ← القياس نفسه: زمن + ذروة ذاكرة + md5 للملفات الناتجة
  bench/make_fixtures.py             ← بيبني ملفات 12 و60 و90 صفحة (2481×3508، ~500 كيلو/صفحة، ملصق QR كل 3 صفحات)
  bench/mkqr.js, bench/mkpdf.js      ← مولّدات الـQR والـPDF (بتستخدم node_modules اللي جوه نسخة البرنامج)

خطوات التشغيل (مرة واحدة):
  1) من جذر ريبو zaka-updates:
       mkdir -p .github/workflows bench
       cp .github/workflows/bench-scan.yml .github/workflows/bench-scan.yml
       cp bench/run.js bench/make_fixtures.py bench/mkqr.js bench/mkpdf.js bench/README.txt bench/
  2) commit و push على الفرع الافتراضي (الـworkflow لازم يكون على الفرع الافتراضي
     عشان زرار Run workflow يظهر).
  3) تبويب Actions → bench-scan → Run workflow (سيب الإصدار 2.19.17).
  4) خد اللوج (حوالي 15-25 دقيقة). كل سطر JSON فيه:
       pages / ms / secPerPage / peakRssMB / filesMd5
     والتسميات: published-1w / published-2w / published-4w.
  5) امسح الـworkflow من الريبو واعمل commit تاني — عشان التاريخ يفضل نضيف.

إزاي نقرا النتيجة:
  - الزمن المفروض ينزل مع زيادة العوامل (ms بتاعة 4w أقل من 1w) على 60 و90 صفحة.
  - filesMd5 لازم يبقى **نفس الرقم** في الـ9 حالات (3 أحجام × 3 أعداد عوامل).
    أي اختلاف = مشكلة في التوازي، والقياس ملوش قيمة.
  - peakRssMB هي ذروة الذاكرة: المفروض تزيد مع عدد العوامل (كل عامل بيفك صفحة كاملة).

الأرقام المتوقعة للتشغيل الصح (اتأكدت منها محليًا على 2.19.17):
  12 صفحة → students=4  attached=8  unknown=0
  60 صفحة → students=20 attached=40 unknown=0
  90 صفحة → students=30 attached=60 unknown=0
لو ظهر unknown أكبر من صفر يبقى الملفات اتولّدت غلط (حبر في ركن الملصق) والقياس ملوش معنى.

الـworkflow بينزّل النسخة من الريلز بنفسه، فمش محتاج ترفع أي ملف كبير.

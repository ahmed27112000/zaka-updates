قياس worker threads على GitHub Actions (4 أنوية)
================================================

الملفات:
  .github/workflows/bench-scan.yml   ← الـworkflow (بيتشغّل يدوي من تبويب Actions)
  bench/run.js                       ← القياس نفسه (زمن + ذروة ذاكرة + md5 للملفات الناتجة)
  bench/make_fixtures.py             ← بيبني ملفات 12 و60 و90 صفحة (2481×3508، ~500 كيلو/صفحة، ملصق كل 3 صفحات)
  bench/mkqr.js, bench/mkpdf.js      ← مولّدات الـQR والـPDF (بتستخدم node_modules اللي جوه نسخة البرنامج)
  bench/zaka-workers-2.19.15.patch   ← الباتش اللي بيتقاس

خطوات التشغيل (لمرة واحدة):
  1) من جذر ريبو zaka-updates: انسخ الملفات دي زي ما هي
       mkdir -p .github/workflows bench
       cp bench-scan.yml .github/workflows/bench-scan.yml
  2) اعمل commit و push على الفرع الافتراضي (أو فرع مؤقت — بس الـworkflow لازم يكون على الفرع الافتراضي
     عشان زرار Run workflow يظهر؛ أو شغّله من الفرع بنفسه).
  3) من تبويب Actions → bench-scan → Run workflow.
  4) خد اللوج (حوالي 10-15 دقيقة). كل سطر فيه JSON فيه: pages / ms / secPerPage / peakRssMB / filesMd5.
  5) امسح الـworkflow من الريبو (والملفات اللي تحته) واعمل commit تاني — عشان التاريخ يفضل نضيف.

المقارنة اللي في اللوج:
  - 2.19.15-before : النسخة المنشورة زي ما هي (عامل واحد)
  - patched-1w      : الباتش على نواة واحدة
  - patched-2w      : الباتش بعاملين
  - patched-4w      : الباتش بـ4 عوامل (الرنر)
  المهم: filesMd5 لازم يبقى **نفس الرقم** في كل الحالات (ده إثبات إن الناتج مطابق).

ملاحظة: الـworkflow بينزّل نسخة 2.19.15 من الريلز بنفسه، فمش محتاج ترفع أي ملف كبير.

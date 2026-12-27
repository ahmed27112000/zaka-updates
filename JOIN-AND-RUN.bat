@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "Z=Bostagy-v2.20.4-Ready-to-Run-Windows.zip"
echo.
echo   بوسطجي 2.20.4 - تجهيز النسخة الجاهزة للتشغيل
echo.
if not exist "%Z%.part1" goto noparts
if not exist "%Z%.part2" goto noparts
if not exist "%Z%.part3" goto noparts
echo   بيجمع الأجزاء...
copy /b "%Z%.part1"+"%Z%.part2"+"%Z%.part3" "%Z%" >nul
if not exist "%Z%" goto failed
echo   بيفك الضغط...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%Z%' -DestinationPath '.' -Force"
if not exist "START.bat" goto failed
echo   بيفتح البرنامج...
start "" "START.bat"
exit /b 0

:noparts
echo   ملفات ناقصة: لازم التلاتة part1 و part2 و part3 في نفس الفولدر مع الملف ده.
echo.
pause
exit /b 1

:failed
echo.
echo   حصلت مشكلة. جرّب الخطوات دي بنفسك:
echo   1) افتح cmd في الفولدر ده واكتب:
echo      copy /b "%Z%.part1"+"%Z%.part2"+"%Z%.part3" "%Z%"
echo   2) كليك يمين على %Z% واختار Extract All
echo   3) دوس START.bat
echo.
pause
exit /b 1

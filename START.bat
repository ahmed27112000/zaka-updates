@echo off
chcp 65001 >nul
cd /d "%~dp0"
title بوسطجي

rem ---- 2.19.3: the program now starts through app\launch.js ----
rem launch.js waits until the server really answers (/api/ping) before it opens
rem the program window, shows Arabic messages for every failure (port busy /
rem missing file / crash) and writes them to data\last-start.log.
if not exist "node.exe" goto nonode
if not exist "app\start.js" goto noapp
if not exist "app\launch.js" goto noapp
if not exist "data" mkdir "data"

node.exe app\launch.js
set "RC=%ERRORLEVEL%"

rem 0 = closed normally / 10 = was already running, window opened
if "%RC%"=="0" exit /b 0
if "%RC%"=="10" exit /b 0

echo.
echo   The program did not start. See the message above and: data\last-start.log
echo.
pause
exit /b %RC%

:nonode
echo.
echo   node.exe is missing from the program folder.
echo   Extract the whole ZIP again, all files together.
echo.
pause
exit /b 1

:noapp
echo.
echo   The "app" folder is missing or incomplete (app\start.js / app\launch.js).
echo   Extract the update again, all files together.
echo.
pause
exit /b 1

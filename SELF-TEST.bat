@echo off
cd /d "%~dp0"
curl -s -m 2 http://127.0.0.1:3210/api/ping >nul 2>&1 || start "" "START.bat"
node.exe tools\self-test.js

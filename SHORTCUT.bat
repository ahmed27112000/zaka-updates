@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not exist "%~dp0node.exe" goto nonode
"%~dp0node.exe" "%~dp0app\lib\shortcut.js" %*
echo.
pause
exit /b 0
:nonode
echo node.exe is missing from the program folder.
pause
exit /b 1

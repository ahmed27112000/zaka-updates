# ينشئ اختصار على سطح المكتب بأيقونة البرنامج
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$desktop = [Environment]::GetFolderPath('Desktop')
$icon = Join-Path $root 'icon\Zaka.ico'
$target = Join-Path $root 'START.bat'
$lnk = Join-Path $desktop 'بوسطجي.lnk'

if (-not (Test-Path $target)) {
  Write-Host '  مش لاقي START.bat جنب الفولدر ده.' -ForegroundColor Red
  exit 1
}

$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = $target
$s.WorkingDirectory = $root
if (Test-Path $icon) { $s.IconLocation = "$icon,0" }
$s.Description = 'بوسطجي - إرسال شيتات أولياء الأمور'
$s.WindowStyle = 7
$s.Save()

Write-Host ''
Write-Host '  تم إنشاء الاختصار على الديسكتوب:' -ForegroundColor Green
Write-Host "  $lnk" -ForegroundColor Green
Write-Host ''
Write-Host '  عايز أيقونة تانية؟ استبدل ملف icon\Zaka.ico بواحد من:' -ForegroundColor Gray
Write-Host '  Zaka-1-sheet.ico أو Zaka-3-letter.ico' -ForegroundColor Gray
Write-Host ''

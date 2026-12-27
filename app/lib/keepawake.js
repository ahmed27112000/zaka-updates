const path = require('path');
const { spawn } = require('child_process');

// إدارة مساعد منع النوم (بند 14 في التقرير):
// - نسخة واحدة بس في نفس الوقت (الـ ps1 نفسه فيه قفل كمان)
// - بيتقفل لوحده لما البرنامج يقفل (بيتابع PID بتاع البرنامج)
// - بنقفل أي نسخة قديمة سايبة من تشغيلات قديمة

const PS1 = path.join(__dirname, '..', '..', 'tools', 'keep-awake.ps1');

let child = null;
let since = 0;
let note = '';

function supported() {
  return process.platform === 'win32' || !!process.env.ZAKA_KEEP_AWAKE_CMD;
}

function killStrays() {
  if (process.platform !== 'win32') return;
  try {
    const script =
      "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | " +
      "Where-Object { $_.CommandLine -like '*keep-awake.ps1*' -and $_.ProcessId -ne $PID } | " +
      "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true, stdio: 'ignore'
    });
    p.on('error', () => {});
    p.unref && p.unref();
  } catch (e) { /* تجاهل */ }
}

function start() {
  if (child) return status();
  if (!supported()) {
    note = 'منع النوم مش مدعوم على النظام ده';
    return status();
  }
  try {
    if (process.env.ZAKA_KEEP_AWAKE_CMD) {
      const parts = process.env.ZAKA_KEEP_AWAKE_CMD.split(' ').filter(Boolean);
      child = spawn(parts[0], parts.slice(1), { stdio: 'ignore' });
    } else {
      killStrays();
      child = spawn('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', PS1, '-ParentPid', String(process.pid)
      ], { windowsHide: true, stdio: 'ignore' });
    }
    child.on('error', (e) => { note = 'مساعد منع النوم مشتغلش: ' + ((e && e.message) || e); child = null; });
    child.on('exit', () => { child = null; });
    since = Date.now();
    note = '';
  } catch (e) {
    child = null;
    note = 'مساعد منع النوم مشتغلش: ' + ((e && e.message) || e);
  }
  return status();
}

function stop() {
  const c = child;
  child = null;
  if (c) {
    try { c.kill(); } catch (e) {}
  }
  killStrays();
  since = 0;
  return status();
}

function status() {
  return { on: !!child, since: since || 0, note: note || '', supported: supported() };
}

module.exports = { start, stop, status, supported, PS1 };

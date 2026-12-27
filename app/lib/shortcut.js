// أيقونة الاختصار على الديسكتوب — بتتظبط لوحدها بعد أي تحديث، من غير أي خطوة يدوية.
// الفكرة: الأيقونة ملف icon\Zaka.ico جنب البرنامج (مش مدفونة جوه exe)، فالاختصار بيشاور عليه.
// المشكلة إن ويندوز بيكاش الأيقونات، فبعد التحديث بنعمل 3 حاجات:
//   1) بنعيد كتابة الاختصار (ده بيحدّث وقته فالويندوز يقراه من جديد)
//   2) بنقول لويندوز إن فيه تغيير بـSHChangeNotify (بدون ما نقفل إكسبلورر)
//   3) بنشغّل ie4uinit لإعادة بناء كاش الأيقونات (أمر مايكروسوفت الرسمي)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const LNK_NAME = 'بوسطجي.lnk';
const LEGACY_LNK_NAME = 'برنامج إرسال الشيتات.lnk';

function sha256File(f) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return ''; }
}

function q(s) { return String(s).replace(/'/g, "''"); }

function defaultExec(cmd, args, opts) {
  return spawnSync(cmd, args, Object.assign({ stdio: 'pipe', windowsHide: true, timeout: 30000 }, opts || {}));
}

function desktopDirs(env) {
  env = env || process.env;
  const out = [];
  const up = env.USERPROFILE || env.HOME || '';
  const od = env.OneDrive || env.OneDriveConsumer || env.OneDriveCommercial || '';
  if (up) { out.push(path.join(up, 'Desktop')); out.push(path.join(up, 'OneDrive', 'Desktop')); }
  if (od) out.push(path.join(od, 'Desktop'));
  const seen = new Set();
  return out.filter(d => {
    const k = d.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    try { return fs.statSync(d).isDirectory(); } catch (e) { return false; }
  });
}

// الاختصارات الموجودة على الديسكتوب: المسار + الهدف
function listShortcuts(desk, exec) {
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$ws = New-Object -ComObject WScript.Shell',
    'Get-ChildItem -LiteralPath \'' + q(desk) + '\' -Filter *.lnk | ForEach-Object {',
    '  $t = $ws.CreateShortcut($_.FullName).TargetPath',
    '  Write-Output ($_.FullName + "|" + $t)',
    '}'
  ].join('\r\n');
  const r = exec('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps]);
  const out = String((r && (r.stdout || '')) || '');
  return out.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const i = l.indexOf('|');
    return i < 0 ? null : { lnk: l.slice(0, i), target: l.slice(i + 1) };
  }).filter(Boolean);
}

function writeShortcut(lnk, target, root, icon, exec) {
  const ps = [
    '$ErrorActionPreference = "Stop"',
    '$ws = New-Object -ComObject WScript.Shell',
    '$s = $ws.CreateShortcut(\'' + q(lnk) + '\')',
    '$s.TargetPath = \'' + q(target) + '\'',
    '$s.WorkingDirectory = \'' + q(root) + '\'',
    '$s.IconLocation = \'' + q(icon) + ',0\'',
    '$s.Description = \'بوسطجي - ارسال شيتات اولياء الامور\'',
    '$s.WindowStyle = 7',
    '$s.Save()',
    // نخلي ويندوز يقرا الأيقونة من جديد من غير ما نقفل إكسبلورر
    'try { Add-Type -Namespace Zaka -Name Sh -MemberDefinition \'[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);\' -ErrorAction Stop } catch {}',
    'try { [Zaka.Sh]::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero) } catch {}',
    'try { Start-Process -FilePath (Join-Path $env:windir "system32\\ie4uinit.exe") -ArgumentList "-show" -NoNewWindow -Wait -ErrorAction SilentlyContinue } catch {}',
    'try { Start-Process -FilePath (Join-Path $env:windir "system32\\ie4uinit.exe") -ArgumentList "-ClearIconCache" -NoNewWindow -Wait -ErrorAction SilentlyContinue } catch {}',
    'Write-Output "OK"'
  ].join('\r\n');
  const r = exec('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps]);
  const ok = !!(r && r.status === 0 && /OK/.test(String(r.stdout || '')));
  return { ok: ok, err: ok ? '' : String((r && (r.stderr || r.stdout)) || '').slice(0, 300) };
}

function statePath(root) { return path.join(root, 'data', 'shortcut-state.json'); }

function readState(root) {
  try { return JSON.parse(fs.readFileSync(statePath(root), 'utf8')) || {}; } catch (e) { return {}; }
}

function saveState(root, st) {
  try {
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(statePath(root), JSON.stringify(st, null, 1), 'utf8');
  } catch (e) {}
}

// النتيجة: { action: created|updated|skipped|unsupported|error, lnk, icon, iconSha, note }
function apply(opts) {
  opts = opts || {};
  const platform = opts.platform || process.platform;
  const exec = opts.exec || defaultExec;
  const root = opts.root || path.resolve(__dirname, '..', '..');
  const force = !!opts.force;
  const env = opts.env || process.env;

  if (platform !== 'win32') {
    return { action: 'unsupported', note: 'الأيقونة بتتظبط على ويندوز بس', icon: path.join(root, 'icon', 'Zaka.ico') };
  }

  const icon = path.join(root, 'icon', 'Zaka.ico');
  const target = path.join(root, 'START.bat');
  if (!fs.existsSync(target)) return { action: 'error', note: 'مش لاقي START.bat', icon: icon };
  const iconSha = sha256File(icon);

  const desks = desktopDirs(env);
  if (!desks.length) return { action: 'error', note: 'مش لاقي فولدر الديسكتوب', icon: icon };

  // 1) فيه اختصار موجود أصلاً؟ (بنشوف كل الاختصارات اللي بتشاور على START.bat بتاعنا)
  let existing = '';
  for (const d of desks) {
    for (const s of listShortcuts(d, exec)) {
      if (!s.target) continue;
      const t = path.resolve(s.target).toLowerCase();
      if (t === path.resolve(target).toLowerCase()) { existing = s.lnk; break; }
    }
    if (existing) break;
  }

  const st = readState(root);
  const migrateLegacy = existing && path.basename(existing).toLowerCase() === LEGACY_LNK_NAME.toLowerCase();
  const wantLnk = migrateLegacy ? path.join(path.dirname(existing), LNK_NAME) : (existing || path.join(desks[0], LNK_NAME));

  if (!force && !existing) {
    // مفيش اختصار ومش مطلوب فرضه (تشغيل عادي للبرنامج) — مش بنعمل حاجة
    return { action: 'skipped', note: 'مفيش اختصار على الديسكتوب', icon: icon, iconSha: iconSha };
  }
  if (!force && existing && path.resolve(existing).toLowerCase() === path.resolve(wantLnk).toLowerCase() && st.iconSha === iconSha) {
    return { action: 'skipped', note: 'الأيقونة زي ما هي', lnk: existing, icon: icon, iconSha: iconSha };
  }

  const w = writeShortcut(wantLnk, target, root, icon, exec);
  if (!w.ok) return { action: 'error', note: w.err, lnk: wantLnk, icon: icon, iconSha: iconSha };
  if (migrateLegacy && path.resolve(existing).toLowerCase() !== path.resolve(wantLnk).toLowerCase()) {
    try { fs.unlinkSync(existing); } catch (e) {}
  }

  // نخلي وقت ملف الأيقونة يتغيّر، عشان أي كاش بيعتمد على الوقت يقراه من جديد
  try { const now = new Date(); fs.utimesSync(icon, now, now); } catch (e) {}

  saveState(root, { iconSha: iconSha, lnk: wantLnk, at: Date.now(), version: (() => {
    try { return JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8')).version; } catch (e) { return ''; }
  })() });

  return {
    action: existing ? 'updated' : 'created',
    lnk: wantLnk, icon: icon, iconSha: iconSha,
    note: existing ? 'الاختصار اتحدّث وكاش الأيقونات اتنضّف' : 'اتعمل اختصار جديد على الديسكتوب'
  };
}

module.exports = { apply, desktopDirs, LNK_NAME, sha256File };

if (require.main === module) {
  const r = apply({ force: true });
  const map = {
    created: 'تم ✅ عملت اختصار جديد على الديسكتوب بأيقونة البرنامج.',
    updated: 'تم ✅ الاختصار على الديسكتوب بقى بأيقونة البرنامج الجديدة.',
    skipped: 'مفيش حاجة محتاجة تغيير.',
    unsupported: 'الحكاية دي على ويندوز بس.',
    error: 'حصلت مشكلة: '
  };
  console.log('');
  console.log(map[r.action] + (r.action === 'error' ? (r.note || '') : ''));
  if (r.lnk) console.log('  shortcut: ' + r.lnk);
  if (r.icon) console.log('  icon: ' + r.icon);
}

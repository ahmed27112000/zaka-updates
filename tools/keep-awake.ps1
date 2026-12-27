param([int]$ParentPid = 0)
# يمنع الجهاز من الدخول في وضع السكون طول ما البرنامج شغال
# (Windows بينيم الجهاز بعد فترة، وبكده اتصال واتساب بيقطع من غير سبب واضح)
#
# قواعد الأمان بتاعته:
#  - نسخة واحدة بس: لو فيه نسخة شغالة بالفعل، النسخة الجديدة بتقفل فورًا
#  - بيقفل لوحده أول ما البرنامج (node) يقفل
#  - بيرجّع إعداد الطاقة الطبيعي قبل ما يقفل

$mutex = $null
$got = $false
try {
  $mutex = New-Object System.Threading.Mutex($false, 'ZakaSchoolSenderKeepAwake')
  $got = $mutex.WaitOne(0)
} catch [System.Threading.AbandonedMutexException] {
  # نسخة قديمة اتقفلت بالعافية (انهيار/قفل النافذة) — القفل بقى معانا
  $got = $true
} catch {
  $got = $false
}
if (-not $got) {
  # فيه نسخة شغالة بالفعل — مفيش داعي لواحدة تانية
  exit 0
}

$code = @"
using System;
using System.Runtime.InteropServices;
public class ZakaPower {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint esFlags);
}
"@

try {
  Add-Type -TypeDefinition $code -ErrorAction Stop | Out-Null
  $type = [ZakaPower]
} catch {
  $type = $null
}

try {
  if ($type -ne $null) {
    while ($true) {
      # البرنامج قفل؟ نقفل معاه
      if ($ParentPid -gt 0) {
        $p = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
        if (-not $p) { break }
      }
      # 0x80000001 = ES_CONTINUOUS + ES_SYSTEM_REQUIRED (الشاشة ممكن تنطفي، الجهاز مينامش)
      [ZakaPower]::SetThreadExecutionState([uint32]2147483649) | Out-Null
      Start-Sleep -Seconds 30
    }
  }
} catch {
  # لو حصل أي خطأ، البرنامج بيكمل عادي من غير منع النوم
} finally {
  try { if ($type -ne $null) { [ZakaPower]::SetThreadExecutionState([uint32]2147483648) | Out-Null } } catch {}
  try { if ($got) { $mutex.ReleaseMutex() } } catch {}
  try { if ($mutex -ne $null) { $mutex.Dispose() } } catch {}
}

param(
    [Parameter(Mandatory)][string]$InstallDirectory,
    [Parameter(Mandatory)][ValidateSet('keep','delete')][string]$Choice
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or [Environment]::OSVersion.Platform -ne 'Win32NT') {
    throw 'Uninstall UI tests only run on disposable GitHub-hosted Windows runners.'
}
$root = (Resolve-Path -LiteralPath $env:RUNNER_TEMP).Path.TrimEnd('\') + '\'
$install = (Resolve-Path -LiteralPath $InstallDirectory).Path
$item = Get-Item -LiteralPath $install
if (-not $install.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or
    $install -notmatch '[\\/]onesync-setup-[A-Za-z0-9]+[\\/]app$' -or
    ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ($item.Parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected OneSync fixture installation directory.'
}
$uninstaller = Join-Path $install 'uninstall.exe'
$driver = Join-Path $item.Parent.FullName 'test-uninstaller.exe'
if (Test-Path -LiteralPath $driver) { throw 'The test uninstaller already exists.' }
Copy-Item -LiteralPath $uninstaller -Destination $driver
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class OneSyncUninstallControls {
  public class Control {
    public IntPtr Handle;
    public string Name;
    public string ClassName;
    public int Kind;
    public int Id;
    public bool Visible;
    public bool Enabled;
  }
  private delegate bool EnumProc(IntPtr window, IntPtr unused);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr arg);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr arg);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll", EntryPoint="GetWindowLongW")] private static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr count, StringBuilder text, uint flag, uint time, out UIntPtr result);
  [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW")] private static extern IntPtr ReadMessage(IntPtr window, uint message, UIntPtr w, IntPtr l, uint flag, uint time, out UIntPtr result);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, UIntPtr w, IntPtr l);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint kind);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);

  public static Control[] ForProcess(int pid) {
    var controls = new List<Control>();
    EnumWindows(delegate (IntPtr root, IntPtr unused) {
      uint owner;
      GetWindowThreadProcessId(root, out owner);
      if (owner != pid || !IsWindowVisible(root)) return true;
      EnumChildWindows(root, delegate (IntPtr window, IntPtr childArg) {
        GetWindowThreadProcessId(window, out owner);
        if (owner != pid) return true;
        var name = new StringBuilder(400);
        var cls = new StringBuilder(40);
        UIntPtr ignored;
        SendMessageTimeout(window, 0x000D, new UIntPtr(400), name, 2, 200, out ignored);
        GetClassName(window, cls, 40);
        controls.Add(new Control { Handle=window, Name=name.ToString(), ClassName=cls.ToString(), Kind=GetWindowLong(window,-16)&15, Id=GetDlgCtrlID(window), Visible=IsWindowVisible(window), Enabled=IsWindowEnabled(window) });
        return true;
      }, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return controls.ToArray();
  }
  public static int CheckState(IntPtr handle) {
    UIntPtr result;
    if (ReadMessage(handle, 0x00F0, UIntPtr.Zero, IntPtr.Zero, 2, 1000, out result) == IntPtr.Zero)
      throw new InvalidOperationException("Unable to read the uninstall checkbox.");
    return (int)result.ToUInt32();
  }
  public static void Click(IntPtr handle) {
    SetForegroundWindow(GetAncestor(handle, 2));
    if (!PostMessage(handle, 0x00F5, UIntPtr.Zero, IntPtr.Zero))
      throw new InvalidOperationException("Unable to click the native uninstall control.");
  }
}
"@

function Get-NativeControl($process, [string]$kind) {
    $buttons = @([OneSyncUninstallControls]::ForProcess($process.Id) | Where-Object {
        $_.Visible -and $_.Enabled -and $_.ClassName -ieq 'Button'
    })
    $found = switch ($kind) {
        'checkbox' {
            # The confirmation page has only one checkbox; accept either native checkbox class style.
            $buttons | Where-Object { $_.Kind -in 2,3,5,6 }
        }
        'uninstall' { $buttons | Where-Object { ($_.Name -replace '&','') -ieq 'Uninstall' } }
        'close' { $buttons | Where-Object { ($_.Name -replace '&','') -ieq 'Close' } }
    }
    $hits = @($found)
    if ($hits.Count -gt 1) { throw "Ambiguous native uninstall control: $kind" }
    if ($hits.Count -eq 1) { return $hits[0] }
}
function Wait-NativeControl($process, [string]$kind) {
    $limit = [DateTime]::UtcNow.AddSeconds(30)
    do {
        $process.Refresh()
        if ($process.HasExited) { throw "Uninstaller exited early ($($process.ExitCode)): $kind" }
        $control = Get-NativeControl $process $kind
        if ($null -ne $control) { return $control }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $limit)
    $visible = @([OneSyncUninstallControls]::ForProcess($process.Id) | Where-Object Visible | ForEach-Object {
        "$($_.ClassName) [$($_.Id),$($_.Kind)]: $($_.Name)"
    }) -join '; '
    throw "Native uninstaller did not show '$kind' in process $($process.Id). Visible controls: $visible"
}

# _?= keeps the original NSIS process and opens its real interactive dialog.
$process = Start-Process -FilePath $driver -ArgumentList ('_?=' + $install) -PassThru
try {
    $checkbox = Wait-NativeControl $process 'checkbox'
    if ([OneSyncUninstallControls]::CheckState($checkbox.Handle) -ne 0) {
        throw 'Delete data must default to unchecked.'
    }
    if ($Choice -eq 'delete') { [OneSyncUninstallControls]::Click($checkbox.Handle) }
    $expected = if ($Choice -eq 'delete') { 1 } else { 0 }
    $until = [DateTime]::UtcNow.AddSeconds(4)
    do {
        $actual = [OneSyncUninstallControls]::CheckState($checkbox.Handle)
        if ($actual -eq $expected) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $until)
    if ($actual -ne $expected) { throw 'The native checkbox did not take the requested value.' }
    Write-Host "Native uninstall checkbox '$($checkbox.Name)' state: $actual ($Choice)"
    $button = Wait-NativeControl $process 'uninstall'
    [OneSyncUninstallControls]::Click($button.Handle)
    $limit = [DateTime]::UtcNow.AddSeconds(90)
    while (-not $process.WaitForExit(250) -and [DateTime]::UtcNow -lt $limit) {
        $close = Get-NativeControl $process 'close'
        if ($null -ne $close) {
            [OneSyncUninstallControls]::Click($close.Handle)
            break
        }
    }
    if (-not $process.WaitForExit(10000)) { throw 'The interactive uninstaller did not exit.' }
    if ($process.ExitCode -ne 0) { throw "The interactive uninstaller failed: $($process.ExitCode)" }
} finally {
    $process.Refresh()
    if (-not $process.HasExited) { Stop-Process -Id $process.Id }
}

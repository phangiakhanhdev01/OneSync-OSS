$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WdioWindow {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT point, uint flags);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("dwmapi.dll")]
  public static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out RECT rect, uint size);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
"@

# Apart from giving WinForms and Win32 one coordinate space, this keeps negative
# monitor origins physical instead of allowing Windows to virtualize them.
if ([WdioWindow]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero) {
  throw 'Could not select per-monitor physical coordinates for the WDIO viewport probe.'
}

switch ($env:ONESYNC_WDIO_NATIVE_RECT_OP) {
  'areas' {
    ConvertTo-Json -Compress -InputObject @(
      [System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
        $area = $_.WorkingArea
        $point = [WdioWindow+POINT]@{ X = $area.X + [int]($area.Width / 2); Y = $area.Y + [int]($area.Height / 2) }
        $monitor = [WdioWindow]::MonitorFromPoint($point, 2)
        [uint32] $dpiX = 0
        [uint32] $dpiY = 0
        if ([WdioWindow]::GetDpiForMonitor($monitor, 0, [ref] $dpiX, [ref] $dpiY) -ne 0 -or $dpiX -eq 0 -or $dpiX -ne $dpiY) {
          throw "Could not determine monitor DPI for '$($_.DeviceName)'."
        }
        [pscustomobject]@{ name = $_.DeviceName; primary = $_.Primary; x = $area.X; y = $area.Y; width = $area.Width; height = $area.Height; scale = $dpiX / 96 }
      }
    )
  }
  { $_ -in 'get', 'move' } {
    $expected = [IO.Path]::GetFullPath($env:ONESYNC_WDIO_NATIVE_EXE)
    $name = [IO.Path]::GetFileNameWithoutExtension($expected)
    $windows = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object {
      $_.Path -eq $expected -and $_.MainWindowHandle -ne [IntPtr]::Zero
    })
    if ($windows.Count -ne 1) {
      throw "Expected one isolated WDIO window for '$expected'; found $($windows.Count)."
    }
    $handle = $windows[0].MainWindowHandle
    if ($env:ONESYNC_WDIO_NATIVE_RECT_OP -eq 'move') {
      $target = ConvertFrom-Json -InputObject $env:ONESYNC_WDIO_NATIVE_RECT
      # SWP_NOZORDER | SWP_NOACTIVATE: move+resize together without stealing focus.
      if (![WdioWindow]::SetWindowPos($handle, [IntPtr]::Zero, $target.x, $target.y, $target.width, $target.height, 0x14)) {
        throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
      }
    }
    $rect = [WdioWindow+RECT]::new()
    if (![WdioWindow]::GetWindowRect($handle, [ref]$rect)) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $visible = [WdioWindow+RECT]::new()
    # DWMWA_EXTENDED_FRAME_BOUNDS excludes invisible resize borders.
    if ([WdioWindow]::DwmGetWindowAttribute($handle, 9, [ref]$visible, 16) -ne 0) {
      throw 'Could not read the visible DWM frame bounds for the isolated WDIO native window.'
    }
    [pscustomobject]@{
      x = $rect.Left; y = $rect.Top; width = $rect.Right - $rect.Left; height = $rect.Bottom - $rect.Top
      visible = @{ x = $visible.Left; y = $visible.Top; width = $visible.Right - $visible.Left; height = $visible.Bottom - $visible.Top }
    } | ConvertTo-Json -Compress
  }
  default { throw "Unsupported isolated WDIO window operation: '$env:ONESYNC_WDIO_NATIVE_RECT_OP'." }
}

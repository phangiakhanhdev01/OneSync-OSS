param(
  [Parameter(Mandatory = $true)][string]$ExecutablePath,
  [Parameter(Mandatory = $true)][string]$ResultPath,
  [switch]$UseExistingProcess,
  [switch]$LaunchHidden
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ExecutablePath -PathType Leaf)) {
  throw "OneSync executable was not found: $ExecutablePath"
}
if ((Get-Process -Name OneSync -ErrorAction SilentlyContinue) -and -not $UseExistingProcess) {
  throw 'Refusing to run the tray smoke while another OneSync process is active.'
}

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class OneSyncTrayWindowProbe
{
    public struct WindowState
    {
        public long Handle;
        public bool Visible;
        public bool Iconic;
        public string Title;
    }

    private delegate bool EnumWindowsCallback(IntPtr handle, IntPtr data);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr data);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr handle);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr handle, StringBuilder text, int count);

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, IntPtr extraInfo);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr handle, int command);

    public static WindowState[] Find(int targetProcessId)
    {
        var windows = new List<WindowState>();
        EnumWindows((handle, data) =>
        {
            uint processId;
            GetWindowThreadProcessId(handle, out processId);
            if (processId == (uint)targetProcessId)
            {
                var title = new StringBuilder(512);
                GetWindowText(handle, title, title.Capacity);
                windows.Add(new WindowState
                {
                    Handle = handle.ToInt64(),
                    Visible = IsWindowVisible(handle),
                    Iconic = IsIconic(handle),
                    Title = title.ToString()
                });
            }
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }

    public static void Minimize(long handle)
    {
        ShowWindow(new IntPtr(handle), 6);
    }

    public static void RightClick(int x, int y)
    {
        SetCursorPos(x, y);
        mouse_event(0x0008, 0, 0, 0, IntPtr.Zero);
        mouse_event(0x0010, 0, 0, 0, IntPtr.Zero);
    }
}
"@

function Get-OneSyncProcess {
  Get-CimInstance Win32_Process |
    Where-Object { $_.ExecutablePath -eq $ExecutablePath } |
    Select-Object -First 1
}

function Get-OneSyncWindow([int]$processId) {
  [OneSyncTrayWindowProbe]::Find($processId) |
    Where-Object { $_.Title -eq 'OneSync' } |
    Select-Object -First 1
}

function Wait-OneSyncWindow([int]$processId, [bool]$visible, [bool]$iconic = $false) {
  $deadline = (Get-Date).AddSeconds(8)
  do {
    $window = Get-OneSyncWindow $processId
    if ($window -and $window.Visible -eq $visible -and $window.Iconic -eq $iconic) {
      return $window
    }
    Start-Sleep -Milliseconds 100
  } while ((Get-Date) -lt $deadline)
  throw "OneSync window state did not become visible=$visible iconic=$iconic."
}

function Get-OneSyncTrayButton {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $items = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  $icon = $items | Where-Object {
    try {
      $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
        $_.Current.AutomationId -eq 'NotifyItemIcon' -and
        $_.Current.Name -match 'OneSync' -and
        -not $_.Current.IsOffscreen
    } catch { $false }
  } | Select-Object -First 1
  if ($icon) { return $icon }

  $overflow = $items | Where-Object {
    try {
      $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
        $_.Current.Name -match '(?i)hidden icons|notification area|show hidden icons|more icons|system tray'
    } catch { $false }
  } | Select-Object -First 1
  if ($overflow) {
    $overflow.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Start-Sleep -Milliseconds 400
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $items = $root.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      [System.Windows.Automation.Condition]::TrueCondition
    )
    $icon = $items | Where-Object {
      try {
        $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
          $_.Current.AutomationId -eq 'NotifyItemIcon' -and
          $_.Current.Name -match 'OneSync' -and
          -not $_.Current.IsOffscreen
      } catch { $false }
    } | Select-Object -First 1
  }
  if (-not $icon) { throw 'The OneSync tray icon was not exposed by Windows UI Automation.' }
  return $icon
}

function Invoke-OneSyncTrayMenuItem([string]$name) {
  $icon = Get-OneSyncTrayButton
  $bounds = $icon.Current.BoundingRectangle
  [OneSyncTrayWindowProbe]::RightClick(
    [int]($bounds.X + ($bounds.Width / 2)),
    [int]($bounds.Y + ($bounds.Height / 2))
  )
  Start-Sleep -Milliseconds 400
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $items = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  $menuItem = $items | Where-Object {
    try {
      $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::MenuItem -and
        $_.Current.Name -eq $name
    } catch { $false }
  } | Select-Object -First 1
  if (-not $menuItem) {
    $labels = @($items | Where-Object {
      try { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::MenuItem } catch { $false }
    } | ForEach-Object { try { $_.Current.Name } catch { '' } } | Where-Object { $_ })
    throw "Tray menu item '$name' was not found; visible menu labels: $($labels -join ', ')"
  }
  $menuItem.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  Start-Sleep -Milliseconds 500
}

$existingProcess = Get-OneSyncProcess
if ($UseExistingProcess -and -not $existingProcess) {
  throw 'The requested existing OneSync process was not found.'
}
if ($existingProcess -and $existingProcess.ExecutablePath -ne $ExecutablePath) {
  throw 'The active OneSync process does not match the requested executable.'
}
if ($UseExistingProcess -and $LaunchHidden) {
  throw 'UseExistingProcess and LaunchHidden cannot be combined.'
}

$appProcess = if ($UseExistingProcess) {
  Get-Process -Id $existingProcess.ProcessId
} else {
  if ($LaunchHidden) {
    Start-Process -FilePath $ExecutablePath -ArgumentList '--hidden' -WorkingDirectory (Split-Path $ExecutablePath) -PassThru
  } else {
    Start-Process -FilePath $ExecutablePath -WorkingDirectory (Split-Path $ExecutablePath) -PassThru
  }
}
$processId = $appProcess.Id
$result = [ordered]@{ processId = $processId; existingProcessUsed = [bool]$UseExistingProcess; hiddenStartupObserved = $false; open = $false; hide = $false; show = $false; quit = $false }
try {
  if ($LaunchHidden) {
    $null = Wait-OneSyncWindow $processId $false $false
    $result.hiddenStartupObserved = $true
    Invoke-OneSyncTrayMenuItem 'Open OneSync'
  } elseif ($UseExistingProcess) {
    $initialWindow = Get-OneSyncWindow $processId
    $result.hiddenStartupObserved = $initialWindow -and -not $initialWindow.Visible -and -not $initialWindow.Iconic
    Invoke-OneSyncTrayMenuItem 'Open OneSync'
  }
  $window = Wait-OneSyncWindow $processId $true $false
  [OneSyncTrayWindowProbe]::Minimize($window.Handle)
  $null = Wait-OneSyncWindow $processId $true $true

  Invoke-OneSyncTrayMenuItem 'Open OneSync'
  $null = Wait-OneSyncWindow $processId $true $false
  $result.open = $true

  Invoke-OneSyncTrayMenuItem 'Hide window'
  $null = Wait-OneSyncWindow $processId $false $false
  $result.hide = $true

  Invoke-OneSyncTrayMenuItem 'Show window'
  $null = Wait-OneSyncWindow $processId $true $false
  $result.show = $true

  Invoke-OneSyncTrayMenuItem 'Quit OneSync'
  $deadline = (Get-Date).AddSeconds(8)
  do {
    Start-Sleep -Milliseconds 100
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
  } while ($process -and (Get-Date) -lt $deadline)
  $result.quit = $null -eq $process
  if (-not $result.quit) { throw 'The Quit OneSync tray menu action did not exit the process.' }
} catch {
  $result.error = $_.Exception.Message
  $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
  if ($process -and -not $UseExistingProcess -and -not $LaunchHidden) {
    Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
  }
} finally {
  $result.finishedAt = (Get-Date).ToUniversalTime().ToString('o')
  $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ResultPath -Encoding UTF8
}

$final = Get-Content -Raw -LiteralPath $ResultPath | ConvertFrom-Json
if (-not ($final.open -and $final.hide -and $final.show -and $final.quit)) {
  throw "Tray menu smoke failed: $($final | ConvertTo-Json -Compress)"
}

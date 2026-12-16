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
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$script:tree = [System.Windows.Automation.TreeScope]
$script:a = [System.Windows.Automation.AutomationElement]
$script:p = [System.Windows.Automation.PropertyCondition]
$script:controls = [System.Windows.Automation.ControlType]

function Get-Control($process, $type, [string]$name) {
    $pidMatch = $script:p::new($script:a::ProcessIdProperty, $process.Id)
    $controlMatch = $script:p::new($script:a::ControlTypeProperty, $type)
    foreach ($window in $script:a::RootElement.FindAll($script:tree::Children, $pidMatch)) {
        foreach ($control in $window.FindAll($script:tree::Descendants, $controlMatch)) {
            if (($control.Current.Name -replace '&','') -ceq $name -and $control.Current.IsEnabled) {
                return $control
            }
        }
    }
}
function Wait-Control($process, $type, [string]$name) {
    $limit = [DateTime]::UtcNow.AddSeconds(30)
    do {
        $process.Refresh()
        if ($process.HasExited) { throw "Uninstaller exited early ($($process.ExitCode)): $name" }
        $control = Get-Control $process $type $name
        if ($null -ne $control) { return $control }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $limit)
    throw "Native uninstaller did not show an enabled '$name' control in its own process."
}

# _?= keeps the original NSIS process and opens its real interactive dialog.
$process = Start-Process -FilePath $driver -ArgumentList ('_?=' + $install) -PassThru
try {
    $checkbox = Wait-Control $process $script:controls::CheckBox 'Delete the application data'
    $toggle = $checkbox.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    if ([string]$toggle.Current.ToggleState -ne 'Off') { throw 'Delete data must default to unchecked.' }
    if ($Choice -eq 'delete') { $toggle.Toggle() }
    $expected = if ($Choice -eq 'delete') { 'On' } else { 'Off' }
    if ([string]$toggle.Current.ToggleState -ne $expected) { throw 'The native checkbox did not take the requested value.' }
    Write-Host "Native uninstall checkbox state: $expected ($Choice)"
    $button = Wait-Control $process $script:controls::Button 'Uninstall'
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    $limit = [DateTime]::UtcNow.AddSeconds(90)
    while (-not $process.WaitForExit(250) -and [DateTime]::UtcNow -lt $limit) {
        $close = Get-Control $process $script:controls::Button 'Close'
        if ($null -ne $close) {
            $close.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            break
        }
    }
    if (-not $process.WaitForExit(10000)) { throw 'The interactive uninstaller did not exit.' }
    if ($process.ExitCode -ne 0) { throw "The interactive uninstaller failed: $($process.ExitCode)" }
} finally {
    $process.Refresh()
    if (-not $process.HasExited) { Stop-Process -Id $process.Id }
}

$ErrorActionPreference = 'Stop'
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('onesync-release-check-' + [guid]::NewGuid())
$version = '1.2.3-beta.1'
$source = Join-Path $testRoot 'source'
$setup = Join-Path $source 'setup'
$portable = Join-Path $source 'portable'
$prefix = "OneSync-$version-win-x64"
try {
  New-Item -ItemType Directory -Path $setup, $portable | Out-Null
  $sets = @{
    $setup = @("$prefix-setup.exe", "$prefix-setup.exe.sig")
    $portable = @("$prefix-portable.exe", 'OneSyncPortable.flag', 'LICENSE', 'THIRD-PARTY-NOTICES.md')
  }
  foreach ($dir in $sets.Keys) {
    $entries = foreach ($name in $sets[$dir]) {
      $file = Join-Path $dir $name
      Set-Content -LiteralPath $file -Value 'synthetic test fixture'
      @{
        name = $name
        size = (Get-Item -LiteralPath $file).Length
        sha256 = (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()
      }
    }
    @{ version = $version; architecture = 'x64'; artifacts = @($entries) } |
      ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dir 'manifest.json')
  }
  $script = Join-Path $PSScriptRoot 'prepare-release-assets.ps1'
  $output = Join-Path $testRoot 'valid'
  & $script -Source $source -Output $output -Version $version
  $archive = Join-Path $output "$prefix-portable.zip"
  $unpacked = Join-Path $testRoot 'unpacked'
  Expand-Archive -LiteralPath $archive -DestinationPath $unpacked
  foreach ($name in $sets[$portable] + 'manifest.json') {
    if ((Get-FileHash -LiteralPath (Join-Path $portable $name)).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $unpacked $name)).Hash) {
      throw "Portable ZIP changed $name."
    }
  }
  foreach ($name in $sets[$setup]) {
    if ((Get-FileHash -LiteralPath (Join-Path $setup $name)).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $output $name)).Hash) {
      throw "Setup packaging changed $name."
    }
  }
  $sums = @(Get-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt'))
  if ($sums.Count -ne 4 -or @($sums -match ([regex]::Escape("$prefix-setup.exe.sig") + '$')).Count -ne 1) {
    throw 'Expected four checksummed release assets, including the updater signature.'
  }
  if (Test-Path -LiteralPath (Join-Path $output 'latest.json')) {
    throw 'A prerelease must not include latest.json.'
  }
  function Assert-Rejected([string]$label, [string]$expected, [scriptblock]$run) {
    try { & $run } catch {
      if ($_.Exception.Message -notlike "*$expected*") { throw }
      Write-Host "PASS rejected $label"
      return
    }
    throw "Unexpectedly accepted $label."
  }
  Assert-Rejected 'wrong version' 'expected version' {
    & $script -Source $source -Output (Join-Path $testRoot 'bad-version') -Version '1.2.4'
  }
  Assert-Rejected 'existing output' 'already exists' {
    & $script -Source $source -Output $output -Version $version
  }
  $binary = Join-Path $portable "$prefix-portable.exe"
  $bytes = [IO.File]::ReadAllBytes($binary)
  $bytes[0] = $bytes[0] -bxor 1
  [IO.File]::WriteAllBytes($binary, $bytes)
  Assert-Rejected 'tampered executable' 'SHA-256 mismatch' {
    & $script -Source $source -Output (Join-Path $testRoot 'tampered') -Version $version
  }
  $bytes[0] = $bytes[0] -bxor 1
  [IO.File]::WriteAllBytes($binary, $bytes)
  # Exercise the actual release-preparation entry point with benign files; do not
  # allocate the installer in memory or depend on signing credentials/real binaries.
  $setupFile = Join-Path $setup "$prefix-setup.exe"
  $setupManifest = Join-Path $setup 'manifest.json'
  $manifest = Get-Content -LiteralPath $setupManifest -Raw | ConvertFrom-Json
  $entry = @($manifest.artifacts | Where-Object name -CEQ "$prefix-setup.exe")[0]
  foreach ($size in @(128MB, (128MB + 1))) {
    $stream = [IO.File]::OpenWrite($setupFile)
    try { $stream.SetLength($size) } finally { $stream.Dispose() }
    $entry.size = $size
    $entry.sha256 = (Get-FileHash -LiteralPath $setupFile).Hash.ToLowerInvariant()
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $setupManifest
    $limitOutput = Join-Path $testRoot "setup-$size"
    if ($size -eq 128MB) {
      & $script -Source $source -Output $limitOutput -Version $version
      if ((Get-Item -LiteralPath (Join-Path $limitOutput "$prefix-setup.exe")).Length -ne $size) {
        throw 'A Setup at the exact 128 MiB updater limit must be published intact.'
      }
    } else {
      Assert-Rejected 'oversized Setup' '128 MiB' {
        & $script -Source $source -Output $limitOutput -Version $version
      }
      if (Test-Path -LiteralPath $limitOutput) { throw 'Oversized Setup left partial release output.' }
    }
  }
  Write-Host 'Release asset fixture passed.'
} finally {
  if (Test-Path -LiteralPath $testRoot) {
    $resolved = (Resolve-Path -LiteralPath $testRoot).Path
    $tempParent = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\', '/')
    if ((Split-Path -Parent $resolved).TrimEnd('\', '/') -eq $tempParent -and
        (Split-Path -Leaf $resolved) -match '^onesync-release-check-[0-9a-f-]+$') {
      Remove-Item -LiteralPath $resolved -Recurse -Force
    }
  }
}

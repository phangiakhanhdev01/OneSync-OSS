[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Source,
  [Parameter(Mandatory)][string]$Output,
  [Parameter(Mandatory)][ValidatePattern('^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$')][string]$Version
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Output) { throw 'Release output already exists.' }
$prefix = "OneSync-$Version-win-x64"
$setupName = "$prefix-setup.exe"
$signatureName = "$setupName.sig"
$portableName = "$prefix-portable.exe"
$portableFiles = @($portableName, 'OneSyncPortable.flag', 'LICENSE', 'THIRD-PARTY-NOTICES.md')
$verified = @{}
$manifests = @(Get-ChildItem -LiteralPath $Source -Filter manifest.json -File -Recurse)
if ($manifests.Count -ne 2) { throw 'Expected exactly two package manifests.' }
foreach ($file in $manifests) {
  $manifest = Get-Content -Raw -LiteralPath $file.FullName | ConvertFrom-Json
  if ($manifest.version -cne $Version -or $manifest.architecture -cne 'x64') {
    throw 'Manifest does not describe the expected version and architecture.'
  }
  $kind = if ($manifest.artifacts.name -ccontains $setupName) { 'setup' } else { 'portable' }
  if ($verified.ContainsKey($kind)) { throw "Duplicate $kind manifest." }
  $expected = if ($kind -eq 'setup') { @($setupName, $signatureName) } else { $portableFiles }
  $entries = @($manifest.artifacts)
  if ($entries.Count -ne @($expected).Count) { throw "Wrong artifact count for $kind." }
  foreach ($name in $expected) {
    $match = @($entries | Where-Object name -CEQ $name)
    if ($match.Count -ne 1) { throw "Expected exactly one entry for $name." }
    $item = Get-Item -LiteralPath (Join-Path $file.DirectoryName $name)
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "Expected a regular artifact file: $name."
    }
    # Match MAX_CACHED_INSTALLER_BYTES in the public Setup updater. Check the file,
    # not only its manifest, before hashing or creating any release output.
    if ($name -ceq $setupName -and $item.Length -gt 128MB) {
      throw "Setup exceeds the updater's 128 MiB installer limit: $name."
    }
    if ($item.Length -ne [long]$match[0].size) { throw "Size mismatch for $name." }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $item.FullName).Hash -ine $match[0].sha256) {
      throw "SHA-256 mismatch for $name."
    }
  }
  $verified[$kind] = $file
}
if (-not ($verified.setup -and $verified.portable)) { throw 'Missing Setup or Portable manifest.' }
$signatureFile = Join-Path $verified.setup.DirectoryName $signatureName
$signature = (Get-Content -Raw -LiteralPath $signatureFile).Trim()
if ([string]::IsNullOrWhiteSpace($signature)) { throw 'The updater signature is empty.' }

New-Item -ItemType Directory -Path $Output | Out-Null
Copy-Item -LiteralPath (Join-Path $verified.setup.DirectoryName $setupName) -Destination $Output
Copy-Item -LiteralPath $signatureFile -Destination $Output
Copy-Item -LiteralPath $verified.setup.FullName -Destination (Join-Path $Output 'setup-manifest.json')
$zipName = "$prefix-portable.zip"
$zipFiles = @($portableFiles | ForEach-Object { Join-Path $verified.portable.DirectoryName $_ })
$zipFiles += $verified.portable.FullName
Compress-Archive -LiteralPath $zipFiles -DestinationPath (Join-Path $Output $zipName)
$checksums = @($setupName, $signatureName, $zipName, 'setup-manifest.json')
if ($Version -notlike '*-*') {
  $feed = [ordered]@{
    version = $Version
    platforms = @{
      'windows-x86_64' = @{
        signature = $signature
        url = "https://github.com/phangiakhanhdev01/OneSync-OSS/releases/download/v$Version/$setupName"
      }
    }
  }
  $feed | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 -LiteralPath (Join-Path $Output 'latest.json')
  $checksums += 'latest.json'
}
$checksums | ForEach-Object {
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Output $_)).Hash.ToLowerInvariant()
  "$hash  $_"
} | Set-Content -Encoding ascii -LiteralPath (Join-Path $Output 'SHA256SUMS.txt')

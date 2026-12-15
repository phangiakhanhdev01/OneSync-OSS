[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SetupDirectory,
    [Parameter(Mandatory)][string]$PortableDirectory,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$SignerSha256
)

$ErrorActionPreference = 'Stop'
function Confirm-Package([string]$Folder, [string]$Kind) {
    $root = (Resolve-Path -LiteralPath $Folder).Path
    $manifest = Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json
    if ($manifest.architecture -cne 'x64' -or $manifest.version -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
        throw "Invalid $Kind release manifest."
    }
    $expectedName = "OneSync-$($manifest.version)-win-x64-$Kind.exe"
    $records = @($manifest.artifacts | Where-Object name -CEQ $expectedName)
    if ($records.Count -ne 1) { throw "Expected exactly one $expectedName in the manifest." }
    $exe = Get-Item -LiteralPath (Join-Path $root $expectedName)
    if ($exe.PSIsContainer -or ($exe.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unexpected executable path: $expectedName"
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $exe.FullName
    if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid -or
        -not $signature.SignerCertificate -or -not $signature.TimeStamperCertificate) {
        throw "$expectedName does not have a valid timestamped Authenticode signature ($($signature.Status))."
    }
    $actualSigner = $signature.SignerCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
    if ($actualSigner -ine $SignerSha256) { throw "$expectedName is not signed by the expected release certificate." }

    # The manifest must be regenerated from final, signed bytes. Do not accept paths supplied by it.
    $hash = (Get-FileHash -LiteralPath $exe.FullName -Algorithm SHA256).Hash
    if ($exe.Length -ne [long]$records[0].size -or $hash -ine $records[0].sha256) {
        throw "$expectedName does not match the manifest for the signed package."
    }
    if ($Kind -ceq 'portable') {
        $markerRecords = @($manifest.artifacts | Where-Object name -CEQ 'OneSyncPortable.flag')
        if ($markerRecords.Count -ne 1) { throw 'The Portable manifest is missing its sidecar marker.' }
        $marker = Get-Item -LiteralPath (Join-Path $root 'OneSyncPortable.flag')
        if ($marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $marker.Length -ne [long]$markerRecords[0].size -or
            (Get-FileHash -LiteralPath $marker.FullName -Algorithm SHA256).Hash -ine $markerRecords[0].sha256) {
            throw 'The Portable marker does not match its release manifest.'
        }
    }
    [pscustomobject]@{ package = $Kind; version = $manifest.version; sha256 = $hash; signerSha256 = $actualSigner }
}
$setup = Confirm-Package $SetupDirectory setup
$portable = Confirm-Package $PortableDirectory portable
if ($setup.version -cne $portable.version) { throw 'Setup and Portable versions differ.' }
@($setup, $portable) | ConvertTo-Json

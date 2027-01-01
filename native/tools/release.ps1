<#
.SYNOPSIS
Makes one release of the native app: builds it in a folder of its own, tests it, signs it and writes the update list.

.DESCRIPTION
    tools\release.ps1                                 a public release of the version in native\VERSION (needs a tree without an edition, see public.sh)
    tools\release.ps1 -Private                        the owner's own copy: numbered by time, takes no public updates
    tools\release.ps1 -Private -Install               and installs it for this Windows account

What comes out is in native\.release\VERSION: the installer, native-update.json (what the app asks for) and the debug
files, which are kept to read crash addresses and are never published. Nothing here uploads anything.

Signing happens when AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT and AZURE_SIGNING_PROFILE are set, as in the
repository's release environment. A public release without a signature stops here, because the app refuses such updates.
#>
[CmdletBinding()]
param(
    [ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$')] [string]$Version = '',
    [switch]$Private,
    [switch]$Install,
    [switch]$SkipTests,
    # engine.json of the newest engine release. Without one it is read from GitHub.
    [string]$EngineJson = ''
)
$ErrorActionPreference = 'Stop'
$native = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $native
$bash = $null  # the one that comes with Git; the bash.exe in System32 is another program
for ($at = (Get-Command git).Source; $at -and -not $bash; $at = Split-Path -Parent $at) {
    if (Test-Path -LiteralPath "$at\bin\bash.exe") { $bash = "$at\bin\bash.exe" }
}
if (-not $bash) { throw 'Git for Windows was not found; its bash runs the tests.' }
$edition = @(Get-ChildItem -Path "$native\*\edition.cmake")

function Invoke-Step([string]$What, [scriptblock]$Work) {
    Write-Host "== $What"
    $watch = [Diagnostics.Stopwatch]::StartNew()
    & $Work
    if ($LASTEXITCODE) { throw "$What did not succeed (exit $LASTEXITCODE)." }
    Write-Host ('   {0:N0} s' -f $watch.Elapsed.TotalSeconds)
}

if (-not $Version) { $Version = (Get-Content -LiteralPath "$native\VERSION" -Raw).Trim() }
if ($Private) {
    if (-not $edition) { throw 'There is no edition here, so there is nothing private to build.' }
    $now = Get-Date
    $Version = '{0}-private.{1:yyyyMMdd}.{2}' -f $Version.Split('-')[0], $now, ($now.Hour * 100 + $now.Minute)
} else {
    if ($edition) { throw "$($edition[0].Directory.Name)\ must not be in a public release. Make the public tree with tools/public.sh." }
    if ($Install) { throw 'Only the private copy is installed from here.' }
}
if (git -C $root status --porcelain -- native scripts recipes standards config services npu patches docs app/brand.json app/src/copy) {
    throw 'There are changes that are not committed. A release is always one commit.'
}

$signing = @('ENDPOINT', 'ACCOUNT', 'PROFILE' | ForEach-Object { [Environment]::GetEnvironmentVariable("AZURE_SIGNING_$_") })
$sign = @($signing | Where-Object { $_ }).Count -eq 3
if (-not $Private -and -not $sign) { throw 'The three AZURE_SIGNING_ settings are missing, and the app takes signed updates only.' }
# The sign-in for it is for the signing call alone: what is built and tested here never has it in its environment.
$login = @{}
foreach ($name in 'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET') {
    $login[$name] = [Environment]::GetEnvironmentVariable($name)
    [Environment]::SetEnvironmentVariable($name, $null)
}
function Add-Signature([string[]]$Files) {
    if (-not $sign) { return }
    Import-Module TrustedSigning -RequiredVersion 0.5.8
    try {
        foreach ($name in $login.Keys) { [Environment]::SetEnvironmentVariable($name, $login[$name]) }
        Invoke-TrustedSigning -Endpoint $signing[0] -CodeSigningAccountName $signing[1] -CertificateProfileName $signing[2] `
            -Files ($Files -join ',') -FileDigest SHA256 -TimestampRfc3161 'http://timestamp.acs.microsoft.com' -TimestampDigest SHA256
    } finally {
        foreach ($name in $login.Keys) { [Environment]::SetEnvironmentVariable($name, $null) }
    }
    foreach ($f in $Files) {
        $s = Get-AuthenticodeSignature -LiteralPath $f
        if ($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'Myron Jones') { throw "$f has no valid signature of Myron Jones." }
    }
}

$repo = (Get-Content -LiteralPath "$root\app\brand.json" -Raw | ConvertFrom-Json).repoUrl.TrimEnd('/')
if (-not $EngineJson) {
    $releases = Invoke-RestMethod "$($repo -replace '^https://github\.com/', 'https://api.github.com/repos/')/releases?per_page=100"
    $tag = @($releases | Where-Object { $_.tag_name -like 'engine-*' })[0].tag_name
    if (-not $tag) { throw 'GitHub did not name an engine release.' }
    $engine = Invoke-RestMethod "$repo/releases/download/$tag/engine.json"
    if ($engine -is [string]) { $engine = $engine | ConvertFrom-Json }
} else {
    $engine = Get-Content -LiteralPath $EngineJson -Raw | ConvertFrom-Json
}

$out = Join-Path $native ".release\$Version"
$env:SU_BUILD = Join-Path $out 'build'
$env:SU_VERSION = $Version
$env:SU_ENGINE_URL = [string]$engine.url
$env:SU_ENGINE_SHA256 = ([string]$engine.sha256).ToLowerInvariant()
Push-Location $native
try {
    Invoke-Step "Build $Version" { cmd /c 'tools\make.cmd' 2>&1 | Select-String -Pattern 'error:?\s|warning C\d' }
    $b = $env:SU_BUILD
    if (-not $SkipTests) {
        # The tests bring their own version and engine address.
        $kept = $env:SU_VERSION, $env:SU_ENGINE_URL, $env:SU_ENGINE_SHA256
        $env:SU_VERSION = $env:SU_ENGINE_URL = $env:SU_ENGINE_SHA256 = $null
        try { Invoke-Step 'Tests' { & $bash 'tools/test.sh' $b.Replace('\', '/') } }
        finally { $env:SU_VERSION, $env:SU_ENGINE_URL, $env:SU_ENGINE_SHA256 = $kept }
    }
    # First what goes into the installer, then the installer around it.
    Add-Signature "$b\SuperUltra.exe", "$b\Uninstall.exe"
    Invoke-Step 'Installer' { cmd /c 'tools\make.cmd Setup' 2>&1 | Select-String -Pattern 'error:?\s|warning C\d' }
    Add-Signature "$b\Setup.exe"
    Invoke-Step 'What is shipped' { node 'tests\ship.mjs' $b $(if ($sign) { '--signed' }) }
} finally {
    Pop-Location
    foreach ($name in 'SU_BUILD', 'SU_VERSION', 'SU_ENGINE_URL', 'SU_ENGINE_SHA256') { [Environment]::SetEnvironmentVariable($name, $null) }
}

$setup = Join-Path $out "Super-Ultra-Native-Setup-$Version.exe"
Copy-Item -LiteralPath "$b\Setup.exe" -Destination $setup
$list = [ordered]@{
    version = $Version
    file = Split-Path -Leaf $setup
    sha256 = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
    size = (Get-Item -LiteralPath $setup).Length
}
[IO.File]::WriteAllText((Join-Path $out 'native-update.json'), ($list | ConvertTo-Json) + "`n", [Text.UTF8Encoding]::new($false))
New-Item -ItemType Directory -Force "$out\debug" | Out-Null
Copy-Item -Path "$b\SuperUltra.pdb", "$b\Setup.pdb", "$b\Uninstall.pdb" -Destination "$out\debug"
Write-Host ('Ready: {0} ({1:N1} MB{2})' -f $setup, ($list.size / 1e6), $(if ($sign) { ', signed' } else { ', not signed' }))

if ($Install) {
    $p = Start-Process -FilePath $setup -ArgumentList '/S', '/reopen' -PassThru  # -Wait would wait for the app as well
    $null = $p.Handle  # without it there is no exit code
    $p.WaitForExit()
    if ($p.ExitCode) { throw "The installer ended with $($p.ExitCode)." }
    Write-Host "Installed Super Ultra $Version."
}

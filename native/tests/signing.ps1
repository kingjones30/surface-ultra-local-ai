# The signing step of tools/release.ps1 with a played signing command, because the real one runs only on GitHub: it gets
# both files, and the sign-in is in the environment for that one call and never after it.
$ErrorActionPreference = 'Stop'
$script = "$PSScriptRoot/../tools/release.ps1"
$tree = [Management.Automation.Language.Parser]::ParseFile($script, [ref]$null, [ref]$null)
$function = $tree.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Add-Signature' }, $true)
. ([scriptblock]::Create($function.Extent.Text))

$good = 0; $bad = 0
function Assert([bool]$ok, [string]$what) { if ($ok) { $script:good++ } else { $script:bad++; "FAIL $what" } }

function Import-Module {}
# The parameters have the types of TrustedSigning 0.5.8: the files are one text with commas.
function Invoke-TrustedSigning {
    [CmdletBinding()] param(
        [Parameter(Mandatory)] [string]$Endpoint, [Parameter(Mandatory)] [string]$CodeSigningAccountName,
        [Parameter(Mandatory)] [string]$CertificateProfileName, [string]$Files, [Parameter(Mandatory)] [string]$FileDigest,
        [string]$TimestampRfc3161, [string]$TimestampDigest)
    $script:got += @($Files.Split(',') | ForEach-Object Trim)
    $script:during = $env:AZURE_CLIENT_SECRET
    if ($script:broken) { throw 'the service does not answer' }
}
function Get-AuthenticodeSignature([string]$LiteralPath) {
    $by = [pscustomobject]@{}
    $by | Add-Member ScriptMethod GetNameInfo { param($kind, $issuer) $script:signer }
    [pscustomobject]@{ Status = 'Valid'; SignerCertificate = $by }
}

$sign = $true; $signing = 'https://example.invalid', 'account', 'profile'; $signer = 'Myron Jones'; $broken = $false; $got = @()
$login = @{ AZURE_TENANT_ID = 'played'; AZURE_CLIENT_ID = 'played'; AZURE_CLIENT_SECRET = 'played' }
$env:AZURE_CLIENT_SECRET = $null
$two = (Join-Path $PSScriptRoot 'a b.exe'), (Join-Path $PSScriptRoot 'c.exe')
Add-Signature $two
Assert (-not (Compare-Object $got $two)) "both files are signed: $($got -join ' | ')"
Assert ($during -eq 'played' -and -not $env:AZURE_CLIENT_SECRET) 'the sign-in is there for the call alone'
$got = @(); Add-Signature $two[0]
Assert ("$got" -eq $two[0]) 'one file is signed'
$broken = $true; $said = ''
try { Add-Signature $two } catch { $said = "$_" }
Assert ($said -like '*does not answer*' -and -not $env:AZURE_CLIENT_SECRET) 'a failure ends the release, and the sign-in is gone'
$broken = $false; $signer = 'Somebody Else'; $said = ''
try { Add-Signature $two } catch { $said = "$_" }
Assert ($said -like '*no valid signature of Myron Jones*') 'another signer ends the release'
"signing: $good passed, $bad failed"
exit [int]($bad -gt 0)

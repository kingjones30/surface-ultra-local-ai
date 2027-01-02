<#
.SYNOPSIS
Writes the repo URL and the engine download (url + sha256) into app/brand.json for one release build.

.DESCRIPTION
Nothing is committed. engine.json comes from the newest engine-<build> release; its url must be an HTTPS
download from this repository's releases and its sha256 must be 64 hex characters, or the build stops.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string]$BrandPath,
  [Parameter(Mandatory)] [ValidatePattern('^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')] [string]$Repository,
  # engine.json from the engine release; empty when there is no engine release yet.
  [string]$EngineJson = ''
)
$ErrorActionPreference = 'Stop'

$brand = Get-Content -LiteralPath $BrandPath -Raw | ConvertFrom-Json
$brand.repoUrl = "https://github.com/$Repository"

if ($EngineJson) {
  $engine = Get-Content -LiteralPath $EngineJson -Raw | ConvertFrom-Json
  $prefix = "https://github.com/$Repository/releases/download/engine-"
  # Until 2027-01-02 this repository was called surface-ultra-local-ai, and the engine releases from before then still
  # say so. They are the same releases, so their address gets the name of today.
  $url = [string]$engine.url
  if ($Repository -ceq 'kingjones30/super-ultra') {
    $url = $url -creplace '^https://github\.com/kingjones30/surface-ultra-local-ai/', "https://github.com/$Repository/"
  }
  $sha = ([string]$engine.sha256).ToLowerInvariant()
  if (-not $url.StartsWith($prefix, [StringComparison]::Ordinal) -or $url -match '\s|\.\.|[?#]') {
    throw "engine.json url is not a release download of $Repository"
  }
  if ($sha -notmatch '^[0-9a-f]{64}$') { throw 'engine.json sha256 is not 64 hex characters' }
  $brand.engineUrl = $url
  $brand.engineSha256 = $sha
}

$json = $brand | ConvertTo-Json -Depth 10
[IO.File]::WriteAllText((Resolve-Path -LiteralPath $BrandPath).Path, $json + "`n", [Text.UTF8Encoding]::new($false))

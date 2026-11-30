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
  $url = [string]$engine.url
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

<#
.SYNOPSIS
Works out the version and tag for a stable (latest) or nightly release.

.DESCRIPTION
The newest v<x.y.z> tag is the last stable release. The next stable version is its patch + 1,
or the version in app/package.json when that is higher (a manual minor or major bump).
A nightly is a pre-release of the next stable version, so it always sorts above the installed
stable build and below the next one: <next>-nightly.<yyyymmdd>.<run>.

Nothing is committed: the release tag is the record of the version.
#>
[CmdletBinding()]
param(
  [ValidateSet('latest', 'nightly')]
  [string]$Channel = 'latest',
  [string]$PackageJson = 'app/package.json',
  [ValidateRange(0, 2147483647)]
  [int]$RunNumber = 0,
  # Tags to read instead of `git tag` (tests).
  [string[]]$Tags,
  [datetime]$Now = (Get-Date).ToUniversalTime()
)
$ErrorActionPreference = 'Stop'

if (-not $PSBoundParameters.ContainsKey('Tags')) {
  $Tags = @(git tag --list 'v*')
  if ($LASTEXITCODE -ne 0) { throw 'git tag failed' }
}

$pkgVersion = (Get-Content -LiteralPath $PackageJson -Raw | ConvertFrom-Json).version -replace '[-+].*$', ''
if ($pkgVersion -notmatch '^\d+\.\d+\.\d+$') { throw "app/package.json version '$pkgVersion' is not x.y.z" }

$next = [version]$pkgVersion
$released = @($Tags | Where-Object { $_ -match '^v\d+\.\d+\.\d+$' } | ForEach-Object { [version]$_.Substring(1) } | Sort-Object -Descending)
if ($released.Count -gt 0) {
  $last = $released[0]
  $bumped = [version]::new($last.Major, $last.Minor, $last.Build + 1)
  if ($bumped -gt $next) { $next = $bumped }
}
$base = '{0}.{1}.{2}' -f $next.Major, $next.Minor, $next.Build

if ($Channel -eq 'latest') {
  [pscustomobject]@{ version = $base; tag = "v$base" }
} else {
  $date = $Now.ToString('yyyyMMdd', [Globalization.CultureInfo]::InvariantCulture)
  # The tag must be the semver itself: electron-updater's GitHub provider skips release tags that are not
  # valid semver and reads the channel ("nightly") from the tag's pre-release part.
  $version = "$base-nightly.$date.$RunNumber"
  [pscustomobject]@{ version = $version; tag = "v$version" }
}

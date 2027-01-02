# Tests for Get-ReleaseVersion.ps1. Run: pwsh -File .github/scripts/Test-ReleaseVersion.ps1
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'Get-ReleaseVersion.ps1'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("su-version-test-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$failures = 0

function Write-Package([string]$version) {
  $path = Join-Path $tmp 'package.json'
  [IO.File]::WriteAllText($path, "{ `"name`": `"x`", `"version`": `"$version`" }")
  return $path
}

function Assert-Equal($actual, $expected, [string]$name) {
  if ($actual -ceq $expected) { Write-Output "PASS $name" }
  else { Write-Output "FAIL $name : expected '$expected', got '$actual'"; $script:failures++ }
}

# Compare two semver strings the way electron-updater does for x.y.z[-pre.n.n].
function Compare-SemVer([string]$a, [string]$b) {
  $pa = $a -split '-', 2; $pb = $b -split '-', 2
  $c = ([version]$pa[0]).CompareTo([version]$pb[0])
  if ($c -ne 0) { return $c }
  if ($pa.Count -eq 1 -and $pb.Count -eq 1) { return 0 }
  if ($pa.Count -eq 1) { return 1 }   # release > pre-release
  if ($pb.Count -eq 1) { return -1 }
  $ia = $pa[1] -split '\.'; $ib = $pb[1] -split '\.'
  for ($i = 0; $i -lt [Math]::Max($ia.Count, $ib.Count); $i++) {
    if ($i -ge $ia.Count) { return -1 }
    if ($i -ge $ib.Count) { return 1 }
    $na = 0L; $nb = 0L
    $isNa = [long]::TryParse($ia[$i], [ref]$na); $isNb = [long]::TryParse($ib[$i], [ref]$nb)
    if ($isNa -and $isNb) { $c = $na.CompareTo($nb) } else { $c = [string]::CompareOrdinal($ia[$i], $ib[$i]) }
    if ($c -ne 0) { return [Math]::Sign($c) }
  }
  return 0
}

try {
  $now = [datetime]::new(2026, 11, 30, 6, 0, 0, [DateTimeKind]::Utc)

  $pkg = Write-Package '1.0.0'
  $r = & $script -Channel latest -PackageJson $pkg -Tags @() -Now $now
  Assert-Equal $r.version '1.0.0' 'first stable uses package.json'
  Assert-Equal $r.tag 'v1.0.0' 'first stable tag'

  $r = & $script -Channel latest -PackageJson $pkg -Tags @('v1.0.0', 'v1.0.9', 'v1.0.10', 'nightly-20261129-4', 'vbad', 'v2.0') -Now $now
  Assert-Equal $r.version '1.0.11' 'stable bumps the highest tag numerically (1.0.10 > 1.0.9)'

  $pkg = Write-Package '1.2.0'
  $r = & $script -Channel latest -PackageJson $pkg -Tags @('v1.0.10') -Now $now
  Assert-Equal $r.version '1.2.0' 'manual minor bump in package.json wins'

  $pkg = Write-Package '1.0.0-nightly.20261129.3'
  $r = & $script -Channel nightly -PackageJson $pkg -Tags @('v1.0.5') -RunNumber 57 -Now $now
  Assert-Equal $r.version '1.0.6-nightly.20261130.57' 'nightly is a pre-release of the next stable'
  Assert-Equal $r.tag 'v1.0.6-nightly.20261130.57' 'nightly tag is the semver (electron-updater reads the channel from it)'

  $r = & $script -Channel latest -PackageJson $pkg -Tags @('v1.0.5', 'v1.0.6-nightly.20261130.57') -Now $now
  Assert-Equal $r.version '1.0.6' 'nightly tags do not count as stable releases'

  Assert-Equal ((Compare-SemVer '1.0.6-nightly.20261130.57' '1.0.5') -gt 0) $true 'nightly sorts above the installed stable'
  Assert-Equal ((Compare-SemVer '1.0.6-nightly.20261130.57' '1.0.6') -lt 0) $true 'nightly sorts below the next stable'
  Assert-Equal ((Compare-SemVer '1.0.6-nightly.20261130.58' '1.0.6-nightly.20261130.57') -gt 0) $true 'a later nightly run sorts higher'
  Assert-Equal ((Compare-SemVer '1.0.6-nightly.20261201.1' '1.0.6-nightly.20261130.99') -gt 0) $true 'a later nightly day sorts higher'

  $pkg = Write-Package 'not-a-version'
  $threw = $false
  try { & $script -Channel latest -PackageJson $pkg -Tags @() -Now $now | Out-Null } catch { $threw = $true }
  Assert-Equal $threw $true 'a bad package.json version is refused'

  # Set-BrandForBuild.ps1
  $brandScript = Join-Path $PSScriptRoot 'Set-BrandForBuild.ps1'
  $brandPath = Join-Path $tmp 'brand.json'
  $engine = Join-Path $tmp 'engine.json'
  $freshBrand = '{ "productName": "Super Ultra", "repoUrl": "", "engineUrl": "", "engineSha256": "" }'
  $sha = 'a' * 64

  [IO.File]::WriteAllText($brandPath, $freshBrand)
  & $brandScript -BrandPath $brandPath -Repository 'kingjones30/super-ultra'
  $b = Get-Content $brandPath -Raw | ConvertFrom-Json
  Assert-Equal $b.repoUrl 'https://github.com/kingjones30/super-ultra' 'brand repoUrl is set'
  Assert-Equal $b.engineUrl '' 'no engine release leaves engineUrl empty'

  [IO.File]::WriteAllText($engine, "{ `"url`": `"https://github.com/kingjones30/super-ultra/releases/download/engine-12613/super-ultra-engine-win-arm64.zip`", `"sha256`": `"$($sha.ToUpper())`" }")
  & $brandScript -BrandPath $brandPath -Repository 'kingjones30/super-ultra' -EngineJson $engine
  $b = Get-Content $brandPath -Raw | ConvertFrom-Json
  Assert-Equal $b.engineSha256 $sha 'engine sha256 is stored lower case'
  Assert-Equal ([IO.File]::ReadAllBytes($brandPath)[0] -ne 0xEF) $true 'brand.json is written without a BOM'

  # The engine releases from before the repository was renamed.
  $former = 'kingjones30/surface-ultra-local-ai/releases/download/engine-12974-4/super-ultra-engine-win-arm64.zip'
  [IO.File]::WriteAllText($engine, "{ `"url`": `"https://github.com/$former`", `"sha256`": `"$sha`" }")
  & $brandScript -BrandPath $brandPath -Repository 'kingjones30/super-ultra' -EngineJson $engine
  $b = Get-Content $brandPath -Raw | ConvertFrom-Json
  Assert-Equal $b.engineUrl 'https://github.com/kingjones30/super-ultra/releases/download/engine-12974-4/super-ultra-engine-win-arm64.zip' 'an engine release from before the rename gets the name of today'

  foreach ($case in @(
      @{ name = 'engine url of a name that only starts like the former one is refused'; url = 'https://github.com/kingjones30/surface-ultra-local-ai-x/releases/download/engine-1/x.zip'; sha = $sha },
      @{ name = 'engine url from another repository is refused'; url = 'https://github.com/someone/else/releases/download/engine-1/x.zip'; sha = $sha },
      @{ name = 'engine url over http is refused'; url = 'http://github.com/kingjones30/super-ultra/releases/download/engine-1/x.zip'; sha = $sha },
      @{ name = 'engine url with .. is refused'; url = 'https://github.com/kingjones30/super-ultra/releases/download/engine-1/../../x.zip'; sha = $sha },
      @{ name = 'engine sha256 that is not 64 hex is refused'; url = 'https://github.com/kingjones30/super-ultra/releases/download/engine-1/x.zip'; sha = 'abc' })) {
    [IO.File]::WriteAllText($brandPath, $freshBrand)
    [IO.File]::WriteAllText($engine, "{ `"url`": `"$($case.url)`", `"sha256`": `"$($case.sha)`" }")
    $threw = $false
    try { & $brandScript -BrandPath $brandPath -Repository 'kingjones30/super-ultra' -EngineJson $engine } catch { $threw = $true }
    Assert-Equal $threw $true $case.name
  }

  $threw = $false
  try { & $brandScript -BrandPath $brandPath -Repository 'bad repo; rm' } catch { $threw = $true }
  Assert-Equal $threw $true 'a malformed repository name is refused'
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force
}

if ($failures -gt 0) { Write-Output "$failures failure(s)"; exit 1 }
Write-Output 'All release version tests passed.'

# Downloads one recipe's files (model, projector, draft) from Hugging Face into
# the models folder, with resume and SHA-256 checks. Files already present with
# the right size are skipped.
#   .\scripts\Get-Model.ps1 -List
#   .\scripts\Get-Model.ps1 -Recipe minicpm-v-4.7-fast
param(
    [string]$Recipe,
    [switch]$List,
    [int]$MinBytesPerSec = 8000000,
    [string]$DownloadBase = 'https://huggingface.co'
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$catalog = Get-RecipeCatalog $settings

if ($List -or -not $Recipe) {
    $catalog.recipes | ForEach-Object {
        [pscustomobject]@{ Recipe = $_.id; Title = $_.title; MemoryGB = $_.memoryGB; Summary = $_.summary }
    } | Format-Table -AutoSize
    if (-not $Recipe) { Write-Host "Download one with: .\scripts\Get-Model.ps1 -Recipe <id>" }
    return
}

$entry = $catalog.recipes | Where-Object { $_.id -eq $Recipe }
if (-not $entry) {
    Write-Host "No recipe named '$Recipe'. Run .\scripts\Get-Model.ps1 -List to see the recipes." -ForegroundColor Red
    exit 1
}
if (-not (Get-Command curl.exe -ErrorAction SilentlyContinue)) {
    Write-Host "curl.exe not found. It ships with Windows 10 and later; check your PATH." -ForegroundColor Red
    exit 1
}
New-Item -ItemType Directory -Force $settings.ModelsDir | Out-Null

function Get-FileLengthLiteral([string]$Path) {
    $full = ConvertTo-ExtendedPath $Path
    if (-not (Test-Path -LiteralPath $full)) { return $null }
    return [int64](Get-Item -LiteralPath $full).Length
}

foreach ($file in $entry.files) {
    $dst = Get-RecipeFilePath $settings $file
    $part = "$dst.part"
    $expectedSize = [int64]$file.size
    $dstLiteral = ConvertTo-ExtendedPath $dst
    $partLiteral = ConvertTo-ExtendedPath $part
    $parent = Split-Path -Parent $dst
    if ($parent) { New-Item -ItemType Directory -Force -Path (ConvertTo-ExtendedPath $parent) | Out-Null }
    $dstLen = Get-FileLengthLiteral $dst
    if ($null -ne $dstLen -and $dstLen -eq $expectedSize) {
        Write-Host "$($file.saveAs): already present"
        continue
    }
    $segments = $file.path -split '/' | ForEach-Object { [uri]::EscapeDataString($_) }
    $baseUrl = $DownloadBase.TrimEnd('/')
    $url = "$baseUrl/$($file.repo)/resolve/main/$($segments -join '/')"
    for ($try = 1; $try -le 60; $try++) {
        $have = Get-FileLengthLiteral $part
        if ($null -eq $have) { $have = [int64]0 }
        if ($have -gt $expectedSize) {
            Write-Host "$($file.saveAs): partial file is larger than the catalog size, so it is discarded and the download starts again."
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            $have = [int64]0
        }
        if ($have -eq $expectedSize) { break }
        Write-Host ("{0:HH:mm:ss} {1}: attempt {2}, have {3:N0} of {4:N0} MB" -f (Get-Date), $file.saveAs, $try, ($have / 1MB), ($expectedSize / 1MB))
        & curl.exe -L --fail -s -S -C - --speed-limit $MinBytesPerSec --speed-time 30 -o $partLiteral $url
        $curlExit = $LASTEXITCODE
        $after = Get-FileLengthLiteral $part
        if ($null -eq $after) { $after = [int64]0 }
        if ($curlExit -eq 0 -and $after -eq $expectedSize) { break }
        if ($after -gt $expectedSize) {
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            $after = [int64]0
        }
        if ($curlExit -ne 0) {
            # curl 22 is an HTTP error. A shorter partial is kept so a later run can resume.
            # An empty error body is removed. Either way, do not spin through all 60 tries.
            if ($curlExit -eq 22 -and $have -eq 0) {
                Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            }
            Write-Host "$($file.saveAs): download failed (curl exit $curlExit). Run this command again to resume a partial file." -ForegroundColor Red
            exit $curlExit
        }
    }
    $finalLen = Get-FileLengthLiteral $part
    if ($null -eq $finalLen -or $finalLen -ne $expectedSize) {
        Write-Host "$($file.saveAs): download incomplete (size does not match the catalog). Run this command again to resume." -ForegroundColor Red
        exit 1
    }
    if ($file.sha256) {
        $got = (Get-FileHash -LiteralPath $partLiteral -Algorithm SHA256).Hash.ToLower()
        if ($got -ne ([string]$file.sha256).ToLower()) {
            Write-Host "$($file.saveAs): SHA-256 mismatch. Got $got, expected $($file.sha256). The partial file is kept at $part" -ForegroundColor Red
            exit 1
        }
        Write-Host "$($file.saveAs): SHA-256 verified"
    }
    Move-Item -LiteralPath $partLiteral -Destination $dstLiteral -Force
    Write-Host "$($file.saveAs): ok"
}
Write-Host "Recipe $Recipe is ready. Start it with .\scripts\Start-Local-Models.ps1"

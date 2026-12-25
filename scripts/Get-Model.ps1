# Downloads one recipe's files (model, projector, draft) from Hugging Face into
# the models folder, with resume and SHA-256 checks. A file already on disk is
# kept only when its size and SHA-256 both match the catalog.
# A dropped or stalled connection is resumed on a new one, with a growing pause,
# until no data has arrived for MaxStuckTries tries in a row. A file its publisher
# removed (HTTP 401, 403, 404 or 410) stops at once with a clear message.
#   .\scripts\Get-Model.ps1 -List
#   .\scripts\Get-Model.ps1 -Recipe minicpm-v-4.7-fast
param(
    [string]$Recipe,
    [switch]$List,
    # A connection that stays under this speed for StallSeconds is dropped and resumed on a new one.
    [int]$MinBytesPerSec = 1048576,
    [int]$StallSeconds = 60,
    [int]$MaxStuckTries = 10,
    [string]$DownloadBase = 'https://huggingface.co'
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$catalog = Get-RecipeCatalog $settings

if ($List -or -not $Recipe) {
    $budget = $null
    if ($settings.AutoFit) { $budget = Get-GpuMemoryBudget $settings }
    if ($budget) { Write-Host ("This PC: {0} GB of GPU memory, up to {1} GB per model. 'Fits' is the context each recipe gets here." -f $budget.UsableGB, $budget.BudgetGB) }
    $overrides = Get-PresetOverrides $settings
    $catalog.recipes | ForEach-Object {
        $run = Get-RecipeRunContext $settings $_ $overrides $budget
        $fits = switch ($run.Status) {
            'full' { "yes, $([int]($run.Context / 1024))K" }
            'reduced' { "yes, $([int]($run.Context / 1024))K (smaller context)" }
            'override' { "$([int]($run.Context / 1024))K (overrides.json)" }
            'too-big' { 'no, too big' }
            default { '?' }
        }
        [pscustomobject]@{ Recipe = $_.id; Fits = $fits; MemoryGB = $_.memoryGB; Summary = $_.summary }
    } | Format-Table -AutoSize
    if (-not $Recipe) { Write-Host "Download one with: .\scripts\Get-Model.ps1 -Recipe <id>" }
    return
}

if (-not (Test-RecipeId $Recipe)) {
    Write-Host "Recipe id '$Recipe' is not a valid id. Use letters, digits, '.', '_' or '-'." -ForegroundColor Red
    exit 1
}
$entry = $catalog.recipes | Where-Object { $_.id -eq $Recipe }
if (-not $entry) {
    Write-Host "No recipe named '$Recipe'. Run .\scripts\Get-Model.ps1 -List to see the recipes." -ForegroundColor Red
    exit 1
}
$policy = Get-DownloadPolicy $DownloadBase
if (-not $policy) {
    Write-Host "Refusing download base '$DownloadBase'. Model files are downloaded over HTTPS from huggingface.co only." -ForegroundColor Red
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
    if (-not (Test-Sha256String ([string]$file.sha256))) {
        Write-Host "$($file.saveAs): refusing to download a file that has no SHA-256." -ForegroundColor Red
        exit 1
    }
    if (-not (Test-SaveAsName ([string]$file.saveAs))) {
        Write-Host "Refusing saveAs '$($file.saveAs)'. It must be a file name in the models folder, not a path." -ForegroundColor Red
        exit 1
    }
    $dst = Get-RecipeDownloadPath $settings $file
    if (-not $dst) {
        Write-Host "Refusing saveAs '$($file.saveAs)'. The file would not stay in the models folder." -ForegroundColor Red
        exit 1
    }
    $url = Get-ModelFileUrl $DownloadBase ([string]$file.repo) ([string]$file.path)
    if (-not $url) {
        Write-Host "$($file.saveAs): refusing the download URL. Repo and path must stay on https://huggingface.co." -ForegroundColor Red
        exit 1
    }
    $part = "$dst.part"
    $expectedSize = [int64]$file.size
    if ($expectedSize -lt 1) {
        Write-Host "$($file.saveAs): refusing a file with no size in the catalog." -ForegroundColor Red
        exit 1
    }
    $expectedHash = ([string]$file.sha256).ToLower()
    $dstLiteral = ConvertTo-ExtendedPath $dst
    $partLiteral = ConvertTo-ExtendedPath $part
    $parent = Split-Path -Parent $dst
    if ($parent) { New-Item -ItemType Directory -Force -Path (ConvertTo-ExtendedPath $parent) | Out-Null }
    $dstLen = Get-FileLengthLiteral $dst
    if ($null -ne $dstLen -and $dstLen -eq $expectedSize) {
        $got = (Get-FileHash -LiteralPath $dstLiteral -Algorithm SHA256).Hash.ToLower()
        if ($got -eq $expectedHash) {
            Write-Host "$($file.saveAs): already present"
            continue
        }
        Write-Host "$($file.saveAs): the file on disk does not match the catalog SHA-256, so it will be downloaded again."
        Remove-Item -LiteralPath $dstLiteral -Force -ErrorAction SilentlyContinue
    }
    $stuck = 0
    $lastExit = 0
    # No cap on attempts while data keeps arriving: on a slow line (under the speed floor) every connection is cut
    # after StallSeconds and resumed, and a 40 GB file at 300 KB/s needs more than the old 2,000 tries. MaxStuckTries
    # still ends it when nothing arrives.
    $floor = $MinBytesPerSec
    $slowDrops = 0
    for ($try = 1; ; $try++) {
        $have = Get-FileLengthLiteral $part
        if ($null -eq $have) { $have = [int64]0 }
        if ($have -gt $expectedSize) {
            Write-Host "$($file.saveAs): partial file is larger than the catalog size, so it is discarded and the download starts again."
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            $have = [int64]0
        }
        if ($have -eq $expectedSize) { break }
        Write-Host ("{0:HH:mm:ss} {1}: attempt {2}, have {3:N0} of {4:N0} MB" -f (Get-Date), $file.saveAs, $try, ($have / 1MB), ($expectedSize / 1MB))
        $download = Invoke-ResumableDownload $url $partLiteral $policy $floor $StallSeconds
        $curlExit = $download.ExitCode
        $lastExit = $curlExit
        if ($curlExit -eq 0 -and -not (Test-RedirectTarget $download.EffectiveUrl $policy)) {
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            Write-Host "$($file.saveAs): refusing a redirect off https://huggingface.co (or onto another scheme)." -ForegroundColor Red
            exit 1
        }
        $after = Get-FileLengthLiteral $part
        if ($null -eq $after) { $after = [int64]0 }
        if ($curlExit -eq 0 -and $after -eq $expectedSize) { break }
        if ($after -gt $expectedSize) {
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            $after = [int64]0
        }
        $status = [int]$download.HttpCode
        if ($curlExit -eq 22 -and $status -eq 416) {
            # The server will not resume from this partial (the file behind the link changed): start it again.
            Write-Host "$($file.saveAs): the server would not resume this partial file, so it starts again."
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            $after = [int64]0
        } elseif ($curlExit -eq 22 -and -not (Test-TransientHttpStatus $status)) {
            # 401, 403, 404, 410: the publisher removed, renamed or locked the file. Trying again will not help.
            if ($have -eq 0) { Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue }
            Write-Host "$($file.saveAs): Hugging Face answered HTTP $status for $($file.repo)/$($file.path). The publisher moved or removed this file, so the recipe needs new files. Super Ultra downloads corrected recipes when it starts; try again after an update." -ForegroundColor Red
            exit 22
        } elseif ($curlExit -ne 0 -and $curlExit -ne 22 -and $script:TransientCurlExits -notcontains $curlExit) {
            Write-Host "$($file.saveAs): download failed (curl exit $curlExit). Run this command again to resume a partial file." -ForegroundColor Red
            exit $curlExit
        }
        # A dropped, stalled or throttled connection: resume on a new one. Give up only when nothing arrives.
        if ($after -gt $have) { $stuck = 0 } else { $stuck++ }
        # This line is slower than the floor: after three cut-but-progressing connections in a row, halve the floor
        # (down to 64 KB/s) so the download stops reconnecting every minute.
        if ($curlExit -eq 28 -and $after -gt $have) { $slowDrops++ } else { $slowDrops = 0 }
        if ($slowDrops -ge 3 -and $floor -gt 65536) {
            $floor = [int][Math]::Max(65536, $floor / 2)
            $slowDrops = 0
            Write-Host ("{0}: this connection is slow, so the speed floor is now {1:N0} KB/s." -f $file.saveAs, ($floor / 1KB))
        }
        if ($stuck -ge $MaxStuckTries) {
            Write-Host "$($file.saveAs): no data arrived in $MaxStuckTries tries in a row (last curl exit $curlExit, HTTP $status). Check the internet connection, then run this command again to resume." -ForegroundColor Red
            if ($curlExit -eq 0) { exit 1 }
            exit $curlExit
        }
        $wait = if ($stuck -eq 0) { 2 } else { [int][Math]::Min(60, 5 * [Math]::Pow(2, $stuck - 1)) }
        Write-Host ("{0}: connection ended at {1:N0} MB (curl exit {2}, HTTP {3}); resuming in {4} s." -f $file.saveAs, ($after / 1MB), $curlExit, $status, $wait)
        Start-Sleep -Seconds $wait
    }
    $finalLen = Get-FileLengthLiteral $part
    if ($null -eq $finalLen -or $finalLen -ne $expectedSize) {
        Write-Host "$($file.saveAs): download incomplete (size does not match the catalog, last curl exit $lastExit). Run this command again to resume." -ForegroundColor Red
        exit 1
    }
    $got = (Get-FileHash -LiteralPath $partLiteral -Algorithm SHA256).Hash.ToLower()
    if ($got -ne $expectedHash) {
        # A full-size file that fails the check can never pass later, so it is removed rather than resumed forever.
        Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
        Write-Host "$($file.saveAs): SHA-256 mismatch. The downloaded file is not the one this recipe was tested with, so it was deleted and not installed. If this happens again, the publisher replaced the file; Super Ultra downloads corrected recipes when it starts." -ForegroundColor Red
        exit 1
    }
    Write-Host "$($file.saveAs): SHA-256 verified"
    Move-Item -LiteralPath $partLiteral -Destination $dstLiteral -Force
    Write-Host "$($file.saveAs): ok"
}
Write-Host "Recipe $Recipe is ready. Start it with .\scripts\Start-Local-Models.ps1"

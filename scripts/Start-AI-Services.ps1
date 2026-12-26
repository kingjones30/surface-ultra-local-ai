# Starts the local AI services (embeddings, re-ranking, speech-to-text, text-to-speech) on
# http://127.0.0.1:9940 (port from config\settings.json: ServicesPort). With the NPU set up
# (.\scripts\Setup-NPU.ps1) the default models run on the NPU in FP16; without it the CPU INT8
# models from services\download_models.py answer instead (name "qwen3-embedding-0.6b" for
# embeddings - the NPU-only default embedder returns 503 without the NPU, it never swaps models
# silently). The GPU stays free for the chat models either way.
#   .\scripts\Start-AI-Services.ps1
#   $env:AI_SERVICES_NPU = '0'; .\scripts\Start-AI-Services.ps1   (CPU for everything)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$base = Get-ServicesBase $settings
$servicesDir = $settings.ServicesDir
$logDir = Join-Path $servicesDir 'logs'
$log = Join-Path $logDir 'ai-services.log'
$serverPy = Join-Path $settings.RepoRoot 'services\server.py'

# One start at a time (the sign-in shortcut and the app can both start the services): the check, the start and the
# PID file happen under this lock, so a second start sees the first one's PID and waits for it below.
$startLock = New-Object System.Threading.Mutex($false, 'Local\SuperUltra-AIServices-Start')
$haveLock = $false
try { $haveLock = $startLock.WaitOne(120000) } catch [System.Threading.AbandonedMutexException] { $haveLock = $true }  # its holder died: ours now
function Exit-StartLock { if ($script:haveLock) { $script:haveLock = $false; $startLock.ReleaseMutex() } }

if (Test-ServicesRunning $settings) {
    if (Test-SavedServicesOwned $settings) {
        Write-Host "AI services are already running at $base."
        exit 0
    }
    Write-Host "Port $($settings.ServicesPort) is already in use by another process, so the AI services were not started." -ForegroundColor Red
    exit 1
}
# A start already in progress: the saved PID is this repo's server.py, still loading (and on a first start compiling)
# the NPU models before it listens. Wait for it rather than start a second server compiling the same files.
if (Test-SavedServicesOwned $settings) {
    Exit-StartLock
    $savedPid = [int]([string](Get-Content -LiteralPath $settings.ServicesPidPath -TotalCount 1)).Trim()
    Write-Host "AI services are already starting (PID $savedPid); waiting for them to answer ..."
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while ($wait.Elapsed.TotalSeconds -lt 1800) {
        if (Test-ServicesRunning $settings) { Write-Host "AI services are running at $base (PID $savedPid)." -ForegroundColor Green; exit 0 }
        if (-not (Get-Process -Id $savedPid -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Seconds 2
    }
    Write-Host "The start in progress (PID $savedPid) did not answer. See $log.err, or stop it with .\scripts\Stop-AI-Services.ps1 and start again." -ForegroundColor Red
    exit 1
}
if (Test-TcpPortOpen '127.0.0.1' ([int]$settings.ServicesPort)) {
    Write-Host "Port $($settings.ServicesPort) is already in use, so the AI services were not started." -ForegroundColor Red
    exit 1
}
$python = $settings.ServicesPython
if (-not (Test-Path -LiteralPath $python)) {
    $python = (Get-Command python -ErrorAction SilentlyContinue).Source
    if (-not $python) {
        Write-Host "No Python found for the services. Run .\scripts\Setup-NPU.ps1 first (it creates services\.venv), or install Python 3.13." -ForegroundColor Red
        exit 1
    }
    Write-Host "services\.venv not found; using $python. For the NPU models run .\scripts\Setup-NPU.ps1." -ForegroundColor Yellow
}
if (-not (Test-Path -LiteralPath $serverPy)) { Write-Host "Missing file: $serverPy" -ForegroundColor Red; exit 1 }

New-Item -ItemType Directory -Force $logDir, $settings.ConfigDir | Out-Null
$env:PYTHONIOENCODING = 'utf-8'
$env:SURFACE_ULTRA_SERVICESDIR = $servicesDir
$env:SURFACE_ULTRA_SERVICESPORT = "$($settings.ServicesPort)"
Write-Host "Starting AI services on $($settings.ServicesPort) (data folder: $servicesDir) ..."
$sw = [Diagnostics.Stopwatch]::StartNew()
$proc = Start-Process -FilePath $python -ArgumentList (Format-ProcessArgumentList @($serverPy)) -WorkingDirectory $settings.RepoRoot -RedirectStandardOutput $log -RedirectStandardError "$log.err" -WindowStyle Hidden -PassThru
Set-Content -LiteralPath $settings.ServicesPidPath -Value $proc.Id -Encoding ascii
Exit-StartLock
# The services load (and on the first start compile) the NPU models before they answer: the first Granite Speech
# compile takes a few minutes. So the wait is not a fixed limit: it goes on while the log keeps growing, shows the
# newest log line every 15 s, and gives up after 4 minutes with no new log output (or 30 minutes in all).
function Get-LogLength { $n = 0; foreach ($f in @($log, "$log.err")) { if (Test-Path -LiteralPath $f) { $n += (Get-Item -LiteralPath $f).Length } }; $n }
$ready = $false
$stalled = $false
$lastLength = -1
$lastGrowth = $sw.Elapsed.TotalSeconds
$lastShown = 0
while (-not $proc.HasExited -and $sw.Elapsed.TotalSeconds -lt 1800) {
    try {
        if (-not $proc.HasExited -and (Invoke-RestMethod "$base/health" -TimeoutSec 2).status -eq 'ok') { $ready = $true; break }
    } catch {}
    $length = Get-LogLength
    if ($length -ne $lastLength) { $lastLength = $length; $lastGrowth = $sw.Elapsed.TotalSeconds }
    if ($sw.Elapsed.TotalSeconds - $lastGrowth -gt 240) { $stalled = $true; break }
    if ($sw.Elapsed.TotalSeconds - $lastShown -ge 15) {
        $lastShown = $sw.Elapsed.TotalSeconds
        $latest = foreach ($f in @($log, "$log.err")) { if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Tail 1 } }
        $latest = @($latest | Where-Object { $_ }) | Select-Object -Last 1
        Write-Host ("  still starting ({0:N0}s): {1}" -f $sw.Elapsed.TotalSeconds, $(if ($latest) { $latest } else { 'loading' }))
    }
    Start-Sleep -Milliseconds 500
}
if ($proc.HasExited -or -not $ready) {
    if (-not $proc.HasExited) {
        Write-Host ("The services process (PID {0}) is still running but did not answer: {1}. It was left running; stop it with .\scripts\Stop-AI-Services.ps1." -f $proc.Id, $(if ($stalled) { 'its log stopped growing for 4 minutes' } else { 'it took longer than 30 minutes' })) -ForegroundColor Red
    }
    # The PID file stays while the process runs, so Stop-AI-Services.ps1 can stop it.
    if ($proc.HasExited -and (Test-Path -LiteralPath $settings.ServicesPidPath)) {
        $savedPid = ([string](Get-Content -LiteralPath $settings.ServicesPidPath -TotalCount 1)).Trim()
        if ($savedPid -eq "$($proc.Id)") { Remove-Item -LiteralPath $settings.ServicesPidPath -ErrorAction SilentlyContinue }
    }
    Write-Host "AI services did not start. Last log lines ($log.err):" -ForegroundColor Red
    if (Test-Path -LiteralPath "$log.err") { Get-Content -LiteralPath "$log.err" -Tail 25 }
    exit 1
}
Write-Host ("Ready in {0:N0}s: {1}  (PID {2}, log {3})" -f $sw.Elapsed.TotalSeconds, $base, $proc.Id, $log) -ForegroundColor Green
$health = Invoke-RestMethod "$base/health" -TimeoutSec 5
if ($health.npu.ready) { Write-Host "NPU: ready (defaults and buckets: GET $base/v1/models)" }
else { Write-Host "NPU: not ready ($($health.npu.error)); CPU models will answer. Embeddings need `"model`": `"qwen3-embedding-0.6b`" without the NPU." -ForegroundColor Yellow }
exit 0

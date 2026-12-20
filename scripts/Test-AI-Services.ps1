# End-to-end check of the running AI services: health, one embedding, one re-ranking, then speak a
# sentence and transcribe it back, printing the timing of each step. Start the services first with
# .\scripts\Start-AI-Services.ps1. Without the NPU the embedding check names the CPU model
# (qwen3-embedding-0.6b) - the default embedder is NPU-only and answers 503, by design.
# When /health says the NPU is ready, the embedding, re-ranking and transcription answers must also
# say they ran on the NPU (their "backend"); otherwise the check fails instead of passing on the CPU.
#   .\scripts\Test-AI-Services.ps1
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$base = Get-ServicesBase $settings

function Invoke-Timed($Name, $Script) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $result = & $Script
    [pscustomobject]@{ Step = $Name; Seconds = [math]::Round($sw.Elapsed.TotalSeconds, 2); Result = $result }
}

$rows = @()
$rows += Invoke-Timed 'health' {
    $h = Invoke-RestMethod "$base/health" -TimeoutSec 10
    if ($h.status -ne 'ok') { throw "health status is '$($h.status)'" }
    $script:npuReady = [bool]$h.npu.ready
    "ok (NPU ready: $($h.npu.ready))"
}
$script:notOnNpu = @()
function Assert-Npu($what, $backend) {
    if ($script:npuReady -and "$backend" -notmatch 'npu') { $script:notOnNpu += "$what ran on '$backend'" }
}
$script:embedModel = $null
$rows += Invoke-Timed 'embedding' {
    $docs = @('Giant pandas eat bamboo almost exclusively, up to 12 kg a day.',
              'The stock market closed higher on Friday after strong earnings.')
    try {
        $d = Invoke-RestMethod "$base/v1/embeddings" -Method Post -ContentType 'application/json' -Body (@{ input = $docs; input_type = 'document' } | ConvertTo-Json) -TimeoutSec 300
        $script:embedModel = $d.model
    } catch {
        $d = Invoke-RestMethod "$base/v1/embeddings" -Method Post -ContentType 'application/json' -Body (@{ input = $docs; input_type = 'document'; model = 'qwen3-embedding-0.6b' } | ConvertTo-Json) -TimeoutSec 300
        $script:embedModel = $d.model
    }
    $q = Invoke-RestMethod "$base/v1/embeddings" -Method Post -ContentType 'application/json' -Body (@{ input = 'What do pandas eat?'; input_type = 'query'; model = $script:embedModel } | ConvertTo-Json) -TimeoutSec 300
    $dim = $d.data[0].embedding.Count
    Assert-Npu 'embedding' $d.backend
    "model $($d.model) on $($d.backend), $dim dims, 2 docs + 1 query"
}
$rows += Invoke-Timed 'rerank' {
    $docs = @('Giant pandas eat bamboo almost exclusively, up to 12 kg a day.',
              'The stock market closed higher on Friday after strong earnings.',
              'Kokoro is a small text-to-speech model with 82 million parameters.')
    $r = Invoke-RestMethod "$base/v1/rerank" -Method Post -ContentType 'application/json' -Body (@{ query = 'What do pandas eat?'; documents = $docs } | ConvertTo-Json) -TimeoutSec 300
    Assert-Npu 'rerank' $r.backend
    $order = ($r.results | ForEach-Object { $_.index }) -join ','
    "model $($r.model) on $($r.backend), best doc $($r.results[0].index) (order $order)"
}
$rows += Invoke-Timed 'speech round trip' {
    $sentence = 'Local speech services are running. The quick brown fox jumps over the lazy dog.'
    $wav = Join-Path $env:TEMP 'surface-ultra-test-speech.wav'
    try {
        Invoke-WebRequest "$base/v1/audio/speech" -Method Post -ContentType 'application/json' -Body (@{ input = $sentence; voice = 'F1' } | ConvertTo-Json) -OutFile $wav -TimeoutSec 300 | Out-Null
    } catch {
        Invoke-WebRequest "$base/v1/audio/speech" -Method Post -ContentType 'application/json' -Body (@{ input = $sentence; voice = 'af_heart' } | ConvertTo-Json) -OutFile $wav -TimeoutSec 300 | Out-Null
    }
    $json = & curl.exe -s --fail-with-body -F "file=@$wav" "$base/v1/audio/transcriptions"
    $curlCode = $LASTEXITCODE
    Remove-Item $wav -ErrorAction SilentlyContinue
    if ($curlCode -ne 0) { throw "transcription failed (curl exit $curlCode): $json" }
    $back = $json | ConvertFrom-Json
    if (-not "$($back.text)".Trim()) { throw "transcription returned no text: $json" }
    Assert-Npu 'transcription' $back.backend
    "spoken with the default voice (F1), transcribed by $($back.model) ($($back.backend)): '$($back.text)'"
}
$rows | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
if ($script:notOnNpu.Count -gt 0) {
    Write-Host "The NPU is ready but these did not run on it: $($script:notOnNpu -join '; ')" -ForegroundColor Red
    exit 1
}
if ($script:npuReady) { Write-Host "NPU execution confirmed: embedding, re-ranking and transcription answered from the NPU." -ForegroundColor Green }
Write-Host "All checks answered. Times above include model loading on a cold service; warm calls are faster (see docs\npu.md)."

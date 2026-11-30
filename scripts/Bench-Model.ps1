# Benchmarks one model through the already-running router (this script never
# starts its own server): prose, a code edit that repeats a file with one
# rename, and a long prompt. Prints generation and prompt tok/s and, when the
# recipe drafts tokens, the draft acceptance rate.
#   .\scripts\Bench-Model.ps1 -Model minicpm-v-4.7-fast
param(
    [Parameter(Mandatory)][string]$Model,
    [string]$Base = '',
    [int]$Runs = 2
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
if (-not $Base) { $Base = "$(Get-RouterBase $settings)/v1" }
if ($Base -notmatch '^https?://(127\.0\.0\.1|localhost)(:\d+)?(/|$)') {
    Write-Host "Refusing base '$Base'. The benchmark only talks to 127.0.0.1 or localhost." -ForegroundColor Red
    exit 1
}
$routerBase = $Base -replace '/v1$', ''

$routerOk = $false
try { $routerOk = ((Invoke-RestMethod "$routerBase/health" -TimeoutSec 3).status -eq 'ok') } catch {}
if (-not $routerOk) {
    Write-Host "The router is not running at $routerBase. Start it with .\scripts\Start-Local-Models.ps1 first; this benchmark never starts its own server." -ForegroundColor Red
    exit 1
}
$known = (Invoke-RestMethod "$routerBase/models" -TimeoutSec 5).data | Where-Object { $_.id -eq $Model }
if (-not $known) {
    Write-Host "The router has no model named '$Model'. Check recipes\catalog.json." -ForegroundColor Red
    exit 1
}

$plainPrompt = 'Explain in about 150 words how a hash map handles collisions.'
$code = (1..40 | ForEach-Object { "def handler_$_(request, user_id):`n    data = load_record(user_id)`n    if data is None:`n        return error_response(404)`n    return render(data, request)`n" }) -join "`n"
$editPrompt = "Here is a Python file:`n`n$code`n`nRewrite the whole file exactly, but rename load_record to fetch_record everywhere. Output only the code."
$longPrompt = ((1..300 | ForEach-Object { "Log line ${_}: service=api status=200 latency_ms=$($_ % 97) user=u$($_ % 13) path=/v1/items/$_" }) -join "`n") + "`n`nSummarize the latency pattern in two sentences."
$tests = [ordered]@{ prose = @{ p = $plainPrompt; n = 400 }; codeEdit = @{ p = $editPrompt; n = 800 }; longPrompt = @{ p = $longPrompt; n = 200 } }

Write-Host "Benchmarking $Model through $Base ($Runs run(s) per prompt) ..."
foreach ($k in $tests.Keys) {
    $results = foreach ($i in 1..$Runs) {
        $body = @{ model = $Model; messages = @(@{ role = 'user'; content = $tests[$k].p }); max_tokens = $tests[$k].n; cache_prompt = $false } | ConvertTo-Json -Depth 5
        try { (Invoke-RestMethod "$Base/chat/completions" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 900).timings } catch { $null }
    }
    $results = @($results | Where-Object { $_ })
    if (-not $results.Count) { "    {0,-10} request failed" -f $k; continue }
    $gen = ($results | Measure-Object predicted_per_second -Average).Average
    $pp = ($results | Measure-Object prompt_per_second -Average).Average
    $acc = ''
    if ($results[0].PSObject.Properties['draft_n']) {
        $dn = ($results | Measure-Object draft_n -Sum).Sum
        if ($dn) { $acc = '  draft accept {0:P0}' -f (($results | Measure-Object draft_n_accepted -Sum).Sum / $dn) }
    }
    "    {0,-10} gen {1,6:N1} tok/s ({2})   prompt {3,7:N0} tok/s{4}" -f $k, $gen, (($results | ForEach-Object { '{0:N0}' -f $_.predicted_per_second }) -join '/'), $pp, $acc
}

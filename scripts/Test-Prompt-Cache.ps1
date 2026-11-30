# Two-turn prompt-caching check through the local model router. Turn 1 sends a
# long fixed system prompt plus a question; turn 2 resends the same conversation
# plus the reply and a follow-up. Passes when turn 2 reuses at least 90% of
# turn 1's prompt tokens.
#   .\scripts\Test-Prompt-Cache.ps1 -Model minicpm-v-4.7-fast
param(
    [Parameter(Mandatory)][string]$Model,
    [string]$Base = '',
    [string]$Key = '',
    [int]$MaxTokens = 120
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
if (-not $Base) { $Base = "$(Get-RouterBase $settings)/v1" }
if ($Base -notmatch '^https?://(127\.0\.0\.1|localhost)(:\d+)?(/|$)') {
    Write-Host "Refusing base '$Base'. The prompt-cache check only talks to 127.0.0.1 or localhost." -ForegroundColor Red
    exit 1
}
$headers = @{}; if ($Key) { $headers.Authorization = "Bearer $Key" }
$rules = (1..60 | ForEach-Object { "Rule ${_}: when the user asks about topic $_, answer in plain English, cite the rule number, and keep the answer under 80 words." }) -join "`n"
$system = "You are a careful assistant for a home lab.`n$rules"
function Send-Chat($messages) {
    $body = @{ model = $Model; messages = $messages; max_tokens = $MaxTokens; temperature = 0 } | ConvertTo-Json -Depth 6
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try {
        $r = Invoke-RestMethod "$Base/chat/completions" -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 900
    } catch {
        $msg = [string]$_.Exception.Message
        if ($Key) { $msg = $msg.Replace($Key, '<redacted>') }
        Write-Host "The prompt-cache request failed: $msg" -ForegroundColor Red
        exit 1
    }
    $cached = $null
    if ($r.usage.prompt_tokens_details -and $null -ne $r.usage.prompt_tokens_details.cached_tokens) { $cached = [int]$r.usage.prompt_tokens_details.cached_tokens }
    elseif ($r.timings -and $null -ne $r.timings.cache_n) { $cached = [int]$r.timings.cache_n }
    [pscustomobject]@{ text = $r.choices[0].message.content; prompt = [int]$r.usage.prompt_tokens; cached = $cached
                       seconds = [math]::Round($sw.Elapsed.TotalSeconds, 2); prompt_ms = $(if ($r.timings) { [math]::Round($r.timings.prompt_ms) } else { $null }) }
}
$m1 = @(@{ role = 'system'; content = $system }, @{ role = 'user'; content = 'What does rule 7 say? One sentence.' })
$t1 = Send-Chat $m1
$m2 = $m1 + @(@{ role = 'assistant'; content = $t1.text }, @{ role = 'user'; content = 'And rule 42? One sentence.' })
$t2 = Send-Chat $m2
$pass = $null -ne $t2.cached -and $t2.cached -ge 0.9 * $t1.prompt
[pscustomobject]@{ model = $Model; base = $Base
    turn1_prompt = $t1.prompt; turn1_cached = $t1.cached; turn1_s = $t1.seconds; turn1_prompt_ms = $t1.prompt_ms
    turn2_prompt = $t2.prompt; turn2_cached = $t2.cached; turn2_s = $t2.seconds; turn2_prompt_ms = $t2.prompt_ms
    result = $(if ($pass) { 'PASS' } else { 'FAIL' }) } | Format-List

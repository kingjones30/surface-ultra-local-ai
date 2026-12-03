# Shows which recipes fit this PC's memory and at what context, and with -Measure proves it: loads every downloaded
# recipe through the router, reads the model's real GPU memory, sends a reply and runs the two-turn prompt-cache
# check. Writes a report to logs\fit-report-<date>.md to compare PCs (no user or computer names in it).
#   .\scripts\Test-Fit.ps1              # the fit table only (no models loaded)
#   .\scripts\Test-Fit.ps1 -Measure     # also load and check each downloaded recipe (start the router first)
param([switch]$Measure, [string[]]$Recipe = @())
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$catalog = Get-RecipeCatalog $settings
$overrides = Get-PresetOverrides $settings
$budget = Get-GpuMemoryBudget $settings
$cs = Get-CimInstance Win32_ComputerSystem
$gpu = $null
try { $gpu = (& (Join-Path $env:SystemRoot 'System32\nvidia-smi.exe') --query-gpu=name,driver_version --format=csv,noheader 2>$null | Select-Object -First 1) } catch {}
$lines = @('# Fit report', '', ("{0:yyyy-MM-dd HH:mm}" -f (Get-Date)), '')
$lines += '| PC | Value |'; $lines += '|---|---|'
$lines += "| GPU, driver | $gpu |"
$lines += ("| Memory Windows sees (outside the GPU carve-out) | {0:N1} GB |" -f ($cs.TotalPhysicalMemory / 1e9))
if ($budget) {
    $lines += "| Dedicated GPU memory | $($budget.DedicatedGB) GB |"
    $lines += "| Shared GPU memory (porting-guide formula) | $($budget.SharedGB) GB |"
    $lines += "| GPU memory a model may use (after $($script:FitReserveGB) GB for the desktop) | $($budget.BudgetGB) GB ($($budget.Source)) |"
} else { $lines += '| GPU memory | could not be read (no NVIDIA driver?), so nothing is resized |' }
$lines += ''; $lines += '| Recipe | Fits here | Needs (GB) at that context | Needs at 32K | Files on this PC |'; $lines += '|---|---|---|---|---|'
$rows = @()
foreach ($r in $catalog.recipes) {
    if ($Recipe.Count -and $Recipe -notcontains $r.id) { continue }
    $run = Get-RecipeRunContext $settings $r $overrides $budget
    $fits = switch ($run.Status) { 'full' { "yes, $([int]($run.Context / 1024))K" } 'reduced' { "yes, $([int]($run.Context / 1024))K (smaller)" } 'override' { "$([int]($run.Context / 1024))K (overrides.json)" } 'too-big' { 'no, too big' } default { '?' } }
    $have = Test-RecipeFilesPresent $settings $r
    $lines += "| $($r.id) | $fits | $($run.NeedGB) | $(Get-RecipeMemoryAt $r 32768) | $(if ($have) { 'yes' } else { 'no' }) |"
    $rows += [pscustomobject]@{ Recipe = $r; Run = $run; Have = $have }
}
$lines | Select-Object -Skip 4 | ForEach-Object { Write-Host $_ }

if ($Measure) {
    $base = Get-RouterBase $settings
    try { Invoke-RestMethod "$base/models" -TimeoutSec 5 | Out-Null } catch { Write-Host "The router is not running. Start it with .\scripts\Start-Local-Models.ps1, then run this again." -ForegroundColor Red; exit 1 }
    $lines += ''; $lines += '## Measured through the router'; $lines += ''
    $lines += '| Recipe | Context | Load + first reply | GPU memory, dedicated + shared (GB) | Estimate (GB) | Reply | Prompt cache |'; $lines += '|---|---|---|---|---|---|---|'
    foreach ($row in $rows | Where-Object { $_.Have -and $_.Run.Status -ne 'too-big' }) {
        $id = $row.Recipe.id
        Write-Host "Checking $id ..."
        $sw = [Diagnostics.Stopwatch]::StartNew(); $reply = 'FAILED'
        try {
            $body = @{ model = $id; messages = @(@{ role = 'user'; content = 'What is 47 * 83? Answer with the number only.' }); max_tokens = 1024; temperature = 0 } | ConvertTo-Json -Depth 5
            $res = Invoke-RestMethod "$base/v1/chat/completions" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 600
            $reply = if ([string]$res.choices[0].message.content -match '3901') { 'ok (3901)' } else { 'CHECK: ' + ([string]$res.choices[0].message.content).Trim() }
        } catch { $reply = "FAILED: $($_.Exception.Message)" }
        $load = $sw.Elapsed.TotalSeconds
        $mem = '?'
        $router = @(Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" | Where-Object { $_.CommandLine -match '--models-preset' } | ForEach-Object ProcessId)
        $child = Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" | Where-Object { $_.ParentProcessId -in $router } | Select-Object -First 1
        if ($child) {
            try {
                $ded = ((Get-Counter "\GPU Process Memory(pid_$($child.ProcessId)*)\Dedicated Usage" -ErrorAction Stop).CounterSamples | Measure-Object CookedValue -Sum).Sum
                $sh = ((Get-Counter "\GPU Process Memory(pid_$($child.ProcessId)*)\Shared Usage" -ErrorAction Stop).CounterSamples | Measure-Object CookedValue -Sum).Sum
                $mem = "{0:N1} + {1:N1} = {2:N1}" -f ($ded / 1e9), ($sh / 1e9), (($ded + $sh) / 1e9)
            } catch {}
        }
        $cache = 'not run'
        try {
            $out = & "$PSScriptRoot\Test-Prompt-Cache.ps1" -Model $id 2>&1 | Out-String
            $m = [regex]::Match($out, 'turn2_cached\s*:\s*(\d+)'); $p = [regex]::Match($out, 'turn2_prompt\s*:\s*(\d+)'); $ok = [regex]::Match($out, 'result\s*:\s*(\w+)')
            if ($ok.Success) { $cache = "$($ok.Groups[1].Value) ($($m.Groups[1].Value) of $($p.Groups[1].Value))" }
        } catch { $cache = 'FAILED' }
        $lines += ("| {0} | {1}K | {2:N0} s | {3} | {4} | {5} | {6} |" -f $id, [int]($row.Run.Context / 1024), $load, $mem, $row.Run.NeedGB, $reply, $cache)
        try { Invoke-RestMethod "$base/models/unload" -Method Post -ContentType 'application/json' -Body (@{ model = $id } | ConvertTo-Json) | Out-Null } catch {}
        Start-Sleep 5
    }
}
New-Item -ItemType Directory -Force $settings.LogDir | Out-Null
$report = Join-Path $settings.LogDir ("fit-report-{0:yyyyMMdd-HHmm}.md" -f (Get-Date))
Set-Content -Path $report -Value $lines -Encoding utf8
Write-Host "Report: $report"

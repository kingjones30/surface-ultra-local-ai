# Starting the app a second time: beside an open one, and right after one that was ended. again.ps1 SuperUltra.exe FOLDER
param([string]$App, [string]$Data)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Data | Out-Null
$env:SUPER_ULTRA_NATIVE_DATA = (Resolve-Path $Data).Path
$env:SUPER_ULTRA_OFFLINE = '1'
Set-Content -LiteralPath "$Data\settings.json" '{"routerPort":9991}'
$script:steps = 0; $script:wrong = 0
function Confirm-That([bool]$Ok, [string]$What) {
    $script:steps++
    if (-not $Ok) { $script:wrong++; "FAIL $What" }
}
function Wait-Window($P) {
    for ($k = 0; $k -lt 100 -and -not $P.HasExited -and $P.MainWindowHandle -eq 0; $k++) { Start-Sleep -Milliseconds 100; $P.Refresh() }
    return (-not $P.HasExited -and $P.MainWindowHandle -ne 0)
}
$first = Start-Process $App -PassThru
try {
    Confirm-That (Wait-Window $first) 'the app opens its window'
    $second = Start-Process $App -PassThru
    Confirm-That ($second.WaitForExit(5000)) 'a second start ends by itself'
    Confirm-That (-not $first.HasExited) 'and the first one stays'
    # A copy that is still ending holds the name for a while and has no window any more.
    Stop-Process -Id $first.Id -Force
    $first.WaitForExit()
    $folder = [Text.Encoding]::UTF8.GetBytes($env:SUPER_ULTRA_NATIVE_DATA.ToLowerInvariant())
    $mark = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($folder)).Substring(0, 16).ToLowerInvariant()
    $new = $false
    $name = [Threading.Mutex]::new($true, "Local\com.kingjones.superultra.native.$mark", [ref]$new)
    Confirm-That $new 'the name is free after the end'
    $first = Start-Process $App -PassThru
    Start-Sleep -Milliseconds 1500
    Confirm-That (-not $first.HasExited) 'a start beside an ending copy waits for it'
    $name.ReleaseMutex()
    $name.Dispose()
    Confirm-That (Wait-Window $first) 'and then opens its window'
    foreach ($round in 1..5) {
        Stop-Process -Id $first.Id -Force
        $first = Start-Process $App -PassThru
        Confirm-That (Wait-Window $first) "a start right after the end opens the window, round $round"
    }
} finally {
    if (-not $first.HasExited) { Stop-Process -Id $first.Id -Force }
}
if ($script:wrong) { exit 1 }
"window: $($script:steps) steps passed"

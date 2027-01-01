# The counting half of tools/soak.sh.
param([int]$Id, [double]$Minutes, [string]$Drive, [string]$Round)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Soak -Name User -MemberDefinition '[DllImport("user32.dll")] public static extern int GetGuiResources(IntPtr process, int which);'
function Read-Use {
    $p = Get-Process -Id $Id
    $m = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "IDProcess = $Id"
    [pscustomobject]@{
        MB = [math]::Round($m.WorkingSetPrivate / 1MB, 1); Committed = [math]::Round($m.PrivateBytes / 1MB, 1); Handles = $p.HandleCount; Threads = $p.Threads.Count
        Gdi = [Soak.User]::GetGuiResources($p.Handle, 0); User = [Soak.User]::GetGuiResources($p.Handle, 1); Cpu = $p.TotalProcessorTime.TotalMilliseconds
    }
}
$end = (Get-Date).AddMinutes($Minutes)
$all = @()
$failed = 0
while ((Get-Date) -lt $end) {
    $said = & $Drive $Id $Round
    if ($LASTEXITCODE) { $failed++; Write-Host ($said | Select-String FAIL) }
    $all += Read-Use
}
$n = $all.Count
if ($n -lt 10) { throw "Only $n rounds; give it more time." }
$tenth = [math]::Max(3, [int]($n / 10))
function Get-Middle($values) { ($values | Sort-Object)[[int](@($values).Count / 2)] }
$grew = @()
foreach ($what in 'MB', 'Committed', 'Handles', 'Threads', 'Gdi', 'User') {
    $first = Get-Middle ($all[$tenth..(2 * $tenth - 1)].$what)
    $last = Get-Middle ($all[(-$tenth)..-1].$what)
    # Some up and down is normal: caches are emptied by time, not by number.
    $room = @{ MB = 8; Committed = 12; Handles = 30; Threads = 6; Gdi = 10; User = 10 }[$what]
    Write-Host ('{0,-10} {1,8} -> {2,8}' -f $what, $first, $last)
    if ($last -gt $first + $room) { $grew += $what }
}
Start-Sleep 5
$before = (Read-Use).Cpu
Start-Sleep 60
$idle = [math]::Round(((Read-Use).Cpu - $before) / 60, 1)
Write-Host "idle: $idle ms of processor time per second"
Write-Host "soak: $n rounds in $Minutes minutes, $failed with a failure$(if ($grew) { ', GREW: ' + ($grew -join ', ') })"
exit [int]($grew.Count -gt 0 -or $failed -gt 0 -or $idle -gt 20)

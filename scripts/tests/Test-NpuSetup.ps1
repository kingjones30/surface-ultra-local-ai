# Setup-NPU.ps1 checks that need no NPU, zip or network (GitHub issue #42): the TensorRT wheel choice
# for the wheels a TensorRT Enterprise 11.5 zip really contains, and the cuDLA version default.
#   .\scripts\tests\Test-NpuSetup.ps1
$ErrorActionPreference = 'Stop'
$setup = Join-Path $PSScriptRoot '..\Setup-NPU.ps1'
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $setup).Path, [ref]$null, [ref]$errors)
if ($errors) { throw "Setup-NPU.ps1 does not parse" }
$fn = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Select-TensorRtWheel' }, $true) | Select-Object -First 1
if (-not $fn) { throw "Select-TensorRtWheel not found in Setup-NPU.ps1" }
. ([scriptblock]::Create($fn.Extent.Text))

$failed = 0
function Check($name, $got, $want) {
    if ($got -eq $want) { Write-Host "PASS $name" } else { Write-Host "FAIL $name : got '$got', want '$want'" -ForegroundColor Red; $script:failed++ }
}

# The wheels inside TensorRT-Enterprise-11.5.0.63-Windows-arm64-cuda-13.5 (zip order). The old code took the first
# '*.whl' when no '*bindings*' wheel existed, which installed tensorrt_dispatch (no builder).
$enterprise = @(
    'tensorrt_dispatch-11.5.0.63-cp313-none-win_arm64.whl', 'tensorrt_dispatch-11.5.0.63-cp311-none-win_arm64.whl',
    'tensorrt-11.5.0.63-cp314-none-win_arm64.whl', 'tensorrt_dispatch-11.5.0.63-cp314-none-win_arm64.whl',
    'tensorrt_lean-11.5.0.63-cp313-none-win_arm64.whl', 'tensorrt_lean-11.5.0.63-cp314-none-win_arm64.whl',
    'tensorrt_lean-11.5.0.63-cp312-none-win_arm64.whl', 'tensorrt-11.5.0.63-cp313-none-win_arm64.whl',
    'tensorrt-11.5.0.63-cp312-none-win_arm64.whl', 'tensorrt-11.5.0.63-cp311-none-win_arm64.whl')
Check 'Enterprise zip: the full cp313 wheel' (Select-TensorRtWheel $enterprise) 'tensorrt-11.5.0.63-cp313-none-win_arm64.whl'
Check 'bindings zip: the cp313 bindings wheel' (Select-TensorRtWheel @('tensorrt_dispatch-11.5.0.63-cp313-none-win_arm64.whl', 'tensorrt_cu13_bindings-11.5.0.63-cp313-none-win_arm64.whl')) 'tensorrt_cu13_bindings-11.5.0.63-cp313-none-win_arm64.whl'
Check 'only dispatch and lean: nothing' (Select-TensorRtWheel @('tensorrt_dispatch-11.5.0.63-cp313-none-win_arm64.whl', 'tensorrt_lean-11.5.0.63-cp313-none-win_arm64.whl')) $null
Check 'wrong Python: nothing' (Select-TensorRtWheel @('tensorrt-11.5.0.63-cp314-none-win_arm64.whl')) $null
Check 'x64 wheel: nothing' (Select-TensorRtWheel @('tensorrt-11.5.0.63-cp313-none-win_amd64.whl')) $null

$param = $ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'CudaVersion' }
Check 'cuDLA version defaults to the newest 13.5.x (no fixed 13.5.25)' $param.DefaultValue.Extent.Text "''"
$text = Get-Content -Raw $setup
Check 'plugin DLL is unpacked' ($text -match "'nvinfer_plugin_11\.dll'") $true
Check 'compile step passes --all for -AllModels' ($text -match "'--all'") $true

# Windows PowerShell 5.1 under 'Stop' turned a native command's stderr line into a terminating error, so a probe
# warning aborted Setup-NPU instead of printing the CPU fallback. Invoke-Native judges by the exit code instead.
. (Join-Path $PSScriptRoot '..\common.ps1')
$cmdExe = Join-Path ([Environment]::SystemDirectory) 'cmd.exe'
$survived = $false; $out = ''
try { $out = Invoke-Native { & $cmdExe /d /c 'echo out& echo warn 1>&2& exit /b 3' } | Out-String; $survived = $true } catch {}
Check 'stderr from a native command does not abort the script' $survived $true
Check 'its exit code is kept' $LASTEXITCODE 3
Check 'stderr comes back as text' (($out -replace '\s+', ' ').Trim()) 'out warn'
$dropped = Invoke-Native -DropErrors { & $cmdExe /d /c 'echo out& echo warn 1>&2' } | Out-String
Check '-DropErrors keeps only stdout' $dropped.Trim() 'out'
Check 'Setup-NPU captures no native stderr outside Invoke-Native or try/catch' ($text -match '(?m)^\s*(\$\w+ = )?& \$venvPython[^\r\n]*2>') $false
$ErrorActionPreference = 'Stop'

if ($failed) { throw "$failed NPU setup check(s) failed" }
Write-Host "All NPU setup checks passed"

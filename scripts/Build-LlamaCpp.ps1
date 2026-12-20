# Builds the llama.cpp CUDA binaries used by the recipes: fetches exactly the
# pinned release (b12974, commit 72a780e, 2026-12-04: Qwen 4 support, DSpark
# drafting merged), applies patches\llama.cpp\nvfp4-unit-scales-b12974.patch
# (NVFP4 files made before scale tensors were stored load as before) and
# patches\llama.cpp\thinking-fixes-b12974.patch (short answers left inside an
# unclosed thinking block come back as the reply) and
# patches\llama.cpp\router-always-on-b12974.patch (the router never unloads an
# always-on model, one with load-on-startup, to make room for another), builds
# for the RTX Spark GPU (sm_121a) with CUDA, and copies the binaries into
# bin\llama.cpp\.
# Needs Visual Studio Build Tools (Arm64), a CUDA toolkit with nvcc, CMake,
# Ninja and git; prints what is missing instead of failing obscurely.
#   .\scripts\Build-LlamaCpp.ps1
#   .\scripts\Build-LlamaCpp.ps1 -WithDory   # also apply patches\llama.cpp\dory-pr30306-on-b12974.patch
param(
    [string]$SourceDir = '',
    [string]$CudaRoot = '',
    [int]$Jobs = 16,
    # -Portable: build CPU code for the features every RTX Spark N1X has, instead of whatever the machine doing the
    # build has. Use it for builds made on another computer (the GitHub engine workflow does).
    [switch]$Portable,
    # -WithDory: add NVIDIA Nemotron Labs Dory support (llama.cpp pull request #30306, not merged upstream yet). The
    # released engine is built without it; the Dory recipe needs this build.
    [switch]$WithDory
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$root = $settings.RepoRoot
if (-not $SourceDir) { $SourceDir = Join-Path $root 'build\llama.cpp-b12974' }
$outDir = Join-Path $root 'bin\llama.cpp'
$pinnedCommit = '72a780e'
$buildNumber = '12974'
# Raised when the released engine is rebuilt from the same llama.cpp commit (build flags or patches changed): the
# engine workflow then publishes engine-<build>-<revision>, because a published engine release is never replaced.
# Revision 2: engine-12974 needed OpenSSL DLLs it did not carry.
# Revision 3: thinking fixes (short answers left in an unclosed thinking block, thinking off next to a preset effort,
# effort none/off as thinking off, thinking off on templates without a switch, thinking limits on Inkling, Nemotron
# and Muse Glimmer, template refusals as 400, a load a client gave up on, a presets reload while a model answers).
# Revision 4: always-on models (load-on-startup) are never the model the router unloads to make room.
$engineRevision = '4'

$missing = @()

# --- Visual Studio Build Tools (Arm64 vcvarsall) ---
$vcvars = $null
$vswhereCandidates = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe')
)
foreach ($vswhere in $vswhereCandidates) {
    if (Test-Path $vswhere) {
        $installPath = Invoke-Native -DropErrors { & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.ARM64 -property installationPath } | Select-Object -First 1
        if ($installPath) {
            $candidate = Join-Path $installPath 'VC\Auxiliary\Build\vcvarsall.bat'
            if (Test-Path $candidate) { $vcvars = $candidate }
        }
    }
}
if (-not $vcvars) {
    foreach ($edition in 'BuildTools', 'Community', 'Professional', 'Enterprise') {
        $candidate = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\2022\$edition\VC\Auxiliary\Build\vcvarsall.bat"
        if (Test-Path $candidate) { $vcvars = $candidate; break }
    }
}
if (-not $vcvars) {
    $missing += "Visual Studio 2022 Build Tools with the VC tools for Arm64: install with 'winget install Microsoft.VisualStudio.2022.BuildTools', choose the 'Desktop development with C++' workload and the Arm64 build tools component, plus a Windows 11 SDK."
}

# --- CUDA toolkit (nvcc) ---
$nvcc = $null
if ($CudaRoot -and (Test-Path (Join-Path $CudaRoot 'bin\nvcc.exe'))) {
    $nvcc = Join-Path $CudaRoot 'bin\nvcc.exe'
}
elseif ($env:CUDA_PATH -and (Test-Path (Join-Path $env:CUDA_PATH 'bin\nvcc.exe'))) {
    $CudaRoot = $env:CUDA_PATH; $nvcc = Join-Path $CudaRoot 'bin\nvcc.exe'
}
else {
    $cmd = Get-Command nvcc -ErrorAction SilentlyContinue
    if ($cmd) { $nvcc = $cmd.Source; $CudaRoot = Split-Path (Split-Path $nvcc -Parent) -Parent }
}
if (-not $CudaRoot) { $CudaRoot = $env:CUDA_PATH }
if (-not $nvcc) {
    $missing += "CUDA toolkit for Windows on Arm64 (nvcc not found): the winget CUDA package is x64-only, so unzip the CUDA 13.5 windows-arm64 redistributables (cuda_nvcc, cuda_crt, libnvvm, cuda_cudart, cccl, libcublas, cuda_nvrtc, libnvptxcompiler, libnvjitlink, libnvfatbin, cuda_profiler_api, cuda_nvml_dev) into one folder and pass it as -CudaRoot <folder>."
}

$cmake = Get-Command cmake -ErrorAction SilentlyContinue
if (-not $cmake) { $missing += "CMake: install it (for example 'pip install cmake' in a Python venv, or 'winget install Kitware.CMake') and make sure cmake is on PATH." }
$ninja = Get-Command ninja -ErrorAction SilentlyContinue
if (-not $ninja) { $missing += "Ninja: install it (for example 'pip install ninja') and make sure ninja is on PATH." }
$git = Get-Command git -ErrorAction SilentlyContinue
if (-not $git) { $missing += "git: install it with 'winget install Git.Git'." }

if ($missing.Count -gt 0) {
    Write-Host "Cannot build yet. Missing:" -ForegroundColor Red
    $missing | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
    exit 1
}

# --- Fetch exactly the pinned commit (shallow) ---
# 72a780e is llama.cpp release b12974 (2026-12-04). Fetch just that commit by its full hash instead of cloning the
# whole history.
$fullCommit = '72a780e6a6b5e64aee96379f67765760003d7948'
$repoDir = Join-Path $SourceDir 'llama.cpp'
New-Item -ItemType Directory -Force $repoDir | Out-Null
Push-Location $repoDir
try {
    if (-not (Test-Path '.git')) {
        & $git.Source init -q
        & $git.Source remote add origin https://github.com/ggml-org/llama.cpp.git
    }
    & $git.Source fetch --depth 1 origin $fullCommit
    if ($LASTEXITCODE -ne 0) { throw "Could not fetch llama.cpp commit $fullCommit from GitHub." }
    & $git.Source checkout -q --force FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { throw "Could not check out llama.cpp commit $fullCommit." }
    # Drop files an earlier -WithDory build added (CMake globs src/models/*.cpp), keeping the build folder.
    & $git.Source clean -fdq -e build-cuda
    if ($LASTEXITCODE -ne 0) { throw "Could not clean the llama.cpp source folder." }
    # Always: NVFP4 weights whose file has no scale tensor (made before llama.cpp stored them, such as the MiniCPM-V
    # 4.7 and Gemma 4 31B recipe files) get a 1.0 scale, as older builds computed, instead of being refused.
    $unitPatch = Join-Path $root 'patches\llama.cpp\nvfp4-unit-scales-b12974.patch'
    if (-not (Test-Path -LiteralPath $unitPatch)) { throw "Patch not found: $unitPatch" }
    & $git.Source apply --ignore-whitespace --whitespace=nowarn $unitPatch
    if ($LASTEXITCODE -ne 0) { throw "Could not apply the NVFP4 unit-scale patch to llama.cpp commit $fullCommit." }
    # Always: thinking fixes (docs\building-llama-cpp.md, "The thinking fixes patch"): short answers left in an unclosed
    # thinking block come back as the reply; thinking off drops a preset effort; a template refusal answers 400; Inkling's
    # thinking limit 0 ends in an answer; a load a client gave up on starts again for the next request.
    $thinkPatch = Join-Path $root 'patches\llama.cpp\thinking-fixes-b12974.patch'
    if (-not (Test-Path -LiteralPath $thinkPatch)) { throw "Patch not found: $thinkPatch" }
    & $git.Source apply --ignore-whitespace --whitespace=nowarn $thinkPatch
    if ($LASTEXITCODE -ne 0) { throw "Could not apply the thinking fixes patch to llama.cpp commit $fullCommit." }
    # Always: an always-on model (load-on-startup in the presets) is never the one the router unloads to make room, so
    # a model that comes and goes replaces the other model that comes and goes (docs\building-llama-cpp.md).
    $pinPatch = Join-Path $root 'patches\llama.cpp\router-always-on-b12974.patch'
    if (-not (Test-Path -LiteralPath $pinPatch)) { throw "Patch not found: $pinPatch" }
    & $git.Source apply --ignore-whitespace --whitespace=nowarn $pinPatch
    if ($LASTEXITCODE -ne 0) { throw "Could not apply the always-on patch to llama.cpp commit $fullCommit." }
    $commitLabel = "$pinnedCommit-units-think-pin"
    if ($WithDory) {
        $patch = Join-Path $root 'patches\llama.cpp\dory-pr30306-on-b12974.patch'
        if (-not (Test-Path -LiteralPath $patch)) { throw "Patch not found: $patch" }
        & $git.Source apply --ignore-whitespace --whitespace=nowarn $patch
        if ($LASTEXITCODE -ne 0) { throw "Could not apply the Dory patch to llama.cpp commit $fullCommit." }
        $commitLabel = "$pinnedCommit-units-think-pin-dory"
        Write-Host "Applied the Dory patch (llama.cpp pull request #30306)."
    }

    # --- Configure and build (same flags as the original build) ---
    $buildDir = Join-Path $repoDir 'build-cuda'
    $configureArgs = @(
        '-S', '.', '-B', 'build-cuda', '-G', 'Ninja',
        '-DCMAKE_BUILD_TYPE=Release',
        '-DGGML_CUDA=ON',
        '-DCMAKE_CUDA_ARCHITECTURES=121a-real',
        "-DCUDAToolkit_ROOT=$CudaRoot",
        "-DCMAKE_CUDA_COMPILER=$nvcc",
        # MSVC on Arm64 accepts only GGML_NATIVE=ON: it has no -mcpu, so ggml probes the build machine's CPU features.
        '-DGGML_NATIVE=ON',
        '-DLLAMA_CURL=OFF',
        # No HTTPS in the server: the app downloads models itself. Left on, a build machine with OpenSSL installed
        # (GitHub's runner has it) links libssl and libcrypto, and the engine then fails to start without their DLLs.
        '-DLLAMA_OPENSSL=OFF',
        '-DLLAMA_BUILD_TESTS=OFF',
        '-DLLAMA_BUILD_EXAMPLES=OFF',
        "-DLLAMA_BUILD_NUMBER=$buildNumber",
        "-DLLAMA_BUILD_COMMIT=$commitLabel"
    )
    if ($Portable) {
        # Portable: pin the CPU feature probes to what every RTX Spark N1X has (dot product, int8 matrix multiply,
        # FMA; no SVE or SME), so the engine is the same whichever machine builds it. GGML_NATIVE=OFF cannot be used:
        # ggml refuses it with MSVC on Arm64. The GPU does the heavy work either way.
        $configureArgs += @('-DGGML_MACHINE_SUPPORTS_dotprod=1', '-DGGML_MACHINE_SUPPORTS_i8mm=1', '-DGGML_MACHINE_SUPPORTS_fma=1',
            '-DGGML_MACHINE_SUPPORTS_sve=0', '-DGGML_MACHINE_SUPPORTS_nosve=1', '-DGGML_MACHINE_SUPPORTS_sme=0', '-DGGML_MACHINE_SUPPORTS_nosme=1')
    }
    $buildScript = Join-Path $SourceDir 'build-run.cmd'
    # cmd.exe reads this file. Every path is quoted and % is escaped, so a path cannot start another command; delayed
    # expansion is off (also when the registry turns it on), so ! in a path is literal.
    $quotedConfigure = ($configureArgs | ForEach-Object { Format-CmdExeArg $_ }) -join ' '
    $lines = @(
        '@echo off',
        'setlocal DisableDelayedExpansion',
        "call $(Format-CmdExeArg $vcvars) arm64",
        (Format-CmdSet 'CUDA_PATH' $CudaRoot),
        (Format-CmdSet 'PATH' "$CudaRoot\bin;$CudaRoot\bin\arm64;" 'PATH'),
        "cd /d $(Format-CmdExeArg $repoDir)",
        "cmake $quotedConfigure",
        'if errorlevel 1 exit /b 1',
        "cmake --build build-cuda --config Release --target llama-server llama-bench llama-perplexity llama-quantize -j $Jobs",
        'exit /b %errorlevel%'
    )
    Set-Content -Path $buildScript -Value $lines -Encoding ascii
    & cmd.exe /v:off /c (Format-CmdExeArg $buildScript)
    if ($LASTEXITCODE -ne 0) { Write-Host "Build failed. See the output above." -ForegroundColor Red; exit 1 }

    # --- Copy the binaries next to where the scripts expect them ---
    $binDir = Join-Path $buildDir 'bin'
    if (-not (Test-Path $binDir)) { $binDir = $buildDir }
    New-Item -ItemType Directory -Force $outDir | Out-Null
    foreach ($exe in 'llama-server.exe', 'llama-bench.exe', 'llama-perplexity.exe', 'llama-quantize.exe') {
        $src = Join-Path $binDir $exe
        if (Test-Path $src) { Copy-Item $src $outDir -Force; Write-Host "copied $exe" }
    }
    Get-ChildItem $binDir -Filter '*.dll' -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item $_.FullName $outDir -Force }
    # CUDA runtime DLLs (NVIDIA redistributables): ggml-cuda.dll links cuBLAS, so a PC without a CUDA toolkit needs them
    # next to the binaries. CUDA 13 keeps them in bin\arm64, older layouts in bin.
    $missingDlls = @()
    foreach ($dll in 'cudart64_13.dll', 'cublas64_13.dll', 'cublasLt64_13.dll') {
        $src = @((Join-Path $CudaRoot "bin\arm64\$dll"), (Join-Path $CudaRoot "bin\$dll")) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if ($src) { Copy-Item -LiteralPath $src $outDir -Force; Write-Host "copied $dll" } else { $missingDlls += $dll }
    }
    if ($missingDlls.Count -gt 0) {
        $msg = "CUDA runtime DLLs not found in $CudaRoot\bin\arm64 or $CudaRoot\bin: $($missingDlls -join ', ')."
        # A portable build is the released engine: it must run on a PC with no CUDA toolkit.
        if ($Portable) { throw "$msg A portable engine must carry them." }
        Write-Host "$msg llama-server will need them on PATH." -ForegroundColor Yellow
    }
    # The Visual C++ runtime and OpenMP DLLs (Microsoft redistributables, in Visual Studio's VC\Redist\MSVC), so the
    # engine does not depend on the Visual C++ Redistributable being installed.
    $vcDir = Split-Path (Split-Path (Split-Path $vcvars -Parent) -Parent) -Parent
    $redist = Get-ChildItem (Join-Path $vcDir 'Redist\MSVC') -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path (Join-Path $_.FullName 'arm64')) } |
        Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
    $crt = if ($redist) { Get-ChildItem (Join-Path $redist.FullName 'arm64') -Directory | Where-Object { $_.Name -like 'Microsoft.VC*.CRT' } | Select-Object -First 1 }
    $omp = if ($redist) { Get-ChildItem (Join-Path $redist.FullName 'arm64') -Directory | Where-Object { $_.Name -like 'Microsoft.VC*.OpenMP' } | Select-Object -First 1 }
    if ($crt -and $omp -and (Test-Path (Join-Path $omp.FullName 'vcomp140.dll'))) {
        Get-ChildItem $crt.FullName -Filter '*.dll' | ForEach-Object { Copy-Item -LiteralPath $_.FullName $outDir -Force }
        Copy-Item -LiteralPath (Join-Path $omp.FullName 'vcomp140.dll') $outDir -Force
        Write-Host "copied the Visual C++ runtime DLLs from $($redist.FullName)\arm64"
    }
    else {
        $msg = "The Visual C++ Arm64 runtime DLLs were not found under $vcDir\Redist\MSVC."
        if ($Portable) { throw "$msg A portable engine must carry them." }
        Write-Host "$msg llama-server will use the installed Visual C++ Redistributable." -ForegroundColor Yellow
    }
}
finally { Pop-Location }

if ($Portable -and (Test-Path (Join-Path $outDir 'llama-server.exe'))) {
    # Start the engine as on a PC with no build tools: only Windows' own folders on PATH, no CUDA_PATH. A DLL that is
    # neither in the engine folder nor part of Windows stops it at load (0xC0000135, or 0xC0000139 for a missing export).
    $psi = New-Object System.Diagnostics.ProcessStartInfo (Join-Path $outDir 'llama-server.exe'), '--version'
    $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $psi.WorkingDirectory = $outDir
    $psi.EnvironmentVariables['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
    foreach ($name in @($psi.EnvironmentVariables.Keys)) { if ($name -like 'CUDA_PATH*') { $psi.EnvironmentVariables.Remove($name) } }
    $proc = [System.Diagnostics.Process]::Start($psi)
    $stdout = $proc.StandardOutput.ReadToEndAsync(); $stderr = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit(120000)) { $proc.Kill(); throw 'llama-server --version did not finish within 2 minutes.' }
    $code = $proc.ExitCode
    if ($code -eq -1073741515 -or $code -eq -1073741511) {
        throw ("llama-server does not start without build tools on PATH (exit 0x{0:X8}): a DLL it needs is not in {1}." -f $code, $outDir)
    }
    $versionLine = (($stdout.Result + "`n" + $stderr.Result) -split "`r?`n") | Where-Object { $_ -match '^version:' } | Select-Object -First 1
    if ($code -ne 0) { Write-Host "llama-server --version exited with $code on a clean PATH." -ForegroundColor Yellow }
    else { Write-Host "Starts on a clean PATH: $versionLine" }
}

if (Test-Path (Join-Path $outDir 'llama-server.exe')) {
    Write-Host "Build ok: $(Join-Path $outDir 'llama-server.exe')" -ForegroundColor Green
}
else {
    Write-Host "Build finished but llama-server.exe was not found in $outDir." -ForegroundColor Red
    exit 1
}

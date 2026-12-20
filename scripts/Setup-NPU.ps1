# Sets up the NPU speech + search services: checks this PC, unpacks the NPU compiler from the TensorRT zip
# you downloaded, fetches cuDLA, creates the Python environment, downloads the model weights and compiles
# the NPU files. Every step skips work that is already done; -WhatIf prints the plan and changes nothing.
# NVIDIA's TensorRT for Windows on Arm64 (which contains the NPU compiler) is licence-gated: download it
# yourself from developer.nvidia.com (step 2 below) - it is never redistributed by this repo.
#   .\scripts\Setup-NPU.ps1 -TensorRtZip C:\Downloads\TensorRT-11.5-Windows-ARM64.zip
#   .\scripts\Setup-NPU.ps1 -TensorRtZip <path> -AllModels   (also Qwen3 embedder + Llama-Nemotron re-ranker)
#   .\scripts\Setup-NPU.ps1 -WhatIf                          (print the plan only)
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$TensorRtZip,
    [switch]$AllModels,
    # Empty = the newest CUDA 13.5.x redistributable release NVIDIA lists (for example 13.5.1). A full x.y.z picks one.
    [string]$CudaVersion = ''
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$root = $settings.RepoRoot
$servicesDir = $settings.ServicesDir
$venvPython = $settings.ServicesPython
$tensorRtDir = $settings.TensorRtDir
$cudlaDll = $settings.CudlaDll
$redistBase = 'https://developer.download.nvidia.com/compute/cuda/redist'

Write-Host "Surface Ultra NPU services - setup"
Write-Host "Services folder : $servicesDir (weights, compiled NPU files and logs live here)"
Write-Host "Services port   : $($settings.ServicesPort)"
Write-Host ""

# --- 1. Checks: Windows on Arm64, the NVIDIA NPU, Python 3.13, uv or venv ---
# -WhatIf still runs these read-only checks. $WhatIfPreference also makes CimCmdlets
# treat Set-Alias as a pretend change, so disk and the probe run with it turned off.
Write-Host "1. Checking this PC ..."
$planOnly = [bool]$WhatIfPreference
$arch = $env:PROCESSOR_ARCHITECTURE
if ($arch -ne 'ARM64') {
    Write-Host "  Windows on Arm64: not detected (PROCESSOR_ARCHITECTURE=$arch). These services target Windows on Arm64." -ForegroundColor Red
    if (-not $planOnly) { exit 1 }
    Write-Host "  -WhatIf: the rest of the plan is printed anyway."
} else {
    Write-Host "  Windows on Arm64: ok"
}
$savedWhatIf = $WhatIfPreference
$WhatIfPreference = $false
try {
    $driveRoot = [IO.Path]::GetPathRoot($servicesDir)
    $drive = Get-PSDrive -Name $driveRoot.Substring(0, 1) -ErrorAction SilentlyContinue
    if ($drive) { Write-Host ("  Free disk on {0} {1:N1} GB (weights plus compiled NPU files need several GB)" -f $driveRoot, ($drive.Free / 1GB)) }
} finally {
    $WhatIfPreference = $savedWhatIf
}

$pythonCmd = $null
$pyLauncher = Get-Command py -ErrorAction SilentlyContinue
if ($pyLauncher) {
    try { & py -3.13 --version > $null 2>&1; if ($LASTEXITCODE -eq 0) { $pythonCmd = 'py -3.13' } } catch {}
}
if (-not $pythonCmd) {
    $py = Get-Command python -ErrorAction SilentlyContinue
    if ($py) {
        try { if ((& python --version 2>&1 | Out-String) -match '3\.13') { $pythonCmd = 'python' } } catch {}
    }
}
if ($pythonCmd) {
    Write-Host "  Python 3.13: ok ($pythonCmd)"
} else {
    Write-Host "  Python 3.13 (Arm64) not found. Install Python 3.13 for Windows on Arm64, then run this again." -ForegroundColor Red
    if (-not $planOnly) { exit 1 }
    Write-Host "  -WhatIf: the rest of the plan is printed anyway."
}
$uv = Get-Command uv -ErrorAction SilentlyContinue
if ($uv) { Write-Host "  Environment tool: uv ($($uv.Source))" }
else { Write-Host "  Environment tool: venv (uv not found; using python -m venv + pip)" }

$probe = Join-Path $root 'npu\cudla_probe.py'
Write-Host "  Probing the NVIDIA NPU (npu\cudla_probe.py) ..."
$savedWhatIf = $WhatIfPreference
$WhatIfPreference = $false
try {
    $probeOut = ''
    $probeCode = 0
    if (-not $pythonCmd) {
        $probeOut = 'Python 3.13 is not available, so the NPU was not probed.'
        $probeCode = 1
    } elseif (-not (Test-Path -LiteralPath $probe)) {
        $probeOut = "Probe script not found: $probe"
        $probeCode = 1
    } elseif ($pythonCmd -eq 'py -3.13') {
        $probeOut = Invoke-Native { & py -3.13 $probe } | Out-String
        $probeCode = $LASTEXITCODE
    } else {
        $probeOut = Invoke-Native { & python $probe } | Out-String
        $probeCode = $LASTEXITCODE
    }
} finally {
    $WhatIfPreference = $savedWhatIf
}
if ($probeCode -eq 0 -and $probeOut -match 'DLA devices:\s*([1-9])') {
    Write-Host "  NVIDIA NPU: ok ($($Matches[0].Trim()))"
} else {
    Write-Host "  NVIDIA NPU: the probe did not report a DLA device. The services can still run on the CPU. Check that the NVIDIA display driver is installed and up to date, then run this again. Probe said:" -ForegroundColor Yellow
    Write-Host ($probeOut -split "`n" | Select-Object -Last 6 | Out-String)
}

# --- 2. TensorRT: the user downloads it from NVIDIA under NVIDIA's licence ---
Write-Host ""
Write-Host "2. NVIDIA TensorRT for Windows on Arm64 (contains the NPU compiler, nvdla_compiler.dll)"
Write-Host "   TensorRT is licence-gated by NVIDIA and is not redistributed here. Download 'TensorRT 11.5 for"
Write-Host "   Windows 11 on Arm64 (CUDA 13.5)' from https://developer.nvidia.com/tensorrt/download - you will"
Write-Host "   sign in with an NVIDIA developer account and accept NVIDIA's licence there. Then re-run:"
Write-Host "     .\scripts\Setup-NPU.ps1 -TensorRtZip <path to the downloaded zip>"
$compilerDll = Join-Path $tensorRtDir 'nvdla_compiler.dll'
# The compiler needs the TensorRT wheel WITH the builder: the full 'tensorrt-<ver>-cp313' wheel (TensorRT Enterprise
# zips) or 'tensorrt_cu13_bindings-...-cp313' (other zips). The dispatch and lean wheels have no builder.
$wantDll = @('nvdla_compiler.dll', 'nvinfer_11.dll', 'nvonnxparser_11.dll', 'nvinfer_plugin_11.dll')
function Select-TensorRtWheel([string[]]$names) {
    $full = @($names | Where-Object { $_ -match '^tensorrt-[0-9][0-9.]*-cp313-none-win_arm64\.whl$' })
    if ($full.Count -gt 0) { return $full[0] }
    $bind = @($names | Where-Object { $_ -match '^tensorrt[_-]cu\d+[_-]bindings-[0-9][0-9.]*-cp313-none-win_arm64\.whl$' })
    if ($bind.Count -gt 0) { return $bind[0] }
    return $null
}
$wheelName = Select-TensorRtWheel @(Get-ChildItem $tensorRtDir -Filter '*.whl' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
$wheel = if ($wheelName) { Get-Item (Join-Path $tensorRtDir $wheelName) } else { $null }
$dllsPresent = @($wantDll | Where-Object { -not (Test-Path (Join-Path $tensorRtDir $_)) }).Count -eq 0
if ($dllsPresent -and $wheel) {
    Write-Host "  Already unpacked in bin\tensorrt\ ($($wheel.Name)); skipping."
} elseif (-not $TensorRtZip) {
    if ($PSCmdlet.ShouldProcess('https://developer.nvidia.com/tensorrt/download', 'open in the browser')) {
        Start-Process 'https://developer.nvidia.com/tensorrt/download'
        Write-Host "  Opened the TensorRT download page. Download the zip, then re-run with -TensorRtZip." -ForegroundColor Yellow
    } else {
        Write-Host "  (would open the TensorRT download page; download the zip, then re-run with -TensorRtZip)"
    }
    exit 0
} elseif (-not (Test-Path $TensorRtZip)) {
    Write-Host "  TensorRT zip not found: $TensorRtZip" -ForegroundColor Red
    exit 1
} else {
    # --- 3. Unpack only what is needed: the compiler DLLs and the matching Python wheel ---
    Write-Host ""
    Write-Host "3. Unpacking the NPU compiler from the TensorRT zip (only the compiler DLLs + Python wheel) ..."
    if ($PSCmdlet.ShouldProcess($TensorRtZip, "unpack compiler + wheel into bin\tensorrt\")) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path $TensorRtZip).Path)
        try {
            $dllEntries = @($zip.Entries | Where-Object { $wantDll -contains $_.Name })
            $pickName = Select-TensorRtWheel @($zip.Entries | ForEach-Object { $_.Name })
            $wheelEntry = if ($pickName) { $zip.Entries | Where-Object { $_.Name -eq $pickName } | Select-Object -First 1 } else { $null }
            $missingDll = @($wantDll | Where-Object { @($dllEntries | ForEach-Object { $_.Name }) -notcontains $_ })
            if ($missingDll.Count -gt 0 -or -not $wheelEntry) {
                Write-Host "  This zip does not look like TensorRT for Windows on Arm64 (CUDA 13.5)." -ForegroundColor Red
                if ($missingDll.Count -gt 0) { Write-Host "  Missing inside: $($missingDll -join ', ')" -ForegroundColor Red }
                if (-not $wheelEntry) { Write-Host "  No TensorRT Python wheel with the builder for Python 3.13 Arm64 (tensorrt-*-cp313-none-win_arm64.whl) inside." -ForegroundColor Red }
                exit 1
            }
            $names = @($dllEntries | ForEach-Object { $_.Name }) + @($wheelEntry.Name)
            foreach ($name in $names) {
                if (-not (Test-ZipEntrySafeName $name)) {
                    Write-Host "  Refusing TensorRT entry '$name'." -ForegroundColor Red
                    exit 1
                }
            }
            if ($wheelEntry.Name -notmatch '\.whl$') {
                Write-Host "  Refusing TensorRT wheel name '$($wheelEntry.Name)'." -ForegroundColor Red
                exit 1
            }
        } finally { $zip.Dispose() }
        # The zip is closed before the second open. Only the file names above are written, under bin\tensorrt\.
        Expand-NamedZipEntries $TensorRtZip $tensorRtDir $names | Out-Null
        $wheel = Get-Item (Join-Path $tensorRtDir $wheelEntry.Name)
        foreach ($name in $names) { Write-Host "  bin\tensorrt\$name" }
    }
}

# --- 4. cuDLA: URL + SHA-256 read from NVIDIA's redist manifest at run time ---
Write-Host ""
Write-Host "4. cuDLA runtime (from NVIDIA's public CUDA redistributables) ..."
if (Test-Path $cudlaDll) {
    Write-Host "  bin\cudla\bin\arm64\cudla.dll already present; skipping."
} elseif ($PSCmdlet.ShouldProcess("cuDLA $(if ($CudaVersion) { $CudaVersion } else { '(newest CUDA 13.5.x release)' })", 'download, SHA-256 check and unpack into bin\cudla\')) {
    if (-not $CudaVersion) {
        # NVIDIA's redist folder lists redistrib_<x.y.z>.json files; take the newest 13.5.x.
        $index = (Invoke-WebRequest "$redistBase/" -UseBasicParsing -TimeoutSec 120).Content
        $releases = @([regex]::Matches($index, 'redistrib_(13\.5\.\d+)\.json') | ForEach-Object { $_.Groups[1].Value } |
            Sort-Object -Unique { [version]$_ })
        if ($releases.Count -eq 0) { Write-Host "  NVIDIA's redist list has no CUDA 13.5.x release. Pass -CudaVersion 13.5.1 (or newer) to pick one." -ForegroundColor Red; exit 1 }
        $CudaVersion = $releases[-1]
        Write-Host "  Newest CUDA 13.5 redistributable release: $CudaVersion"
    }
    if ($CudaVersion -notmatch '^\d+\.\d+\.\d+$') {
        Write-Host "  Refusing CUDA version '$CudaVersion'. Expected a release like 13.5.1 (see $redistBase/)." -ForegroundColor Red
        exit 1
    }
    $manifestUrl = "$redistBase/redistrib_$CudaVersion.json"
    $manifestUri = $null
    if (-not [Uri]::TryCreate($manifestUrl, [UriKind]::Absolute, [ref]$manifestUri) -or $manifestUri.Scheme -ne 'https' -or $manifestUri.IdnHost -ne 'developer.download.nvidia.com') {
        Write-Host "  Refusing the cuDLA manifest URL." -ForegroundColor Red
        exit 1
    }
    Write-Host "  Reading $manifestUrl ..."
    try { $manifest = Invoke-RestMethod $manifestUrl -TimeoutSec 120 }
    catch {
        Write-Host "  NVIDIA has no CUDA redistributable release '$CudaVersion' ($($_.Exception.Message)). The releases are listed at $redistBase/ - pass one like -CudaVersion 13.5.1, or leave -CudaVersion out to take the newest 13.5.x." -ForegroundColor Red
        exit 1
    }
    $entry = $manifest.libcudla.'windows-arm64'
    if (-not $entry) { Write-Host "  libcudla for windows-arm64 not found in NVIDIA's manifest for CUDA $CudaVersion." -ForegroundColor Red; exit 1 }
    $relative = [string]$entry.relative_path
    if ($relative -match '^[\\/]' -or $relative.Contains('..') -or $relative.Contains(':') -or $relative -notmatch '^[A-Za-z0-9][A-Za-z0-9._+/-]*$') {
        Write-Host "  Refusing the cuDLA path from the manifest." -ForegroundColor Red
        exit 1
    }
    if (-not (Test-Sha256String ([string]$entry.sha256))) {
        Write-Host "  The cuDLA manifest has no SHA-256, so nothing was downloaded." -ForegroundColor Red
        exit 1
    }
    $zipUrl = "$redistBase/$relative"
    $zipUri = $null
    if (-not [Uri]::TryCreate($zipUrl, [UriKind]::Absolute, [ref]$zipUri) -or $zipUri.Scheme -ne 'https' -or $zipUri.IdnHost -ne 'developer.download.nvidia.com' -or $zipUri.UserInfo) {
        Write-Host "  Refusing the cuDLA download URL." -ForegroundColor Red
        exit 1
    }
    $nvidiaPolicy = Get-DownloadPolicy 'https://developer.download.nvidia.com'
    $tmpZip = Join-Path $env:TEMP "libcudla-$CudaVersion.zip"
    Write-Host "  Downloading cuDLA (SHA-256 from the manifest) ..."
    $download = Invoke-ResumableDownload $zipUri.AbsoluteUri $tmpZip $nvidiaPolicy 1
    if ($download.ExitCode -ne 0 -or -not (Test-RedirectTarget $download.EffectiveUrl $nvidiaPolicy)) {
        if (Test-Path -LiteralPath $tmpZip) { Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue }
        Write-Host "  The cuDLA download failed or left https://developer.download.nvidia.com. Nothing was unpacked." -ForegroundColor Red
        exit 1
    }
    $got = (Get-FileHash $tmpZip -Algorithm SHA256).Hash.ToLower()
    if ($got -ne ([string]$entry.sha256).ToLower()) {
        Write-Host "  SHA-256 mismatch for cuDLA. Nothing was unpacked; re-run to resume the download." -ForegroundColor Red
        exit 1
    }
    # A fresh, randomly named folder: nothing another process left in %TEMP% can be picked up as cudla.dll.
    $tmpDir = Join-Path $env:TEMP ("libcudla-$CudaVersion-" + [guid]::NewGuid().ToString('N'))
    try {
        New-Item -ItemType Directory -Path $tmpDir -ErrorAction Stop | Out-Null
        Expand-ZipSafe $tmpZip $tmpDir
        $found = @(Get-ChildItem -LiteralPath $tmpDir -Recurse -Filter 'cudla.dll' -File)
        if ($found.Count -ne 1) { Write-Host "  Expected exactly one cudla.dll inside the downloaded archive, found $($found.Count)." -ForegroundColor Red; exit 1 }
        $binDir = Split-Path (Split-Path $found[0].FullName -Parent) -Parent
        $destBin = Join-Path $root 'bin\cudla\bin'
        # Copy the folder's contents: copying the folder itself into an existing bin\cudla\bin nested it as bin\bin.
        New-Item -ItemType Directory -Force $destBin | Out-Null
        Copy-Item -Recurse -Force (Join-Path $binDir '*') $destBin
        Write-Host "  cuDLA unpacked to bin\cudla\ (SHA-256 verified)."
    } finally {
        if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

# --- 5. Python environment + requirements (TensorRT wheel from the zip, not PyPI) ---
Write-Host ""
Write-Host "5. Python environment (services\.venv) and packages ..."
$wheelNow = $wheel
if (-not $wheelNow -and (Test-Path $tensorRtDir)) {
    $wheelNow = Get-ChildItem $tensorRtDir -Filter '*.whl' -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq (Select-TensorRtWheel @($_.Name)) } | Select-Object -First 1
}
# The check imports TensorRT the way the compiler does (npu.dla.tensorrt: DLLs from bin\tensorrt\ for this process
# only, no PATH change) and creates a Builder and an ONNX parser, so a dispatch-only or half-installed wheel fails here.
$trtCheck = "import sys; sys.path.insert(0, sys.argv[1]); from npu.dla import tensorrt; t = tensorrt(); l = t.Logger(t.Logger.WARNING); b = t.Builder(l); n = b.create_network(0); t.OnnxParser(n, l); print('TensorRT', t.__version__, 'builder ok')"
function Test-TensorRtBuilder {
    if (-not (Test-Path $venvPython)) { return $false }
    $env:NPU_TRT_BIN = $tensorRtDir
    $out = Invoke-Native { & $venvPython -c $trtCheck $root } | Out-String
    $script:trtCheckOut = $out.Trim()
    return ($LASTEXITCODE -eq 0)
}
if (Test-TensorRtBuilder) {
    Write-Host "  services\.venv already has TensorRT with the builder ($trtCheckOut); skipping."
} elseif ($PSCmdlet.ShouldProcess('services\.venv', 'create environment and install services\requirements.txt + the TensorRT wheel')) {
    $venvDir = Split-Path $venvPython -Parent | Split-Path -Parent
    if (-not (Test-Path $venvPython)) {
        if ($uv) { & uv venv --python 3.13 $venvDir }
        elseif ($pythonCmd -eq 'py -3.13') { & py -3.13 -m venv $venvDir }
        else { & python -m venv $venvDir }
        if (-not (Test-Path $venvPython)) { Write-Host "  Could not create services\.venv." -ForegroundColor Red; exit 1 }
    }
    $req = Join-Path $root 'services\requirements.txt'
    if (-not $wheelNow) { Write-Host "  No TensorRT wheel with the builder in bin\tensorrt\. Re-run with -TensorRtZip <the TensorRT zip>." -ForegroundColor Red; exit 1 }
    if (-not (Test-ZipEntrySafeName $wheelNow.Name) -or $wheelNow.Name -notmatch '\.whl$') {
        Write-Host "  Refusing to install '$($wheelNow.Name)'. Only the TensorRT wheel name is installed, and it is not run as a program." -ForegroundColor Red
        exit 1
    }
    if ($uv) {
        & uv pip install --python $venvPython -r $req
        if ($LASTEXITCODE -ne 0) { Write-Host "  Installing services\requirements.txt failed (see above)." -ForegroundColor Red; exit 1 }
        & uv pip install --python $venvPython $wheelNow.FullName
    } else {
        & $venvPython -m pip install -r $req
        if ($LASTEXITCODE -ne 0) { Write-Host "  Installing services\requirements.txt failed (see above)." -ForegroundColor Red; exit 1 }
        & $venvPython -m pip install $wheelNow.FullName
    }
    if ($LASTEXITCODE -ne 0) { Write-Host "  Installing $($wheelNow.Name) failed (see above)." -ForegroundColor Red; exit 1 }
    if (-not (Test-TensorRtBuilder)) {
        Write-Host "  TensorRT is installed but its builder does not work, so the NPU files cannot be compiled:" -ForegroundColor Red
        Write-Host $trtCheckOut
        exit 1
    }
    Write-Host "  Installed services\requirements.txt plus $($wheelNow.Name) from bin\tensorrt\ ($trtCheckOut)."
}

# --- 6. Model weights from Hugging Face (resumed by huggingface-hub) ---
Write-Host ""
Write-Host "6. Model weights from Hugging Face (into the services folder; interrupted downloads resume) ..."
Write-Host "   This can take a while. Default set: Granite Speech, Supertonic-3, Nemotron-3-Embed-1B, bge-reranker-v2-m3."
$weightRepos = @(
    @{ Repo = 'ibm-granite/granite-speech-5.0-470m-turboctc'; Slug = 'ibm-granite--granite-speech-5.0-470m-turboctc'; Marker = 'model.safetensors' },
    @{ Repo = 'Supertone/supertonic-3'; Slug = 'Supertone--supertonic-3'; Marker = 'onnx\tts.json' },
    @{ Repo = 'nvidia/Nemotron-3-Embed-1B-BF16'; Slug = 'nvidia--Nemotron-3-Embed-1B-BF16'; Marker = 'model.safetensors' },
    @{ Repo = 'BAAI/bge-reranker-v2-m3'; Slug = 'BAAI--bge-reranker-v2-m3'; Marker = 'model.safetensors' }
)
if ($AllModels) {
    Write-Host "   -AllModels adds: Qwen3-Embedding-0.6B and Llama-Nemotron-Rerank-1B-v2."
    $weightRepos += @(
        @{ Repo = 'Qwen/Qwen3-Embedding-0.6B'; Slug = 'Qwen--Qwen3-Embedding-0.6B'; Marker = 'model.safetensors' },
        @{ Repo = 'nvidia/llama-nemotron-rerank-1b-v2'; Slug = 'nvidia--llama-nemotron-rerank-1b-v2'; Marker = 'model.safetensors' }
    )
}
$weightsDir = Join-Path $servicesDir 'weights'
foreach ($w in $weightRepos) {
    $dest = Join-Path $weightsDir $w.Slug
    if ($w.Repo -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,80}/[A-Za-z0-9][A-Za-z0-9._-]{0,120}$') {
        Write-Host "  Refusing weight repo '$($w.Repo)'." -ForegroundColor Red
        exit 1
    }
    if (Test-Path (Join-Path $dest $w.Marker)) {
        Write-Host "  $($w.Repo): already downloaded; skipping."
        continue
    }
    if ($PSCmdlet.ShouldProcess($w.Repo, "download weights into $dest")) {
        if (-not (Test-Path $venvPython)) { Write-Host "  services\.venv is missing, so weights cannot be downloaded yet (see step 5)." -ForegroundColor Red; exit 1 }
        New-Item -ItemType Directory -Force $dest | Out-Null
        $env:SURFACE_ULTRA_SERVICESDIR = $servicesDir
        $env:HF_ENDPOINT = 'https://huggingface.co'
        & $venvPython -c "from huggingface_hub import snapshot_download; import sys; snapshot_download(sys.argv[1], local_dir=sys.argv[2], endpoint='https://huggingface.co')" $w.Repo $dest
        if (-not $?) { Write-Host "  Download of $($w.Repo) did not finish. Run this command again to resume it." -ForegroundColor Red; exit 1 }
        Write-Host "  $($w.Repo): ok"
    }
}

# --- 7. Compile the NPU files (embeddings + re-ranking; speech compiles on first use) ---
Write-Host ""
Write-Host "7. Compiling the NPU files (npu\build_service_models.py) ..."
Write-Host "   This can take a while (each length bucket is compiled separately). Speech loadables compile on first use."
$buildArgs = @('npu\build_service_models.py') + $(if ($AllModels) { @('--all') } else { @() })
$env:SURFACE_ULTRA_SERVICESDIR = $servicesDir
$env:NPU_TRT_BIN = $tensorRtDir
$env:NPU_CUDLA_BIN = Join-Path $root 'bin\cudla\bin\arm64'
$compiled = $false
if (Test-Path $venvPython) {
    Push-Location $root
    try { Invoke-Native { & $venvPython @buildArgs --check } | Out-Null; $compiled = ($LASTEXITCODE -eq 0) } finally { Pop-Location }
}
if ($compiled) {
    Write-Host "  Every selected model is compiled and listed in cache\services.json; skipping."
} elseif ($PSCmdlet.ShouldProcess('NPU loadables', "compile into $servicesDir\cache")) {
    if (-not (Test-Path $venvPython)) { Write-Host "  services\.venv is missing, so the NPU files cannot be compiled yet (see step 5)." -ForegroundColor Red; exit 1 }
    Push-Location $root
    try {
        & $venvPython @buildArgs
        if ($LASTEXITCODE -ne 0) { Write-Host "  Compiling did not finish. Check the messages above, then run this command again (finished buckets and registered models are kept)." -ForegroundColor Red; exit 1 }
    } finally { Pop-Location }
}

Write-Host ""
Write-Host "Done. The services work without the NPU too (CPU models):" -ForegroundColor Green
Write-Host "  $venvPython services\download_models.py   # CPU INT8 fallbacks (embeddings, re-ranking, Parakeet)"
Write-Host "Start them with .\scripts\Start-AI-Services.ps1, check with .\scripts\Test-AI-Services.ps1, stop with .\scripts\Stop-AI-Services.ps1"


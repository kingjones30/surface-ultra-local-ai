# Security checks for the scripts. No router, no AI services, no model download from the network.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\tests\Test-Security.ps1
$ErrorActionPreference = 'Stop'
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$failures = New-Object System.Collections.Generic.List[string]

function Fail([string]$Name, [string]$Detail) {
    Write-Host "FAIL $Name"
    if ($Detail) { Write-Host $Detail }
    $script:failures.Add("$Name :: $Detail")
}

function Pass([string]$Name) { Write-Host "PASS $Name" }

function New-Work {
    $dir = Join-Path $env:TEMP ("su-sec-" + [guid]::NewGuid().ToString('n'))
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    return $dir
}

function Remove-Work([string]$Dir) {
    if ($Dir -and (Test-Path -LiteralPath $Dir)) {
        Remove-Item -LiteralPath $Dir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Assert-Parse([string]$Path) {
    $tokens = $null
    $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors -and $parseErrors.Count -gt 0) {
        Fail "parse $(Split-Path -Leaf $Path)" (($parseErrors | ForEach-Object { $_.ToString() }) -join "`n")
        return $false
    }
    return $true
}

Write-Host "Parsing scripts"
$parsed = $true
Get-ChildItem -LiteralPath (Join-Path $repo 'scripts') -Recurse -Filter '*.ps1' | ForEach-Object {
    if (-not (Assert-Parse $_.FullName)) { $parsed = $false }
}
if ($parsed) { Pass 'parse every script' }

. (Join-Path $repo 'scripts\common.ps1')

Write-Host "Router and services ownership (stop scripts end only their own process)"
$ownWork = New-Work
try {
    $longDir = Join-Path $ownWork 'long-directory-name-for-short-names'
    New-Item -ItemType Directory -Force -Path (Join-Path $longDir 'config'), (Join-Path $longDir 'services') | Out-Null
    $preset = Join-Path $longDir 'config\local-models.ini'
    $serverPy = Join-Path $longDir 'services\server.py'
    Set-Content -LiteralPath $preset -Value '; test' -Encoding ascii
    Set-Content -LiteralPath $serverPy -Value '# test' -Encoding ascii
    $spacedDir = Join-Path $ownWork 'with space\config'
    New-Item -ItemType Directory -Force -Path $spacedDir | Out-Null
    $spacedPreset = Join-Path $spacedDir 'local-models.ini'
    # The 8.3 spelling of the same folder (C:\Users\RUNNER~1 on GitHub's runners), when the volume keeps short names.
    $shortDir = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($longDir).ShortPath
    $shortPreset = Join-Path $shortDir 'config\local-models.ini'
    $shortServer = Join-Path $shortDir 'services\server.py'
    $presetOk = (Test-CommandOwnsPreset "llama-server.exe --port 9930 --models-preset $preset --models-max 1" $preset) `
        -and (Test-CommandOwnsPreset "llama-server.exe --models-preset $shortPreset" $preset) `
        -and (Test-CommandOwnsPreset "llama-server.exe --models-preset $preset" $shortPreset) `
        -and (Test-CommandOwnsPreset "`"C:\x\llama-server.exe`" --models-preset `"$spacedPreset`" --models-max 1" $spacedPreset)
    $presetBad = (Test-CommandOwnsPreset "llama-server.exe --models-preset D:\other\local-models.ini --log-file $preset" $preset) `
        -or (Test-CommandOwnsPreset "llama-server.exe --models-preset $preset.bak" $preset) `
        -or (Test-CommandOwnsPreset 'llama-server.exe --models-preset config\local-models.ini' $preset) `
        -or (Test-CommandOwnsPreset "llama-server.exe $preset" $preset) `
        -or (Test-CommandOwnsPreset '' $preset)
    $serverOk = (Test-CommandRunsScript "`"$longDir\.venv\Scripts\python.exe`" $serverPy" $serverPy) `
        -and (Test-CommandRunsScript "python.exe $shortServer" $serverPy)
    $serverBad = (Test-CommandRunsScript "python.exe $serverPy.bak" $serverPy) `
        -or (Test-CommandRunsScript $serverPy $serverPy) `
        -or (Test-CommandRunsScript 'python.exe services\server.py' $serverPy)
    $note = if ($shortDir -eq $longDir) { ' (this volume has no 8.3 names, so only long spellings were checked)' } else { '' }
    if ($presetOk -and -not $presetBad -and $serverOk -and -not $serverBad) {
        Pass "router and services ownership$note"
    } else {
        Fail 'router and services ownership' "presetOk=$presetOk presetBad=$presetBad serverOk=$serverOk serverBad=$serverBad"
    }
} catch {
    Fail 'router and services ownership' $_.Exception.Message
} finally {
    Remove-Work $ownWork
}

Write-Host "Recipe ids, file names, and preset values"
try {
    $idOk = (Test-RecipeId 'qwen3.8-27b-fast') -and (Test-RecipeId 'built-in') -and (Test-RecipeId 'mine')
    $idBad = (Test-RecipeId '../evil') -or (Test-RecipeId 'Bad Id') -or (Test-RecipeId 'a;calc') -or (Test-RecipeId '')
    $nameOk = (Test-SaveAsName 'Qwen3.8-27B-Q4_K_M.gguf') -and (Test-SaveAsName 'tiny.bin') -and (Test-SaveAsName 'mtp-gemma-4-26B-A4B-it-Q8_0.gguf')
    $nameBad = (Test-SaveAsName '..\outside.gguf') -or (Test-SaveAsName 'a/b.gguf') -or (Test-SaveAsName 'CON.gguf') -or (Test-SaveAsName 'NUL.txt') -or (Test-SaveAsName 'COM1.gguf')
    $scalarOk = (Test-PresetScalar 'ngram-simple,draft-mtp') -and (Test-PresetScalar 'all') -and (Test-PresetScalar 'on') -and (Test-PresetScalar 4096) -and (Test-PresetScalar 0.6)
    $scalarBad = (Test-PresetScalar "0.6`n--host") -or (Test-PresetScalar '4096 --host 0.0.0.0') -or (Test-PresetScalar 'on;calc')
    $keyBad = (Test-PresetKey 'host') -or (Test-PresetKey 'api-key') -or (Test-PresetKey 'lora')
    $keyOk = (Test-PresetKey 'ctx-size') -and (Test-PresetKey 'spec-type') -and (Test-PresetKey 'temp') -and (Test-PresetKey 'load-mode') -and (Test-PresetKey 'no-host') -and (Test-PresetKey 'reasoning-effort')
    if ($idOk -and -not $idBad -and $nameOk -and -not $nameBad -and $scalarOk -and -not $scalarBad -and $keyOk -and -not $keyBad) {
        Pass 'ids, names, and preset values'
    } else {
        Fail 'ids, names, and preset values' "idOk=$idOk idBad=$idBad nameOk=$nameOk nameBad=$nameBad scalarOk=$scalarOk scalarBad=$scalarBad keyOk=$keyOk keyBad=$keyBad"
    }
} catch {
    Fail 'ids, names, and preset values' $_.Exception.Message
}

Write-Host "Preset file cannot gain router flags"
$iniWork = New-Work
try {
    $models = Join-Path $iniWork 'models'
    $config = Join-Path $iniWork 'config'
    New-Item -ItemType Directory -Force -Path $models, $config | Out-Null
    $modelFile = Join-Path $models 'tiny.bin'
    Set-Content -LiteralPath $modelFile -Value 'x' -Encoding ascii
    @{
        recipes = @(
            @{
                id = 'mine'
                files = @(@{ role = 'model'; saveAs = 'tiny.bin'; absolutePath = $modelFile })
                preset = @{
                    'ctx-size' = 8192
                    host = '0.0.0.0'
                    'api-key' = 'sekret'
                    'spec-type' = 'ngram-simple,draft-mtp'
                    'spec-draft-ngl' = 'all'
                }
            }
            @{
                id = '../evil'
                files = @(@{ role = 'model'; saveAs = 'tiny.bin' })
                preset = @{ host = '0.0.0.0' }
            }
            @{
                id = 'climb'
                files = @(@{ role = 'model'; saveAs = 'tiny.bin'; absolutePath = (Join-Path $models '..\outside.bin') })
                preset = @{ 'ctx-size' = 8192 }
            }
        )
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $config 'custom-recipes.json') -Encoding utf8
    @'
{"defaults-unused": true}
'@ | Set-Content -LiteralPath (Join-Path $iniWork 'recipes.json') -Encoding ascii
    # The catalog file is what Get-RecipeCatalog reads. defaults.host must be dropped.
    @'
{
  "defaults": { "flash-attn": "on", "host": "0.0.0.0", "jinja": true },
  "recipes": []
}
'@ | Set-Content -LiteralPath (Join-Path $iniWork 'catalog.json') -Encoding ascii
    @'
{"mine": {"lora": "evil", "ctx-size": 4096, "temp": "0.6\n--host 0.0.0.0"}}
'@ | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding ascii
    $settings = [pscustomobject]@{
        ConfigDir = $config
        LogDir = (Join-Path $iniWork 'logs')
        PresetPath = (Join-Path $config 'local-models.ini')
        ModelsDir = $models
        CatalogPath = (Join-Path $iniWork 'catalog.json')
        RepoRoot = $iniWork
    }
    $catalog = Get-RecipeCatalog $settings
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $outside = Join-Path $iniWork 'outside.bin'
    $download = Get-RecipeDownloadPath $settings ([pscustomobject]@{ saveAs = '..\outside.gguf'; absolutePath = 'C:\Windows\notepad.exe' })
    $kept = Get-RecipeDownloadPath $settings ([pscustomobject]@{ saveAs = 'tiny.bin'; absolutePath = 'C:\Windows\notepad.exe' })
    $device = Get-RecipeDownloadPath $settings ([pscustomobject]@{ saveAs = 'CON.gguf' })
    $ok = ($ini -match '\[mine\]') -and ($ini -notmatch '(?m)^host ') -and ($ini -notmatch 'api-key') -and ($ini -notmatch 'lora') `
        -and ($ini -notmatch '\[evil\]') -and ($ini -notmatch '\[climb\]') -and ($ini -match 'ctx-size = 4096') `
        -and ($ini -match 'spec-type = ngram-simple,draft-mtp') -and ($ini -match 'flash-attn = on') `
        -and ($ini -notmatch '--host') -and ($null -eq $download) -and ($null -eq $device) `
        -and ($kept -eq [System.IO.Path]::GetFullPath((Join-Path $models 'tiny.bin'))) `
        -and (-not (Test-Path -LiteralPath $outside))
    if ($ok) { Pass 'preset and download paths' } else { Fail 'preset and download paths' $ini }
} catch {
    Fail 'preset and download paths' $_.Exception.Message
} finally {
    Remove-Work $iniWork
}

Write-Host "Command line quoting"
try {
    $arg = 'a & b; c | d `e $f'
    $line = Format-WindowsArg $arg
    if ($line -notmatch '^".*"$') { Fail 'metacharacter quoting' "got $line" }
    else {
        $dir = New-Work
        try {
            $out = Join-Path $dir 'out.txt'
            $script = Join-Path $dir 'show.ps1'
            Set-Content -LiteralPath $script -Value "param([string]`$A)`nSet-Content -LiteralPath '$out' -Value `$A -Encoding utf8" -Encoding utf8
            $cmd = Format-ProcessArgumentList @('-NoProfile', '-File', $script, '-A', $arg)
            $proc = Start-Process -FilePath powershell.exe -ArgumentList $cmd -Wait -PassThru -WindowStyle Hidden
            $text = if (Test-Path -LiteralPath $out) { (Get-Content -LiteralPath $out -Raw).TrimEnd("`r", "`n") } else { '' }
            if ($proc.ExitCode -eq 0 -and $text -eq $arg) { Pass 'metacharacter quoting' } else { Fail 'metacharacter quoting' "exit=$($proc.ExitCode) text=$text line=$cmd" }
        } finally {
            Remove-Work $dir
        }
    }
} catch {
    Fail 'metacharacter quoting' $_.Exception.Message
}

Write-Host "Batch file quoting"
$batchWork = New-Work
try {
    $cudaLine = Format-CmdSet 'CUDA_PATH' 'C:\cuda bin\'
    $pathLine = Format-CmdSet 'DEMO' 'C:\cuda bin\bin;' 'MARKER'
    $ampLine = Format-CmdSet 'INJECT' 'C:\ok & echo PWNED'
    $pctLine = Format-CmdSet 'PCT' 'C:\ok%MARKER%'
    $bangLine = Format-CmdSet 'BANG' 'C:\ok!MARKER!'
    $setRefused = $false
    $exeRefused = $false
    try { Format-CmdSet 'QUOTED' 'C:\ok" & echo PWNED' } catch { $setRefused = $true }
    try { Format-CmdExeArg ('C:\ok" & calc') } catch { $exeRefused = $true }
    $quoteRefused = $setRefused -and $exeRefused
    $cmdPath = Join-Path $batchWork 'run.cmd'
    @(
        '@echo off',
        'setlocal DisableDelayedExpansion',  # as build-run.cmd: ! must stay literal
        'set "MARKER=kept"',
        $cudaLine,
        $pathLine,
        $ampLine,
        $pctLine,
        $bangLine,
        'set CUDA_PATH>cuda.txt',
        'set DEMO>demo.txt',
        'set INJECT>inject.txt',
        'set PCT>pct.txt',
        'set BANG>bang.txt',
        'exit /b 0'
    ) | Set-Content -LiteralPath $cmdPath -Encoding ascii
    $proc = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList (Format-ProcessArgumentList @('/c', $cmdPath)) -Wait -PassThru -WindowStyle Hidden -WorkingDirectory $batchWork
    function Read-Set([string]$Name) {
        $p = Join-Path $batchWork $Name
        if (-not (Test-Path -LiteralPath $p)) { return '' }
        return ((Get-Content -LiteralPath $p -Raw) -replace "`r`n", '' -replace "`n", '')
    }
    $cuda = Read-Set 'cuda.txt'
    $demo = Read-Set 'demo.txt'
    $inject = Read-Set 'inject.txt'
    $pct = Read-Set 'pct.txt'
    $bang = Read-Set 'bang.txt'
    $pwned = Test-Path -LiteralPath (Join-Path $batchWork 'PWNED')
    $exe = Format-CmdExeArg 'C:\cuda bin\'
    $ok = $quoteRefused -and ($exe -eq '"C:\cuda bin"') -and ($proc.ExitCode -eq 0) -and ($cuda -eq 'CUDA_PATH=C:\cuda bin\') `
        -and ($demo -eq 'DEMO=C:\cuda bin\bin;kept') -and ($inject -eq 'INJECT=C:\ok & echo PWNED') `
        -and ($pct -eq 'PCT=C:\ok%MARKER%') -and ($bang -eq 'BANG=C:\ok!MARKER!') -and (-not $pwned)
    if ($ok) { Pass 'batch quoting' }
    else {
        Fail 'batch quoting' "exit=$($proc.ExitCode) quote=$quoteRefused exe=$exe cuda=$cuda demo=$demo inject=$inject pct=$pct bang=$bang"
    }
} catch {
    Fail 'batch quoting' $_.Exception.Message
} finally {
    Remove-Work $batchWork
}

Write-Host "Download URL policy"
$prevLoop = [Environment]::GetEnvironmentVariable('SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD')
try {
    Remove-Item Env:\SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD -ErrorAction SilentlyContinue
    $blocked = @('http://evil.example', 'http://127.0.0.1:9', 'http://huggingface.co', 'https://user:pw@huggingface.co', 'file:///C:/Windows/notepad.exe')
    $blockedOk = $true
    foreach ($b in $blocked) { if (Get-DownloadPolicy $b) { $blockedOk = $false } }
    $hf = Get-DownloadPolicy 'https://huggingface.co'
    $nv = Get-DownloadPolicy 'https://developer.download.nvidia.com'
    $badUrl = Get-ModelFileUrl 'https://evil.example' 'ggml-org/Qwen3.8-27B-GGUF' 'model.gguf'
    $climb = Get-ModelFileUrl 'https://huggingface.co' 'ggml-org/Qwen3.8-27B-GGUF' '../windows/notepad.exe'
    $good = Get-ModelFileUrl 'https://huggingface.co' 'unsloth/gemma-4-26B-A4B-it-GGUF' 'MTP/mtp-gemma-4-26B-A4B-it-Q8_0.gguf'
    $redirBad = Test-RedirectTarget 'https://evil.example/file' $hf
    $redirFile = Test-RedirectTarget 'file:///C:/Windows/notepad.exe' $hf
    $redirCdn = Test-RedirectTarget 'https://cdn-lfs.huggingface.co/repo/file' $hf
    $redirNv = Test-RedirectTarget 'https://developer.download.nvidia.com/compute/cuda/redist/x.zip' $nv
    [Environment]::SetEnvironmentVariable('SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD', '1', 'Process')
    $loop = Get-ModelFileUrl 'http://127.0.0.1:9' 'local/tiny' 'tiny.bin'
    $loopEvil = Get-DownloadPolicy 'http://evil.example'
    $ok = $blockedOk -and $hf -and $nv -and (-not $badUrl) -and (-not $climb) -and $good -and ($good -match '^https://huggingface\.co/') `
        -and (-not $redirBad) -and (-not $redirFile) -and $redirCdn -and $redirNv -and (-not $loopEvil) `
        -and ($loop -eq 'http://127.0.0.1:9/local/tiny/resolve/main/tiny.bin')
    if ($ok) { Pass 'download URL policy' } else { Fail 'download URL policy' "good=$good loop=$loop blockedOk=$blockedOk" }
} catch {
    Fail 'download URL policy' $_.Exception.Message
} finally {
    if ([string]::IsNullOrEmpty($prevLoop)) { Remove-Item Env:\SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable('SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD', $prevLoop, 'Process') }
}

function Start-RawHttp([scriptblock]$Handler) {
    $tcp = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $port = ([Net.IPEndPoint]$tcp.LocalEndpoint).Port
    $state = [hashtable]::Synchronized(@{ Run = $true })
    $ps = [powershell]::Create()
    [void]$ps.AddScript({
        param($Listener, $Flag, $HandlerBody)
        try {
            while ($Flag.Run) {
                if (-not $Listener.Pending()) { Start-Sleep -Milliseconds 30; continue }
                $client = $Listener.AcceptTcpClient()
                try {
                    $stream = $client.GetStream()
                    $buf = New-Object byte[] 4096
                    $read = 0
                    $sw = [Diagnostics.Stopwatch]::StartNew()
                    while ($sw.ElapsedMilliseconds -lt 1000 -and $read -lt 4000) {
                        if ($stream.DataAvailable) {
                            $n = $stream.Read($buf, $read, 4096 - $read)
                            if ($n -le 0) { break }
                            $read += $n
                            $soFar = [Text.Encoding]::ASCII.GetString($buf, 0, $read)
                            if ($soFar.Contains("`r`n`r`n")) { break }
                        } else { Start-Sleep -Milliseconds 10 }
                    }
                    $req = [Text.Encoding]::ASCII.GetString($buf, 0, $read)
                    $response = & ([scriptblock]::Create($HandlerBody)) $req
                    $bytes = [Text.Encoding]::ASCII.GetBytes([string]$response)
                    $stream.Write($bytes, 0, $bytes.Length)
                    $stream.Flush()
                } finally { $client.Close() }
            }
        } finally {
            try { $Listener.Stop() } catch {}
        }
    }).AddArgument($tcp).AddArgument($state).AddArgument($Handler.ToString())
    $handle = $ps.BeginInvoke()
    return @{ Port = $port; PowerShell = $ps; Handle = $handle; Listener = $tcp; State = $state }
}

function Stop-RawHttp($Server) {
    if (-not $Server) { return }
    try { $Server.State.Run = $false } catch {}
    try { $Server.Listener.Stop() } catch {}
    try { $Server.PowerShell.Stop() } catch {}
    try { $Server.PowerShell.Dispose() } catch {}
}

Write-Host "Redirects and hash checks"
$httpWork = New-Work
$http = $null
try {
    $http = Start-RawHttp {
        param($req)
        if ($req -match 'GET /start') {
            return "HTTP/1.1 302 Found`r`nLocation: file:///C:/Windows/notepad.exe`r`nContent-Length: 0`r`nConnection: close`r`n`r`n"
        }
        return "HTTP/1.1 200 OK`r`nContent-Length: 8`r`nConnection: close`r`n`r`nabcdefgh"
    }
    Start-Sleep -Milliseconds 200
    $prev = [Environment]::GetEnvironmentVariable('SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD')
    [Environment]::SetEnvironmentVariable('SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD', '1', 'Process')
    try {
        $policy = Get-DownloadPolicy "http://127.0.0.1:$($http.Port)"
        $dest = Join-Path $httpWork 'redirect.bin'
        $redir = Invoke-ResumableDownload "http://127.0.0.1:$($http.Port)/start" $dest $policy 1
        $redirBad = ($redir.ExitCode -ne 0) -or (-not (Test-RedirectTarget $redir.EffectiveUrl $policy))
        $installed = Join-Path $httpWork 'models\tiny.bin'
        $goodDest = Join-Path $httpWork 'good.bin'
        $good = Invoke-ResumableDownload "http://127.0.0.1:$($http.Port)/ok" $goodDest $policy 1
        $goodBytes = if (Test-Path -LiteralPath $goodDest) { [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($goodDest)) } else { '' }
        $tree = Join-Path $httpWork 'repo'
        foreach ($name in @('scripts', 'config', 'recipes', 'models')) {
            New-Item -ItemType Directory -Force -Path (Join-Path $tree $name) | Out-Null
        }
        Copy-Item (Join-Path $repo 'scripts\common.ps1') (Join-Path $tree 'scripts\common.ps1')
        Copy-Item (Join-Path $repo 'scripts\Get-Model.ps1') (Join-Path $tree 'scripts\Get-Model.ps1')
        @'
{
  "ModelsDir": "models",
  "LlamaServer": "bin\\llama.cpp\\llama-server.exe",
  "RouterPort": 9,
  "ListenAddress": "127.0.0.1",
  "ServicesDir": "services-data",
  "ServicesPort": 9
}
'@ | Set-Content -LiteralPath (Join-Path $tree 'config\settings.example.json') -Encoding ascii
        @'
{
  "recipes": [
    {
      "id": "tiny",
      "title": "tiny",
      "files": [
        {
          "role": "model",
          "repo": "local/tiny",
          "path": "tiny.bin",
          "saveAs": "tiny.bin",
          "size": 8,
          "sha256": "0000000000000000000000000000000000000000000000000000000000000001"
        }
      ]
    }
  ]
}
'@ | Set-Content -LiteralPath (Join-Path $tree 'recipes\catalog.json') -Encoding ascii
        $get = Join-Path $tree 'scripts\Get-Model.ps1'
        $old = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $hashOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $get -Recipe tiny -DownloadBase "http://127.0.0.1:$($http.Port)" -MinBytesPerSec 1 2>&1 | Out-String
        $hashCode = $LASTEXITCODE
        @'
{
  "recipes": [
    {
      "id": "tiny",
      "title": "tiny",
      "files": [
        {
          "role": "model",
          "repo": "local/tiny",
          "path": "tiny.bin",
          "saveAs": "..\\outside.gguf",
          "size": 8,
          "sha256": "9c56cc51b374c3ba189210d5b6d4bf57790d351c96c47c02190ecf1e430635ab"
        }
      ]
    }
  ]
}
'@ | Set-Content -LiteralPath (Join-Path $tree 'recipes\catalog.json') -Encoding ascii
        $saveOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $get -Recipe tiny -DownloadBase "http://127.0.0.1:$($http.Port)" -MinBytesPerSec 1 2>&1 | Out-String
        $saveCode = $LASTEXITCODE
        $ErrorActionPreference = $old
        Remove-Item Env:\SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD -ErrorAction SilentlyContinue
        $baseOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $get -Recipe tiny -DownloadBase 'https://evil.example' -MinBytesPerSec 1 2>&1 | Out-String
        $baseCode = $LASTEXITCODE
        $outside = Join-Path $tree 'outside.gguf'
        $parentOutside = Join-Path $httpWork 'outside.gguf'
        $ok = $redirBad -and ($good.ExitCode -eq 0) -and (Test-RedirectTarget $good.EffectiveUrl $policy) -and ($goodBytes -eq 'abcdefgh') `
            -and ($hashCode -ne 0) -and ($hashOut -match 'SHA-256 mismatch') -and (-not (Test-Path -LiteralPath (Join-Path $tree 'models\tiny.bin'))) `
            -and ($saveCode -ne 0) -and (-not (Test-Path -LiteralPath $outside)) -and (-not (Test-Path -LiteralPath $parentOutside)) `
            -and ($baseCode -ne 0) -and ($baseOut -match 'Refusing download base')
        if ($ok) { Pass 'redirects and hash checks' }
        else { Fail 'redirects and hash checks' "redir=$($redir.ExitCode) $($redir.EffectiveUrl) good=$($good.ExitCode) $($good.EffectiveUrl) bytes=$goodBytes hash=$hashCode $hashOut save=$saveCode $saveOut base=$baseCode $baseOut" }
    } finally {
        if ([string]::IsNullOrEmpty($prev)) { Remove-Item Env:\SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable('SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD', $prev, 'Process') }
    }
} catch {
    Fail 'redirects and hash checks' $_.Exception.Message
} finally {
    Stop-RawHttp $http
    Remove-Work $httpWork
}

Write-Host "Zip entries stay in the destination"
$zipWork = New-Work
try {
    $slip = Join-Path $zipWork 'slip.zip'
    $named = Join-Path $zipWork 'named.zip'
    $py = @"
import sys, zipfile
kind, path = sys.argv[1], sys.argv[2]
z = zipfile.ZipFile(path, 'w')
if kind == 'slip':
    z.writestr('../outside.txt', b'pwned')
    z.writestr('nested/keep.txt', b'ok')
else:
    z.writestr('../nvdla_compiler.dll', b'bad')
    z.writestr('nested/nvdla_compiler.dll', b'good')
    z.writestr('nested/other.txt', b'no')
z.close()
"@
    $py | & python - slip $slip
    if ($LASTEXITCODE -ne 0) { throw 'could not write the slip zip' }
    $py | & python - named $named
    if ($LASTEXITCODE -ne 0) { throw 'could not write the named zip' }
    $dest = Join-Path $zipWork 'inner'
    $threw = $false
    try { Expand-ZipSafe $slip $dest } catch { $threw = $true }
    $escaped = Test-Path -LiteralPath (Join-Path $zipWork 'outside.txt')
    $kept = Test-Path -LiteralPath (Join-Path $dest 'nested\keep.txt')
    $namedDest = Join-Path $zipWork 'named-out'
    $threwNamed = $false
    try { Expand-NamedZipEntries $named $namedDest @('nvdla_compiler.dll') | Out-Null } catch { $threwNamed = $true }
    $badDll = Test-Path -LiteralPath (Join-Path $zipWork 'nvdla_compiler.dll')
    # A zip whose only wanted entry has a safe relative path extracts by file name.
    $clean = Join-Path $zipWork 'clean.zip'
    @'
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1], "w")
z.writestr("nested/nvdla_compiler.dll", b"good")
z.writestr("nested/other.txt", b"no")
z.close()
'@ | & python - $clean
    $cleanDest = Join-Path $zipWork 'clean-out'
    $written = @(Expand-NamedZipEntries $clean $cleanDest @('nvdla_compiler.dll'))
    $dll = Join-Path $cleanDest 'nvdla_compiler.dll'
    $dllText = if (Test-Path -LiteralPath $dll) { [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($dll)) } else { '' }
    $other = Test-Path -LiteralPath (Join-Path $cleanDest 'other.txt')
    $nested = Test-Path -LiteralPath (Join-Path $cleanDest 'nested\nvdla_compiler.dll')
    if ($threw -and -not $escaped -and -not $kept -and $threwNamed -and -not $badDll -and ($dllText -eq 'good') -and -not $other -and -not $nested -and ($written -contains 'nvdla_compiler.dll')) {
        Pass 'zip entries'
    } else {
        Fail 'zip entries' "threw=$threw escaped=$escaped kept=$kept threwNamed=$threwNamed badDll=$badDll dll=$dllText other=$other nested=$nested written=$($written -join ',')"
    }
} catch {
    Fail 'zip entries' $_.Exception.Message
} finally {
    Remove-Work $zipWork
}

function Invoke-Captured([string]$File, [string]$Arguments) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$File`" $Arguments"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $p = [Diagnostics.Process]::Start($psi)
    $stdout = $p.StandardOutput.ReadToEnd()
    $stderr = $p.StandardError.ReadToEnd()
    $p.WaitForExit()
    return @{ Code = $p.ExitCode; Out = ($stdout + $stderr) }
}

Write-Host "Router listen warning"
$listenWork = New-Work
try {
    $scripts = Join-Path $listenWork 'scripts'
    New-Item -ItemType Directory -Force -Path $scripts | Out-Null
    Copy-Item (Join-Path $repo 'scripts\Start-Local-Models.ps1') (Join-Path $scripts 'Start-Local-Models.ps1')
    @'
function Get-SurfaceUltraSettings {
    [pscustomobject]@{
        ListenAddress = '127.0.0.1'
        RouterPort = 9
        LlamaServer = 'missing-llama-server.exe'
        PresetPath = 'missing-preset.ini'
        LogDir = 'logs'
        PidPath = 'router.pid'
    }
}
function Get-RecipeCatalog { [pscustomobject]@{ recipes = @(); defaults = $null } }
function Write-LocalModelsIni { @() }
function Get-ModelModes { @{} }
function Get-ModelsMax { 1 }
function Test-RouterRunning { $true }
function Get-OwnedRouterProcess { $null }
function Get-RouterRestartReason { $null }
function Get-RouterBase { 'http://127.0.0.1:9' }
function Test-AutoModelNeeded { $false }
function Get-OwnedAutoModelProcess { $null }
function Get-ReadyModels { [pscustomobject]@{ Mode = 'one' } }
'@ | Set-Content -LiteralPath (Join-Path $scripts 'common.ps1') -Encoding ascii
    $start = Join-Path $scripts 'Start-Local-Models.ps1'
    $wide = Invoke-Captured $start '-ListenAddress 0.0.0.0'
    $local = Invoke-Captured $start ''
    $src = Get-Content -LiteralPath (Join-Path $repo 'scripts\Start-Local-Models.ps1') -Raw
    $install = Get-Content -LiteralPath (Join-Path $repo 'scripts\Install-Startup.ps1') -Raw
    $cors = (($src -match "--cors-origins', 'localhost'") -or ($src -match '--cors-origins'', ''localhost''')) `
        -and ($src -match "'--no-cors-credentials'") -and ($src -match "'--no-slots'")
    $ok = ($wide.Code -eq 0) -and ($wide.Out -match 'WARNING:') -and ($wide.Out -match '0\.0\.0\.0') -and ($wide.Out -match 'already running') `
        -and ($local.Code -eq 0) -and ($local.Out -notmatch 'WARNING:') -and $cors `
        -and ($install -match 'WARNING: settings ListenAddress') -and ($install -match 'Format-ProcessArgumentList')
    if ($ok) { Pass 'router listen warning' } else { Fail 'router listen warning' "wide=$($wide.Code) $($wide.Out) local=$($local.Code) $($local.Out)" }
} catch {
    Fail 'router listen warning' $_.Exception.Message
} finally {
    Remove-Work $listenWork
}

Write-Host "Busy router is not restarted"
$busyWork = New-Work
try {
    $scripts = Join-Path $busyWork 'scripts'
    New-Item -ItemType Directory -Force -Path $scripts | Out-Null
    Copy-Item (Join-Path $repo 'scripts\Start-Local-Models.ps1') (Join-Path $scripts 'Start-Local-Models.ps1')
    # Stop-Local-Models.ps1 leaves a marker: the old code restarted a router whose reload timed out.
    "Set-Content -LiteralPath (Join-Path `$PSScriptRoot 'stopped.txt') -Value 'stopped'" | Set-Content -LiteralPath (Join-Path $scripts 'Stop-Local-Models.ps1') -Encoding ascii
    @'
function Get-SurfaceUltraSettings {
    [pscustomobject]@{
        ListenAddress = '127.0.0.1'
        RouterPort = 9
        LlamaServer = 'missing-llama-server.exe'
        PresetPath = 'missing-preset.ini'
        LogDir = 'logs'
        PidPath = 'router.pid'
    }
}
function Get-RecipeCatalog { [pscustomobject]@{ recipes = @(); defaults = $null } }
function Write-LocalModelsIni { @('downloaded-model') }
function Get-ModelModes { @{} }
function Get-ModelsMax { 1 }
function Test-RouterRunning { $true }
function Get-OwnedRouterProcess { [pscustomobject]@{ ProcessId = 1; CommandLine = 'llama-server.exe' } }
function Get-RouterRestartReason { $null }
function Get-RouterBase { 'http://127.0.0.1:9' }
function Test-AutoModelNeeded { $false }
function Get-OwnedAutoModelProcess { $null }
function Get-ReadyModels { [pscustomobject]@{ Mode = 'one' } }
'@ | Set-Content -LiteralPath (Join-Path $scripts 'common.ps1') -Encoding ascii
    $busy = Invoke-Captured (Join-Path $scripts 'Start-Local-Models.ps1') ''
    $restarted = Test-Path -LiteralPath (Join-Path $scripts 'stopped.txt')
    if ($busy.Code -eq 0 -and -not $restarted -and $busy.Out -match 'left running') { Pass 'busy router is not restarted' }
    else { Fail 'busy router is not restarted' "code=$($busy.Code) restarted=$restarted $($busy.Out)" }
} catch {
    Fail 'busy router is not restarted' $_.Exception.Message
} finally {
    Remove-Work $busyWork
}

Write-Host "Stop scripts report the truth"
foreach ($case in @(
        @{ Script = 'Stop-Local-Models.ps1'; Exe = 'llama-server.exe' },
        @{ Script = 'Stop-AI-Services.ps1'; Exe = 'python.exe' },
        @{ Script = 'Stop-Auto-Model.ps1'; Exe = 'python.exe' })) {
    $name = "$($case.Script) reports the truth"
    $stopWork = New-Work
    $victim = $null
    try {
        # A real process under the server's name. Windows PowerShell 5.1 still lists a large stopped process for about
        # 0.1 s, with HasExited true; a small stand-in is gone at once, so Get-Process answers that way here (and
        # HasExited false for a server that could not be stopped).
        $scripts = Join-Path $stopWork 'scripts'
        New-Item -ItemType Directory -Force -Path $scripts | Out-Null
        Copy-Item (Join-Path $repo "scripts\$($case.Script)") (Join-Path $scripts $case.Script)
        $fake = Join-Path $stopWork $case.Exe
        Copy-Item (Join-Path $env:SystemRoot 'System32\PING.EXE') $fake
        $pidPath = Join-Path $stopWork 'server.pid'
        $gone = Join-Path $stopWork 'exited.txt'
        $common = Get-Content -LiteralPath (Join-Path $repo 'scripts\common.ps1') -Raw
        $rule = [regex]::Match($common, '(?ms)^function Test-ProcessRunning\b.*?^\}').Value
        # Stop-Local-Models.ps1 asks for a running Auto model too; only Stop-Auto-Model.ps1's own case has one.
        $rule += if ($case.Script -eq 'Stop-Auto-Model.ps1') { "`n" + [regex]::Match($common, '(?ms)^function Get-OwnedAutoModelProcess\b.*?^\}').Value }
                 else { "`nfunction Get-OwnedAutoModelProcess { `$null }" }
        @"
$rule
function Get-SurfaceUltraSettings { [pscustomobject]@{ PidPath = '$pidPath'; ServicesPidPath = '$pidPath'; AutoModelPid = '$pidPath'; PresetPath = 'preset.ini'; RepoRoot = '$stopWork' } }
function Get-RouterBase { 'http://127.0.0.1:9' }
function Test-CommandOwnsPreset { `$true }
function Test-CommandRunsScript { `$true }
function Get-Process { [pscustomobject]@{ HasExited = (Test-Path -LiteralPath '$gone') } }
"@ | Set-Content -LiteralPath (Join-Path $scripts 'common.ps1') -Encoding ascii
        $results = foreach ($exited in $true, $false) {
            if ($exited) { Set-Content -LiteralPath $gone -Value '1' } else { Remove-Item -LiteralPath $gone }
            $victim = Start-Process -FilePath $fake -ArgumentList '-n', '120', '127.0.0.1' -WindowStyle Hidden -PassThru
            Set-Content -LiteralPath $pidPath -Value $victim.Id -Encoding ascii
            Start-Sleep -Milliseconds 300
            if ($victim.HasExited) { throw 'the stand-in server did not stay running' }
            $stop = Invoke-Captured (Join-Path $scripts $case.Script) ''
            "code=$($stop.Code) stopped=$($victim.WaitForExit(5000)) pidfile=$(Test-Path -LiteralPath $pidPath)"
        }
        if (($results -join '; ') -eq 'code=0 stopped=True pidfile=False; code=1 stopped=True pidfile=True') { Pass $name } else { Fail $name ($results -join '; ') }
    } catch {
        Fail $name $_.Exception.Message
    } finally {
        if ($victim -and -not $victim.HasExited) { Stop-Process -Id $victim.Id -Force -ErrorAction SilentlyContinue }
        Remove-Work $stopWork
    }
}

Write-Host "Benchmark and prompt-cache bases"
try {
    $token = 'unit-test-token-not-a-secret'
    $cache = Invoke-Captured (Join-Path $repo 'scripts\Test-Prompt-Cache.ps1') "-Model tiny -Base http://example.com -Key $token"
    $bench = Invoke-Captured (Join-Path $repo 'scripts\Bench-Model.ps1') '-Model tiny -Base http://example.com'
    $cacheOk = ($cache.Code -ne 0) -and ($cache.Out -match 'Refusing base') -and ($cache.Out -notmatch [regex]::Escape($token))
    $benchOk = ($bench.Code -ne 0) -and ($bench.Out -match 'Refusing base')
    if ($cacheOk -and $benchOk) { Pass 'loopback-only checks' } else { Fail 'loopback-only checks' "cache=$($cache.Code) $($cache.Out) bench=$($bench.Code) $($bench.Out)" }
} catch {
    Fail 'loopback-only checks' $_.Exception.Message
}

Write-Host "Hermes publish input"
$hermesWork = New-Work
try {
    # The real recipe-id rule, with no Hermes on PATH: a bad id must stop the script before it looks for Hermes.
    $scripts = Join-Path $hermesWork 'scripts'
    New-Item -ItemType Directory -Force -Path $scripts | Out-Null
    Copy-Item (Join-Path $repo 'scripts\Add-Hermes-Provider.ps1') (Join-Path $scripts 'Add-Hermes-Provider.ps1')
    $common = Get-Content -LiteralPath (Join-Path $repo 'scripts\common.ps1') -Raw
    $rule = [regex]::Match($common, '(?ms)^function Test-RecipeId\b.*?^\}').Value
    if (-not $rule) { throw 'Test-RecipeId not found in common.ps1' }
    Set-Content -LiteralPath (Join-Path $scripts 'common.ps1') -Value $rule -Encoding ascii
    $publish = Join-Path $scripts 'Add-Hermes-Provider.ps1'
    $injected = Invoke-Captured $publish '-Default x;calc'
    $upper = Invoke-Captured $publish '-Default ../models'
    $both = Invoke-Captured $publish '-Default gemma-4-12b-fast -Remove'
    $src = Get-Content -LiteralPath (Join-Path $repo 'scripts\Add-Hermes-Provider.ps1') -Raw
    $ok = ($injected.Code -eq 1) -and ($injected.Out -match 'is not a recipe id') `
        -and ($upper.Code -eq 1) -and ($upper.Out -match 'is not a recipe id') `
        -and ($both.Code -eq 1) -and ($both.Out -match 'cannot be used together') `
        -and ($src -notmatch 'Invoke-Expression|iex\s|api_key|key_env|config\.yaml') `
        -and ($src -match "-CommandType Application")
    if ($ok) { Pass 'hermes publish input' } else { Fail 'hermes publish input' "injected=$($injected.Code) $($injected.Out) upper=$($upper.Code) $($upper.Out) both=$($both.Code) $($both.Out)" }
} catch {
    Fail 'hermes publish input' $_.Exception.Message
} finally {
    Remove-Work $hermesWork
}

if ($failures.Count -gt 0) {
    Write-Host ""
    Write-Host "$($failures.Count) failed"
    $failures | ForEach-Object { Write-Host $_ }
    exit 1
}
Write-Host ""
Write-Host "All security script checks passed"
exit 0

# Lane L script checks. No router, no AI services, no model download, no NPU probe.
# Run from anywhere: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\tests\Test-LaneL.ps1
$ErrorActionPreference = 'Stop'
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$failures = New-Object System.Collections.Generic.List[string]

function Fail([string]$Name, [string]$Detail) {
    Write-Host "FAIL $Name"
    if ($Detail) { Write-Host $Detail }
    $script:failures.Add("$Name :: $Detail")
}

function Pass([string]$Name) {
    Write-Host "PASS $Name"
}

function New-Work {
    $dir = Join-Path $env:TEMP ("su-lane-l-" + [guid]::NewGuid().ToString('n'))
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    return $dir
}

function Remove-Work([string]$Dir) {
    if ($Dir -and (Test-Path -LiteralPath $Dir)) {
        Remove-Item -LiteralPath $Dir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Copy-ScriptTree([string]$Dest) {
    foreach ($name in @('scripts', 'config', 'recipes', 'models', 'npu', 'services', 'logs')) {
        New-Item -ItemType Directory -Force -Path (Join-Path $Dest $name) | Out-Null
    }
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\common.ps1') -Destination (Join-Path $Dest 'scripts\common.ps1')
    @{
        ModelsDir = 'models'
        LlamaServer = 'bin\llama.cpp\llama-server.exe'
        RouterPort = 9
        ListenAddress = '127.0.0.1'
        ServicesDir = 'services-data'
        ServicesPort = 9
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Dest 'config\settings.example.json') -Encoding ascii
}

function Assert-Parse([string]$Path) {
    $tokens = $null
    $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors -and $parseErrors.Count -gt 0) {
        Fail "parse $(Split-Path -Leaf $Path)" (($parseErrors | ForEach-Object { $_.ToString() }) -join "`n")
    }
}

Write-Host "Parsing scripts"
Get-ChildItem -LiteralPath (Join-Path $repo 'scripts') -Recurse -Filter '*.ps1' | ForEach-Object { Assert-Parse $_.FullName }
if ($failures.Count -eq 0) { Pass 'parse every script' }

. (Join-Path $repo 'scripts\common.ps1')

Write-Host "Custom recipes and overrides"
$iniWork = New-Work
try {
    $models = Join-Path $iniWork 'models'
    $config = Join-Path $iniWork 'config'
    New-Item -ItemType Directory -Force -Path $models, $config, (Join-Path $iniWork 'logs') | Out-Null
    $customPath = Join-Path $models 'my models\custom.bin'
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $customPath) | Out-Null
    Set-Content -LiteralPath (Join-Path $models 'built.bin') -Value 'x' -Encoding ascii
    Set-Content -LiteralPath $customPath -Value 'y' -Encoding ascii
    $catalog = [pscustomobject]@{
        defaults = [pscustomobject]@{ 'flash-attn' = 'on' }
        recipes = @(
            [pscustomobject]@{
                id = 'built-in'
                files = @([pscustomobject]@{ role = 'model'; saveAs = 'built.bin' })
                preset = [pscustomobject]@{ 'ctx-size' = 32768 }
            },
            [pscustomobject]@{
                id = 'qwen3.8-27b-fast'
                files = @([pscustomobject]@{ role = 'model'; saveAs = 'custom.bin'; absolutePath = $customPath })
                preset = [pscustomobject]@{ 'ctx-size' = 8192; temp = 1 }
            },
            [pscustomobject]@{
                id = 'mine'
                files = @([pscustomobject]@{ role = 'model'; saveAs = 'built.bin' })
            }
        )
    }
    @{
        'built-in' = @{ 'ctx-size' = 4096 }
        'qwen3.8-27b-fast' = @{ 'ctx-size' = 16384; temp = 0.6; 'flash-attn' = 'off' }
        'mine' = @{ 'ctx-size' = 16384; 'flash-attn' = 'off' }
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding utf8
    $settings = [pscustomobject]@{
        ConfigDir = $config
        LogDir = (Join-Path $iniWork 'logs')
        PresetPath = (Join-Path $config 'local-models.ini')
        ModelsDir = $models
        CatalogPath = (Join-Path $iniWork 'catalog.json')
        RepoRoot = $iniWork
    }
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $ok = $ini -match '\[built-in\]' -and $ini -match '\[qwen3.8-27b-fast\]' -and $ini -match '\[mine\]' `
        -and $ini -match 'ctx-size = 4096' -and $ini -match 'ctx-size = 16384' `
        -and $ini -match 'temp = 0\.6' -and $ini -match 'flash-attn = off' `
        -and $ini -match [regex]::Escape($customPath)
    if ($ok) { Pass 'custom recipes with overrides' } else { Fail 'custom recipes with overrides' $ini }
} catch {
    Fail 'custom recipes with overrides' $_.Exception.Message
} finally {
    Remove-Work $iniWork
}

Write-Host "Model modes: iced out, always counted"
$modeWork = New-Work
try {
    $models = Join-Path $modeWork 'models'
    $config = Join-Path $modeWork 'config'
    New-Item -ItemType Directory -Force -Path $models, $config, (Join-Path $modeWork 'logs') | Out-Null
    Set-Content -LiteralPath (Join-Path $models 'a.bin') -Value 'x' -Encoding ascii
    Set-Content -LiteralPath (Join-Path $models 'b.bin') -Value 'y' -Encoding ascii
    $catalog = [pscustomobject]@{
        defaults = [pscustomobject]@{}
        recipes = @(
            [pscustomobject]@{ id = 'alpha'; files = @([pscustomobject]@{ role = 'model'; saveAs = 'a.bin' }); preset = [pscustomobject]@{ 'ctx-size' = 8192 } },
            [pscustomobject]@{ id = 'beta'; files = @([pscustomobject]@{ role = 'model'; saveAs = 'b.bin' }); preset = [pscustomobject]@{ 'ctx-size' = 8192 } }
        )
    }
    $settings = [pscustomobject]@{
        ConfigDir = $config
        LogDir = (Join-Path $modeWork 'logs')
        PresetPath = (Join-Path $config 'local-models.ini')
        ModelsDir = $models
    }
    @{ alpha = 'iced'; beta = 'always' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'model-modes.json') -Encoding utf8
    $ready = @(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $modes = Get-ModelModes $settings
    $ok = $ini -notmatch '\[alpha\]' -and $ini -match '\[beta\]' -and $ready -notcontains 'alpha' -and $ready -contains 'beta' `
        -and (Get-ModelsMax $modes $ready) -eq 2
    if ($ok) { Pass 'iced model left out, always counted' } else { Fail 'iced model left out, always counted' $ini }
    # The always-on model carries load-on-startup (the engine never unloads it to make room); no other model does.
    $betaBlock = ([regex]::Match($ini, '(?s)\[beta\](.*?)(\r?\n\[|$)')).Groups[1].Value
    if ($betaBlock -match '(?m)^load-on-startup = true\s*$' -and ([regex]::Matches($ini, 'load-on-startup')).Count -eq 1) { Pass 'always-on model pinned with load-on-startup' }
    else { Fail 'always-on model pinned with load-on-startup' $ini }

    # A running router restarts only when its --models-max differs or it lacks --metrics.
    $cmd = '"C:\e\llama-server.exe" --port 9955 --models-preset "C:\r\config\local-models.ini" --models-max 3 --no-slots --metrics'
    $same = Get-RouterRestartReason $cmd 3
    $other = Get-RouterRestartReason $cmd 2
    $noMetrics = Get-RouterRestartReason ($cmd -replace ' --metrics', '') 3
    $noMax = Get-RouterRestartReason '"C:\e\llama-server.exe" --metrics' 1
    if ($null -eq $same -and $other -match 'now need 2' -and $noMetrics -match 'without --metrics' -and $noMax -match 'default number') { Pass 'router restart reason' }
    else { Fail 'router restart reason' "same=[$same] other=[$other] noMetrics=[$noMetrics] noMax=[$noMax]" }

    # Several models ready (config\ready-models.json): one at a time unless the file says otherwise.
    $readyFile = Join-Path $config 'ready-models.json'
    $none = Get-ReadyModels $settings
    Set-Content -LiteralPath $readyFile -Value '{"mode":"everything","most":9}' -Encoding utf8
    $odd = Get-ReadyModels $settings
    Set-Content -LiteralPath $readyFile -Value '{"mode":"auto","most":99,"leaveGB":1}' -Encoding utf8
    $wide = Get-ReadyModels $settings
    Set-Content -LiteralPath $readyFile -Value '{"mode":"auto","most":2}' -Encoding utf8
    $two = Get-ReadyModels $settings
    if ($none.Mode -eq 'one' -and $odd.Mode -eq 'one' -and $wide.Most -eq 8 -and $wide.LeaveGB -eq 4 -and $two.LeaveGB -ge 6 -and $two.LeaveGB -le 12 `
            -and (Get-ModelsMax $modes $ready $none) -eq 2 -and (Get-ModelsMax $modes $ready $wide) -eq 8 -and (Get-ModelsMax $modes $ready $two) -eq 2) { Pass 'ready models settings and limits' }
    else { Fail 'ready models settings and limits' "$none / $odd / $wide / $two" }
    [void]@(Write-LocalModelsIni $settings $catalog)
    $with = Get-Content -LiteralPath $settings.PresetPath -Raw
    Remove-Item -LiteralPath $readyFile
    if ($with -match '(?m)^cache-ram = \d+\s*$' -and $ini -notmatch 'cache-ram') { Pass 'several models share the memory for earlier chats' } else { Fail 'several models share the memory for earlier chats' $with }
    $margin = '"C:\e\llama-server.exe" --models-max 3 --metrics --models-memory-margin 7629'
    if ($null -eq (Get-RouterRestartReason $margin 3 7629) -and (Get-RouterRestartReason $margin 3) -match 'leave free' -and (Get-RouterRestartReason $cmd 3 7629) -match 'leave free') { Pass 'router restarts for another memory limit' }
    else { Fail 'router restarts for another memory limit' $margin }
    $settings | Add-Member -NotePropertyName AutoModelPath -NotePropertyValue (Join-Path $config 'auto-model.json')
    $needed = @((Test-AutoModelNeeded $settings))
    Set-Content -LiteralPath (Join-Path $config 'outside.json') -Value '{"on":true}' -Encoding utf8
    $needed += Test-AutoModelNeeded $settings
    Set-Content -LiteralPath (Join-Path $config 'outside.json') -Value '{broken' -Encoding utf8
    $needed += Test-AutoModelNeeded $settings
    Set-Content -LiteralPath $readyFile -Value '{"mode":"pick"}' -Encoding utf8
    $needed += Test-AutoModelNeeded $settings
    Remove-Item -LiteralPath $readyFile, (Join-Path $config 'outside.json')
    if (($needed -join ',') -eq 'False,True,False,True') { Pass 'the Auto server runs when one of its three jobs is on' } else { Fail 'the Auto server runs when one of its three jobs is on' ($needed -join ',') }

    Set-Content -LiteralPath (Join-Path $config 'model-modes.json') -Value '{broken' -Encoding utf8
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    if ($ini -match '\[alpha\]' -and $ini -match '\[beta\]' -and $ini -notmatch 'load-on-startup') { Pass 'broken modes file means swap for all' } else { Fail 'broken modes file means swap for all' $ini }
} catch {
    Fail 'model modes' $_.Exception.Message
} finally {
    Remove-Work $modeWork
}

Write-Host "User settings keys and bad ports"
$userWork = New-Work
try {
    $models = Join-Path $userWork 'models'
    $config = Join-Path $userWork 'config'
    New-Item -ItemType Directory -Force -Path $models, $config, (Join-Path $userWork 'logs') | Out-Null
    Set-Content -LiteralPath (Join-Path $models 'u.bin') -Value 'x' -Encoding ascii
    $catalog = [pscustomobject]@{
        defaults = [pscustomobject]@{}
        recipes = @(
            [pscustomobject]@{
                id = 'user-tuned'
                files = @([pscustomobject]@{ role = 'model'; saveAs = 'u.bin' })
                preset = [pscustomobject]@{ 'ctx-size' = 32768; temp = 0.7 }
            }
        )
    }
    @{ 'user-tuned' = @{ 'reasoning' = 'on'; 'reasoning-effort' = 'low'; 'reasoning-budget' = 512; 'reasoning-budget-message' = 'Brief wrap-up.'; temp = 1.4 } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding utf8
    $settings = [pscustomobject]@{
        ConfigDir = $config
        LogDir = (Join-Path $userWork 'logs')
        PresetPath = (Join-Path $config 'local-models.ini')
        ModelsDir = $models
        CatalogPath = (Join-Path $userWork 'catalog.json')
        RepoRoot = $userWork
    }
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $ok = $ini -match 'reasoning = on' -and $ini -match 'reasoning-effort = low' -and $ini -match 'reasoning-budget = 512' -and $ini -match 'reasoning-budget-message = Brief wrap-up\.' -and $ini -match 'temp = 1\.4'
    if ($ok) { Pass 'user settings reach the presets file' } else { Fail 'user settings reach the presets file' $ini }
    @{ 'user-tuned' = @{ 'reasoning-budget-message' = "a`nb" } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding utf8
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    if ($ini -notmatch 'reasoning-budget-message') { Pass 'bad limit message is skipped' } else { Fail 'bad limit message is skipped' $ini }
} catch {
    Fail 'user settings keys' $_.Exception.Message
} finally {
    Remove-Work $userWork
}

Write-Host "Thinking off drops the effort"
$thinkWork = New-Work
try {
    $models = Join-Path $thinkWork 'models'
    $config = Join-Path $thinkWork 'config'
    New-Item -ItemType Directory -Force -Path $models, $config, (Join-Path $thinkWork 'logs') | Out-Null
    Set-Content -LiteralPath (Join-Path $models 'qwen4.bin') -Value 'x' -Encoding ascii
    # The real Qwen4 fast preset: thinking on with a low effort.
    $catalog = [pscustomobject]@{
        defaults = [pscustomobject]@{}
        recipes = @(
            [pscustomobject]@{
                id = 'qwen4-35b-a3b-fast'
                files = @([pscustomobject]@{ role = 'model'; saveAs = 'qwen4.bin' })
                preset = [pscustomobject]@{ 'ctx-size' = 262144; 'reasoning' = 'on'; 'reasoning-effort' = 'low'; temp = 1.0 }
            },
            [pscustomobject]@{
                id = 'qwen3.8-27b-fast'
                files = @([pscustomobject]@{ role = 'model'; saveAs = 'qwen4.bin' })
                preset = [pscustomobject]@{ 'ctx-size' = 131072; 'reasoning' = 'off'; temp = 0.7 }
            }
        )
    }
    $settings = [pscustomobject]@{
        ConfigDir = $config
        LogDir = (Join-Path $thinkWork 'logs')
        PresetPath = (Join-Path $config 'local-models.ini')
        ModelsDir = $models
        CatalogPath = (Join-Path $thinkWork 'catalog.json')
        RepoRoot = $thinkWork
    }
    # Overriding reasoning to off leaves the catalog effort out of the presets file.
    @{ 'qwen4-35b-a3b-fast' = @{ 'reasoning' = 'off' } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding utf8
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $fast = ($ini -split '\[qwen4-35b-a3b-fast\]')[1]
    if ($fast -match 'reasoning = off' -and $fast -notmatch 'reasoning-effort') { Pass 'thinking off drops the catalog effort' } else { Fail 'thinking off drops the catalog effort' $fast }
    # An override-only effort next to a catalog off is dropped too.
    @{ 'qwen3.8-27b-fast' = @{ 'reasoning-effort' = 'low' } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding utf8
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $fast38 = ($ini -split '\[qwen3.8-27b-fast\]')[1]
    if ($fast38 -match 'reasoning = off' -and $fast38 -notmatch 'reasoning-effort') { Pass 'thinking off drops the override effort' } else { Fail 'thinking off drops the override effort' $fast38 }
    # Thinking on keeps the effort.
    @{ 'qwen4-35b-a3b-fast' = @{ temp = 0.5 } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding utf8
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $fast = ($ini -split '\[qwen4-35b-a3b-fast\]')[1]
    if ($fast -match 'reasoning-effort = low') { Pass 'thinking on keeps the effort' } else { Fail 'thinking on keeps the effort' $fast }
    # A budget-method recipe keeps reasoning on and ends thinking with a zero limit.
    $catalog.recipes[0] | Add-Member -NotePropertyName thinking -NotePropertyValue ([pscustomobject]@{ toggle = $true; off = 'budget' })
    @{ 'qwen4-35b-a3b-fast' = @{ 'reasoning' = 'off' } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $config 'overrides.json') -Encoding utf8
    [void]@(Write-LocalModelsIni $settings $catalog)
    $ini = Get-Content -LiteralPath $settings.PresetPath -Raw
    $fast = ($ini -split '\[qwen4-35b-a3b-fast\]')[1]
    if ($fast -match 'reasoning = on' -and $fast -match 'reasoning-budget = 0' -and $fast -notmatch 'reasoning-effort') { Pass 'thinking off uses a zero limit for budget recipes' } else { Fail 'thinking off uses a zero limit for budget recipes' $fast }
} catch {
    Fail 'thinking off drops the effort' $_.Exception.Message
} finally {
    Remove-Work $thinkWork
}
try {
    $env:SURFACE_ULTRA_ROUTERPORT = 'abc'
    # Get-SurfaceUltraSettings is a plain function, so -WarningVariable is not honored; read the warning stream instead.
    $out = @(Get-SurfaceUltraSettings 3>&1)
    $warn = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
    $s = $out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] } | Select-Object -First 1
    if ($s.RouterPort -eq 9930 -and (($warn -join "`n") -match "RouterPort 'abc'")) { Pass 'bad router port falls back with a warning' } else { Fail 'bad router port falls back with a warning' "port=$($s.RouterPort) warn=$($warn -join ';')" }
} catch {
    Fail 'bad router port falls back with a warning' $_.Exception.Message
} finally {
    Remove-Item Env:SURFACE_ULTRA_ROUTERPORT -ErrorAction SilentlyContinue
}

Write-Host "Live catalog shape and ready-file sizes"
$shapeWork = New-Work
try {
    Copy-ScriptTree $shapeWork
    $models = Join-Path $shapeWork 'models'
    New-Item -ItemType Directory -Force -Path $models | Out-Null
    [IO.File]::WriteAllBytes((Join-Path $models 'good.bin'), [byte[]](1, 2, 3, 4, 5, 6, 7, 8))
    $settings = [pscustomobject]@{ ModelsDir = $models }
    $recipe = [pscustomobject]@{ id = 'sized'; files = @([pscustomobject]@{ role = 'model'; saveAs = 'good.bin'; size = 8; sha256 = ('a' * 64) }) }
    if (Test-RecipeFilesPresent $settings $recipe) { Pass 'ready file with matching size' } else { Fail 'ready file with matching size' 'matching file reported not ready' }
    $recipe.files[0].size = 9
    if (-not (Test-RecipeFilesPresent $settings $recipe)) { Pass 'replaced file with wrong size is not ready' } else { Fail 'replaced file with wrong size is not ready' 'wrong-size file reported ready' }
    $recipe.files[0].size = $null
    if (Test-RecipeFilesPresent $settings $recipe) { Pass 'file with unknown size stays ready by existence' } else { Fail 'file with unknown size stays ready by existence' 'size-less file reported not ready' }

    $bundled = Join-Path $shapeWork 'recipes\catalog.json'
    $live = Join-Path $shapeWork 'config\live-catalog.json'
    @{ recipes = @(@{ id = 'broken'; title = 'Broken'; files = @() }) } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $live -Encoding utf8
    if ((Get-CatalogPath $shapeWork) -eq $bundled) { Pass 'broken live catalog falls back to bundled' } else { Fail 'broken live catalog falls back to bundled' (Get-CatalogPath $shapeWork) }
    Set-Content -LiteralPath $live -Value 'not json' -Encoding utf8
    if ((Get-CatalogPath $shapeWork) -eq $bundled) { Pass 'unreadable live catalog falls back to bundled' } else { Fail 'unreadable live catalog falls back to bundled' (Get-CatalogPath $shapeWork) }
    @{ recipes = @(@{ id = 'live-ok'; files = @(@{ role = 'model'; repo = 'a/b'; path = 'x.bin'; saveAs = 'x.bin'; size = 1; sha256 = ('c' * 64) }) }) } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $live -Encoding utf8
    if ((Get-CatalogPath $shapeWork) -eq $live) { Pass 'valid live catalog is used' } else { Fail 'valid live catalog is used' (Get-CatalogPath $shapeWork) }
    Remove-Item -LiteralPath $live -Force
    if ((Get-CatalogPath $shapeWork) -eq $bundled) { Pass 'missing live catalog uses bundled' } else { Fail 'missing live catalog uses bundled' (Get-CatalogPath $shapeWork) }

    $oldWow = $env:PROCESSOR_ARCHITEW6432
    try {
        $env:PROCESSOR_ARCHITEW6432 = 'ARM64'
        $sees = Test-WindowsArm64
    } finally {
        if ($null -eq $oldWow) { Remove-Item Env:PROCESSOR_ARCHITEW6432 -ErrorAction SilentlyContinue } else { $env:PROCESSOR_ARCHITEW6432 = $oldWow }
    }
    if ($sees) { Pass '32-bit shell on Arm64 counts as Arm64' } else { Fail '32-bit shell on Arm64 counts as Arm64' "$env:PROCESSOR_ARCHITECTURE/$env:PROCESSOR_ARCHITEW6432" }
} catch {
    Fail 'live catalog shape' $_.Exception.Message
} finally {
    Remove-Work $shapeWork
}

Write-Host "Windows argument quoting"
try {
    $quote = Format-WindowsArg 'say "hi" C:\dir\'
    $expected = '"say \"hi\" C:\dir\\"'
    if ($quote -ne $expected) { Fail 'Format-WindowsArg' "got $quote" }
    else {
        $dir = New-Work
        try {
            $out = Join-Path $dir 'out.txt'
            $script = Join-Path $dir 'dir with spaces\show.ps1'
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $script) | Out-Null
            Set-Content -LiteralPath $script -Value "param([string]`$A)`nSet-Content -LiteralPath '$out' -Value `$A -Encoding utf8" -Encoding utf8
            $arg = 'say "hi" C:\dir with spaces\'
            $line = Format-ProcessArgumentList @('-NoProfile', '-File', $script, '-A', $arg)
            $proc = Start-Process -FilePath powershell.exe -ArgumentList $line -Wait -PassThru -WindowStyle Hidden
            $text = if (Test-Path -LiteralPath $out) { (Get-Content -LiteralPath $out -Raw).Trim() } else { '' }
            if ($proc.ExitCode -eq 0 -and $text -eq $arg) { Pass 'Start-Process quoting' } else { Fail 'Start-Process quoting' "exit=$($proc.ExitCode) text=$text" }
        } finally {
            Remove-Work $dir
        }
    }
} catch {
    Fail 'Start-Process quoting' $_.Exception.Message
}

function Start-Http([scriptblock]$Handler) {
    $tcp = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $port = ([Net.IPEndPoint]$tcp.LocalEndpoint).Port
    $tcp.Stop()
    $prefix = "http://127.0.0.1:$port/"
    $gate = New-Object System.Threading.ManualResetEvent $false
    $ps = [powershell]::Create()
    [void]$ps.AddScript({
        param($Prefix, $Ready, $HandlerBody)
        $listener = New-Object System.Net.HttpListener
        $listener.Prefixes.Add($Prefix)
        $listener.Start()
        $Ready.Set() | Out-Null
        try {
            while ($listener.IsListening) {
                $async = $listener.BeginGetContext($null, $null)
                while (-not $async.AsyncWaitHandle.WaitOne(500)) {
                    if (-not $listener.IsListening) { break }
                }
                if (-not $listener.IsListening) { break }
                $ctx = $null
                try { $ctx = $listener.EndGetContext($async) } catch { break }
                & ([scriptblock]::Create($HandlerBody)) $ctx
            }
        } finally {
            $listener.Close()
        }
    }).AddArgument($prefix).AddArgument($gate).AddArgument($Handler.ToString())
    $handle = $ps.BeginInvoke()
    if (-not $gate.WaitOne(5000)) { throw "HTTP listener did not start on $prefix" }
    return @{ Port = $port; PowerShell = $ps; Handle = $handle; Prefix = $prefix }
}

function Stop-Http($Server) {
    if (-not $Server) { return }
    try { $Server.PowerShell.Stop() } catch {}
    try { $Server.PowerShell.Dispose() } catch {}
}

Write-Host "Get-Model resume, wrong size, and HTTP error"
$downloadWork = New-Work
$http = $null
try {
    Copy-ScriptTree $downloadWork
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\Get-Model.ps1') -Destination (Join-Path $downloadWork 'scripts\Get-Model.ps1')
    $body = [byte[]](0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68)
    $state = [hashtable]::Synchronized(@{ Mode = 'ok'; Body = $body })
    $handler = {
        param($ctx)
        $req = $ctx.Request
        $res = $ctx.Response
        $payload = [byte[]]$state.Body
        try {
            if ($state.Mode -eq '404') {
                $res.StatusCode = 404
                $msg = [Text.Encoding]::ASCII.GetBytes('missing')
                $res.ContentLength64 = $msg.Length
                $res.OutputStream.Write($msg, 0, $msg.Length)
                return
            }
            $start = 0
            $range = $req.Headers['Range']
            if ($range -and $range -match 'bytes=(\d+)-') {
                $start = [int]$Matches[1]
                $res.StatusCode = 206
                $res.Headers['Content-Range'] = "bytes $start-$($payload.Length - 1)/$($payload.Length)"
            } else {
                $res.StatusCode = 200
            }
            $count = $payload.Length - $start
            $res.ContentLength64 = $count
            if ($count -gt 0) { $res.OutputStream.Write($payload, $start, $count) }
        } finally {
            $res.Close()
        }
    }
    # The runspace cannot see $state unless it is passed. Rebuild the handler as text with the state in the runspace.
    $shared = $state
    $http = $null
    $tcp = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $port = ([Net.IPEndPoint]$tcp.LocalEndpoint).Port
    $tcp.Stop()
    $prefix = "http://127.0.0.1:$port/"
    $ready = New-Object System.Threading.ManualResetEvent $false
    $ps = [powershell]::Create()
    [void]$ps.AddScript({
        param($Prefix, $Ready, $State)
        $listener = New-Object System.Net.HttpListener
        $listener.Prefixes.Add($Prefix)
        $listener.Start()
        $Ready.Set() | Out-Null
        try {
            while ($listener.IsListening) {
                $async = $listener.BeginGetContext($null, $null)
                while (-not $async.AsyncWaitHandle.WaitOne(500)) {
                    if (-not $listener.IsListening) { break }
                }
                if (-not $listener.IsListening) { break }
                try { $ctx = $listener.EndGetContext($async) } catch { break }
                $req = $ctx.Request
                $res = $ctx.Response
                $payload = [byte[]]$State.Body
                try {
                    if ($State.Mode -eq '404') {
                        $res.StatusCode = 404
                        $msg = [Text.Encoding]::ASCII.GetBytes('missing')
                        $res.ContentLength64 = $msg.Length
                        $res.OutputStream.Write($msg, 0, $msg.Length)
                    } elseif ($State.Mode -eq '503' -and $State.Left -gt 0) {
                        $State.Left = $State.Left - 1
                        $res.StatusCode = 503
                        $res.ContentLength64 = 0
                    } elseif ($State.Mode -eq 'drop' -and $State.Left -gt 0) {
                        # Promise the rest of the file, send three bytes, then cut the connection.
                        $State.Left = $State.Left - 1
                        $start = 0
                        $range = $req.Headers['Range']
                        if ($range -and $range -match 'bytes=(\d+)-') { $start = [int]$Matches[1]; $res.StatusCode = 206; $res.Headers['Content-Range'] = "bytes $start-$($payload.Length - 1)/$($payload.Length)" } else { $res.StatusCode = 200 }
                        $res.ContentLength64 = $payload.Length - $start
                        $res.OutputStream.Write($payload, $start, [Math]::Min(3, $payload.Length - $start))
                        $res.OutputStream.Flush()
                        $res.Abort()
                    } else {
                        $start = 0
                        $range = $req.Headers['Range']
                        if ($range -and $range -match 'bytes=(\d+)-') {
                            $start = [int]$Matches[1]
                            $res.StatusCode = 206
                            $res.Headers['Content-Range'] = "bytes $start-$($payload.Length - 1)/$($payload.Length)"
                        } else { $res.StatusCode = 200 }
                        $count = $payload.Length - $start
                        $res.ContentLength64 = $count
                        if ($count -gt 0) { $res.OutputStream.Write($payload, $start, $count) }
                    }
                } catch {
                } finally { try { $res.Close() } catch {} }
            }
        } finally { $listener.Close() }
    }).AddArgument($prefix).AddArgument($ready).AddArgument($shared)
    $invoke = $ps.BeginInvoke()
    if (-not $ready.WaitOne(5000)) { throw 'download listener did not start' }
    $http = $ps

    $catalog = @{
        defaults = @{}
        recipes = @(@{
            id = 'tiny'
            title = 'Tiny'
            files = @(@{ role = 'model'; repo = 'local/tiny'; path = 'tiny.bin'; saveAs = 'tiny.bin'; size = $body.Length; sha256 = '9c56cc51b374c3ba189210d5b6d4bf57790d351c96c47c02190ecf1e430635ab' })
        })
    } | ConvertTo-Json -Depth 6
    Set-Content -LiteralPath (Join-Path $downloadWork 'recipes\catalog.json') -Value $catalog -Encoding utf8
    $getModel = Join-Path $downloadWork 'scripts\Get-Model.ps1'
    $dest = Join-Path $downloadWork 'models\tiny.bin'
    $part = "$dest.part"
    $env:SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD = '1'

    Set-Content -LiteralPath $part -Value 'TOO-BIG-PARTIAL-FILE' -Encoding ascii
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $getModel -Recipe tiny -DownloadBase $prefix.TrimEnd('/') -MinBytesPerSec 1
    $code = $LASTEXITCODE
    $got = if (Test-Path -LiteralPath $dest) { [IO.File]::ReadAllBytes($dest) } else { @() }
    if ($code -eq 0 -and $got.Length -eq $body.Length) { Pass 'oversized partial is replaced' } else { Fail 'oversized partial is replaced' "exit=$code bytes=$($got.Length)" }
    Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue

    [IO.File]::WriteAllBytes($part, $body[0..2])
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $getModel -Recipe tiny -DownloadBase $prefix.TrimEnd('/') -MinBytesPerSec 1
    $code = $LASTEXITCODE
    $got = if (Test-Path -LiteralPath $dest) { [IO.File]::ReadAllBytes($dest) } else { @() }
    $same = ($code -eq 0 -and $got.Length -eq $body.Length -and ([Text.Encoding]::ASCII.GetString($got) -eq 'abcdefgh'))
    if ($same) { Pass 'partial resume' } else { Fail 'partial resume' "exit=$code bytes=$($got.Length)" }

    [IO.File]::WriteAllBytes($dest, [byte[]](1, 2, 3))
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $getModel -Recipe tiny -DownloadBase $prefix.TrimEnd('/') -MinBytesPerSec 1
    $code = $LASTEXITCODE
    $got = if (Test-Path -LiteralPath $dest) { [IO.File]::ReadAllBytes($dest) } else { @() }
    if ($code -eq 0 -and $got.Length -eq $body.Length) { Pass 'wrong-size destination is replaced' } else { Fail 'wrong-size destination is replaced' "exit=$code bytes=$($got.Length)" }

    Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
    $shared.Mode = 'drop'; $shared.Left = 2
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $getModel -Recipe tiny -DownloadBase $prefix.TrimEnd('/') -MinBytesPerSec 1
    $code = $LASTEXITCODE
    $got = if (Test-Path -LiteralPath $dest) { [IO.File]::ReadAllBytes($dest) } else { @() }
    $same = ($code -eq 0 -and $got.Length -eq $body.Length -and ([Text.Encoding]::ASCII.GetString($got) -eq 'abcdefgh'))
    if ($same) { Pass 'dropped connection resumes' } else { Fail 'dropped connection resumes' "exit=$code bytes=$($got.Length) left=$($shared.Left)" }

    Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
    $shared.Mode = '503'; $shared.Left = 1
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $getModel -Recipe tiny -DownloadBase $prefix.TrimEnd('/') -MinBytesPerSec 1
    $code = $LASTEXITCODE
    $got = if (Test-Path -LiteralPath $dest) { [IO.File]::ReadAllBytes($dest) } else { @() }
    if ($code -eq 0 -and $got.Length -eq $body.Length) { Pass 'busy server (HTTP 503) is retried' } else { Fail 'busy server (HTTP 503) is retried' "exit=$code bytes=$($got.Length) left=$($shared.Left)" }

    Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
    $shared.Mode = '404'
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $getModel -Recipe tiny -DownloadBase $prefix.TrimEnd('/') -MinBytesPerSec 1
    $code = $LASTEXITCODE
    $sw.Stop()
    if ($code -eq 22 -and $sw.Elapsed.TotalSeconds -lt 20) { Pass 'HTTP error stops' } else { Fail 'HTTP error stops' "exit=$code seconds=$($sw.Elapsed.TotalSeconds)" }
} catch {
    Fail 'Get-Model' $_.Exception.Message
} finally {
    if ($http) { try { $http.Stop() } catch {}; try { $http.Dispose() } catch {} }
    Remove-Item Env:SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD -ErrorAction SilentlyContinue
    Remove-Work $downloadWork
}

Write-Host "Stop when the PID was reused"
$stopWork = New-Work
try {
    Copy-ScriptTree $stopWork
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\Stop-Local-Models.ps1') -Destination (Join-Path $stopWork 'scripts\Stop-Local-Models.ps1')
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\Stop-AI-Services.ps1') -Destination (Join-Path $stopWork 'scripts\Stop-AI-Services.ps1')
    Set-Content -LiteralPath (Join-Path $stopWork 'config\router.pid') -Value $PID -Encoding ascii
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $stopWork 'scripts\Stop-Local-Models.ps1')
    $code = $LASTEXITCODE
    $alive = Get-Process -Id $PID -ErrorAction SilentlyContinue
    $gone = -not (Test-Path -LiteralPath (Join-Path $stopWork 'config\router.pid'))
    if ($code -eq 0 -and $alive -and $gone) { Pass 'router PID reuse' } else { Fail 'router PID reuse' "exit=$code alive=$([bool]$alive) gone=$gone" }

    Set-Content -LiteralPath (Join-Path $stopWork 'config\services.pid') -Value $PID -Encoding ascii
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $stopWork 'scripts\Stop-AI-Services.ps1')
    $code = $LASTEXITCODE
    $alive = Get-Process -Id $PID -ErrorAction SilentlyContinue
    $gone = -not (Test-Path -LiteralPath (Join-Path $stopWork 'config\services.pid'))
    if ($code -eq 0 -and $alive -and $gone) { Pass 'services PID reuse' } else { Fail 'services PID reuse' "exit=$code alive=$([bool]$alive) gone=$gone" }
} catch {
    Fail 'PID reuse' $_.Exception.Message
} finally {
    Remove-Work $stopWork
}

Write-Host "Load waits through unloaded"
$loadWork = New-Work
$loadPs = $null
try {
    Copy-ScriptTree $loadWork
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\Start-Local-Models.ps1') -Destination (Join-Path $loadWork 'scripts\Start-Local-Models.ps1')
    @{
        defaults = @{}
        recipes = @(@{ id = 'tiny'; title = 'Tiny'; files = @(@{ role = 'model'; saveAs = 'missing.bin' }); preset = @{ 'ctx-size' = 8192 } })
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $loadWork 'recipes\catalog.json') -Encoding utf8
    $tcp = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $port = ([Net.IPEndPoint]$tcp.LocalEndpoint).Port
    $tcp.Stop()
    $prefix = "http://127.0.0.1:$port/"
    $ready = New-Object System.Threading.ManualResetEvent $false
    $hits = [hashtable]::Synchronized(@{ Models = 0 })
    $loadPs = [powershell]::Create()
    [void]$loadPs.AddScript({
        param($Prefix, $Ready, $Hits)
        $listener = New-Object System.Net.HttpListener
        $listener.Prefixes.Add($Prefix)
        $listener.Start()
        $Ready.Set() | Out-Null
        try {
            while ($listener.IsListening) {
                $async = $listener.BeginGetContext($null, $null)
                while (-not $async.AsyncWaitHandle.WaitOne(500)) {
                    if (-not $listener.IsListening) { break }
                }
                if (-not $listener.IsListening) { break }
                try { $ctx = $listener.EndGetContext($async) } catch { break }
                $path = $ctx.Request.Url.AbsolutePath
                $json = '{"status":"ok"}'
                if ($path -eq '/models') {
                    $Hits.Models = [int]$Hits.Models + 1
                    $value = if ([int]$Hits.Models -lt 2) { 'unloaded' } else { 'loaded' }
                    $json = "{`"data`":[{`"id`":`"tiny`",`"status`":{`"value`":`"$value`"}}]}"
                }
                $bytes = [Text.Encoding]::UTF8.GetBytes($json)
                $ctx.Response.ContentType = 'application/json'
                $ctx.Response.ContentLength64 = $bytes.Length
                $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
                $ctx.Response.Close()
            }
        } finally { $listener.Close() }
    }).AddArgument($prefix).AddArgument($ready).AddArgument($hits)
    [void]$loadPs.BeginInvoke()
    if (-not $ready.WaitOne(5000)) { throw 'load listener did not start' }
    $env:SURFACE_ULTRA_ROUTERPORT = "$port"
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $loadWork 'scripts\Start-Local-Models.ps1') -Model tiny
    $code = $LASTEXITCODE
    $sw.Stop()
    Remove-Item Env:SURFACE_ULTRA_ROUTERPORT -ErrorAction SilentlyContinue
    if ($code -eq 0 -and [int]$hits.Models -ge 2) { Pass 'load waits through unloaded' } else { Fail 'load waits through unloaded' "exit=$code reads=$($hits.Models) seconds=$($sw.Elapsed.TotalSeconds)" }
} catch {
    Fail 'load waits through unloaded' $_.Exception.Message
} finally {
    Remove-Item Env:SURFACE_ULTRA_ROUTERPORT -ErrorAction SilentlyContinue
    if ($loadPs) { try { $loadPs.Stop() } catch {}; try { $loadPs.Dispose() } catch {} }
    Remove-Work $loadWork
}

Write-Host "Running router reloads the presets"
# A router started before a model was downloaded lists it only after GET /models?reload=1. Start-Local-Models.ps1 must
# ask, and a router these scripts did not start (no saved PID) must never be stopped, only reported.
$reloadWork = New-Work
$reloadPs = $null
try {
    Copy-ScriptTree $reloadWork
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\Start-Local-Models.ps1') -Destination (Join-Path $reloadWork 'scripts\Start-Local-Models.ps1')
    Set-Content -LiteralPath (Join-Path $reloadWork 'models\new.bin') -Value 'x' -Encoding ascii
    @{
        defaults = @{}
        recipes = @(@{ id = 'new-model'; title = 'New'; files = @(@{ role = 'model'; saveAs = 'new.bin' }); preset = @{ 'ctx-size' = 8192 } })
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $reloadWork 'recipes\catalog.json') -Encoding utf8
    $tcp = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $port = ([Net.IPEndPoint]$tcp.LocalEndpoint).Port
    $tcp.Stop()
    $prefix = "http://127.0.0.1:$port/"
    $ready = New-Object System.Threading.ManualResetEvent $false
    $state = [hashtable]::Synchronized(@{ Reloads = 0; Honours = $true })
    $reloadPs = [powershell]::Create()
    [void]$reloadPs.AddScript({
        param($Prefix, $Ready, $State)
        $listener = New-Object System.Net.HttpListener
        $listener.Prefixes.Add($Prefix)
        $listener.Start()
        $Ready.Set() | Out-Null
        try {
            while ($listener.IsListening) {
                $async = $listener.BeginGetContext($null, $null)
                while (-not $async.AsyncWaitHandle.WaitOne(500)) { if (-not $listener.IsListening) { break } }
                if (-not $listener.IsListening) { break }
                try { $ctx = $listener.EndGetContext($async) } catch { break }
                $json = '{"status":"ok"}'
                if ($ctx.Request.Url.AbsolutePath -eq '/models') {
                    $reload = $ctx.Request.QueryString['reload'] -eq '1'
                    if ($reload) { $State.Reloads = [int]$State.Reloads + 1 }
                    # Honours reload only while Honours is set: off, it behaves like an engine without reload support.
                    $json = if ($reload -and $State.Honours) { '{"data":[{"id":"old-model","status":{"value":"loaded"}},{"id":"new-model","status":{"value":"unloaded"}}]}' } else { '{"data":[{"id":"old-model","status":{"value":"loaded"}}]}' }
                }
                $bytes = [Text.Encoding]::UTF8.GetBytes($json)
                $ctx.Response.ContentType = 'application/json'
                $ctx.Response.ContentLength64 = $bytes.Length
                $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
                $ctx.Response.Close()
            }
        } finally { $listener.Close() }
    }).AddArgument($prefix).AddArgument($ready).AddArgument($state)
    [void]$reloadPs.BeginInvoke()
    if (-not $ready.WaitOne(5000)) { throw 'reload listener did not start' }
    $env:SURFACE_ULTRA_ROUTERPORT = "$port"
    $start = Join-Path $reloadWork 'scripts\Start-Local-Models.ps1'
    $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $start *>&1 | Out-String)
    $code = $LASTEXITCODE
    $ini = Get-Content -LiteralPath (Join-Path $reloadWork 'config\local-models.ini') -Raw
    if ($code -eq 0 -and [int]$state.Reloads -eq 1 -and $out -match 'reloaded the presets' -and $ini -match '\[new-model\]') { Pass 'running router reloads the presets' } else { Fail 'running router reloads the presets' "exit=$code reloads=$($state.Reloads) out=$out" }

    # An engine that ignores ?reload=1, and no saved PID: the router is not ours, so it is reported and left running.
    $state.Honours = $false
    $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $start *>&1 | Out-String)
    $code = $LASTEXITCODE
    if ($code -eq 1 -and $out -match 'not started by these scripts' -and $out -match 'new-model' -and $out -notmatch 'Stopped the local model router') { Pass 'router it did not start is left running' } else { Fail 'router it did not start is left running' "exit=$code out=$out" }
} catch {
    Fail 'running router reloads the presets' $_.Exception.Message
} finally {
    Remove-Item Env:SURFACE_ULTRA_ROUTERPORT -ErrorAction SilentlyContinue
    if ($reloadPs) { try { $reloadPs.Stop() } catch {}; try { $reloadPs.Dispose() } catch {} }
    Remove-Work $reloadWork
}

Write-Host "Services port already taken"
$portWork = New-Work
$taken = $null
try {
    Copy-ScriptTree $portWork
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\Start-AI-Services.ps1') -Destination (Join-Path $portWork 'scripts\Start-AI-Services.ps1')
    $tcp = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $port = ([Net.IPEndPoint]$tcp.LocalEndpoint).Port
    $tcp.Stop()
    $prefix = "http://127.0.0.1:$port/"
    $ready = New-Object System.Threading.ManualResetEvent $false
    $taken = [powershell]::Create()
    [void]$taken.AddScript({
        param($Prefix, $Ready)
        $listener = New-Object System.Net.HttpListener
        $listener.Prefixes.Add($Prefix)
        $listener.Start()
        $Ready.Set() | Out-Null
        try {
            while ($listener.IsListening) {
                $async = $listener.BeginGetContext($null, $null)
                while (-not $async.AsyncWaitHandle.WaitOne(500)) {
                    if (-not $listener.IsListening) { break }
                }
                if (-not $listener.IsListening) { break }
                try { $ctx = $listener.EndGetContext($async) } catch { break }
                $bytes = [Text.Encoding]::UTF8.GetBytes('{"status":"ok","npu":{"ready":false}}')
                $ctx.Response.ContentType = 'application/json'
                $ctx.Response.ContentLength64 = $bytes.Length
                $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
                $ctx.Response.Close()
            }
        } finally { $listener.Close() }
    }).AddArgument($prefix).AddArgument($ready)
    [void]$taken.BeginInvoke()
    if (-not $ready.WaitOne(5000)) { throw 'services listener did not start' }
    $env:SURFACE_ULTRA_SERVICESPORT = "$port"
    $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $portWork 'scripts\Start-AI-Services.ps1') 2>&1 | Out-String
    $code = $LASTEXITCODE
    Remove-Item Env:SURFACE_ULTRA_SERVICESPORT -ErrorAction SilentlyContinue
    $pidFile = Test-Path -LiteralPath (Join-Path $portWork 'config\services.pid')
    if ($code -ne 0 -and $output -match 'already in use' -and -not $pidFile) { Pass 'services port taken' } else { Fail 'services port taken' "exit=$code pid=$pidFile $output" }
} catch {
    Fail 'services port taken' $_.Exception.Message
} finally {
    Remove-Item Env:SURFACE_ULTRA_SERVICESPORT -ErrorAction SilentlyContinue
    if ($taken) { try { $taken.Stop() } catch {}; try { $taken.Dispose() } catch {} }
    Remove-Work $portWork
}

Write-Host "Setup-NPU -WhatIf without running the real probe"
$npuWork = New-Work
try {
    Copy-ScriptTree $npuWork
    Copy-Item -LiteralPath (Join-Path $repo 'scripts\Setup-NPU.ps1') -Destination (Join-Path $npuWork 'scripts\Setup-NPU.ps1')
    $marker = Join-Path $npuWork 'probe-ran.txt'
    @"
import pathlib, sys
pathlib.Path(r'$marker').write_text('ran', encoding='utf-8')
print('no DLA device')
sys.exit(1)
"@ | Set-Content -LiteralPath (Join-Path $npuWork 'npu\cudla_probe.py') -Encoding ascii
    $setup = Join-Path $npuWork 'scripts\Setup-NPU.ps1'
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -WhatIf 2>&1 | Out-String
    $code = $LASTEXITCODE
    $ran = Test-Path -LiteralPath $marker
    $plan = ($out -match 'would open the TensorRT download page') -and ($out -notmatch 'Set Alias') -and ($out -match 'did not report a DLA device')
    if ($code -eq 0 -and $ran -and $plan) { Pass 'WhatIf probe is a warning' } else { Fail 'WhatIf probe is a warning' "exit=$code ran=$ran $out" }
    Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue

    $child = @"
`$env:PROCESSOR_ARCHITECTURE = 'AMD64'
`$env:PATH = '$env:SystemRoot\System32'
& '$setup' -WhatIf
exit `$LASTEXITCODE
"@
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -Command $child 2>&1 | Out-String
    $code = $LASTEXITCODE
    $ran = Test-Path -LiteralPath $marker
    if ($code -eq 0 -and -not $ran -and $out -match 'not detected' -and $out -match 'Python 3.13') { Pass 'WhatIf on a PC without the NPU stack' } else { Fail 'WhatIf on a PC without the NPU stack' "exit=$code ran=$ran $out" }

    $childReal = @"
`$env:PROCESSOR_ARCHITECTURE = 'AMD64'
`$env:PATH = '$env:SystemRoot\System32'
& '$setup'
exit `$LASTEXITCODE
"@
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -Command $childReal 2>&1 | Out-String
    $code = $LASTEXITCODE
    if ($code -eq 1 -and $out -match 'not detected') { Pass 'real run still stops on the wrong architecture' } else { Fail 'real run still stops on the wrong architecture' "exit=$code $out" }
} catch {
    Fail 'Setup-NPU -WhatIf' $_.Exception.Message
} finally {
    Remove-Work $npuWork
}

Write-Host "Remove a provider that is not in the database"
$dbWork = New-Work
try {
    $db = Join-Path $dbWork 'data.db'
    $py = Join-Path $repo 'scripts\copilot_provider.py'
    $create = @"
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute('create table model_providers (id text primary key, name text, created_at text, updated_at text, type text, settings_json text, account_id text)')
con.execute('create table provider_models (id text primary key, provider_id text, model_id text, wire_model text, display_name text, max_prompt_tokens integer, max_output_tokens integer, wire_api_override text, created_at text, updated_at text, supported_reasoning_efforts text, supports_vision integer)')
con.commit()
con.close()
"@
    $create | & python - $db
    if ($LASTEXITCODE -ne 0) { throw 'could not create the temp database' }
    # The app-open guard returns before the database. Skip only that guard so a missing provider is checked
    # against this temp file, including while the GitHub Copilot app is open.
    $helper = Join-Path $dbWork 'remove-missing.py'
    @'
import importlib.util
import sys
from pathlib import Path

db = Path(sys.argv[1])
src = Path(sys.argv[2])
spec = importlib.util.spec_from_file_location("copilot_provider", src)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.copilot_running = lambda: False
sys.argv = [str(src), "--remove", "--name", "Missing provider", "--model", "missing-model", "--db", str(db)]
raise SystemExit(mod.main())
'@ | Set-Content -LiteralPath $helper -Encoding ascii
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $output = & python $helper $db $py 2>&1 | Out-String
    $code = $LASTEXITCODE
    $ErrorActionPreference = $old
    $backups = @(Get-ChildItem -LiteralPath $dbWork -Filter 'data.db.backup-*' -ErrorAction SilentlyContinue)
    if ($code -eq 0 -and $backups.Count -eq 0 -and $output -match 'No matching provider to remove') {
        Pass 'remove missing provider'
    } else {
        Fail 'remove missing provider' "exit=$code backups=$($backups.Count) $output"
    }
} catch {
    Fail 'remove missing provider' $_.Exception.Message
} finally {
    Remove-Work $dbWork
}

if ($failures.Count -gt 0) {
    Write-Host ""
    Write-Host "$($failures.Count) failed"
    $failures | ForEach-Object { Write-Host $_ }
    exit 1
}
Write-Host ""
Write-Host "All script checks passed"
exit 0

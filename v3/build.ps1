# Builds Mass Synced Lyrics 3 for Windows, checks it, and keeps it ready to launch at
#   <project>\MassSyncedLyrics3.exe   (a small launcher; the app itself is in <project>\.app3)
# Checks (skipped with -SkipChecks): the engine's tests, the window's tests, the whole app end to end
# (test\e2e.test.js against the built app), and starting MassSyncedLyrics3.exe the way you do.
# The build runs in a local folder (%TEMP%\msl3-build): Electron and PyInstaller are slow and fragile on
# network drives. Usage (PowerShell, from this folder):  .\build.ps1   [-Python py] [-SkipChecks]
param(
    [string]$Python = "py",
    [switch]$SkipChecks
)
$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$work = Join-Path $env:TEMP "msl3-build"
$pyArgs = @()
if ($Python -eq "py") { $pyArgs = @("-3.12") }
function Step($what) { Write-Host ""; Write-Host "== $what" }

robocopy $src $work /MIR /XD node_modules dist __pycache__ .pytest_cache shots /XF MassSyncedLyrics3.exe /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "copying the sources failed" }
Set-Location $work

$version = (& $Python @pyArgs -c "import sys; sys.path.insert(0, 'engine'); import msl; print(msl.__version__)").Trim()
Write-Host "Building Mass Synced Lyrics 3 ($version) in $work"
& $Python @pyArgs -m pip install --quiet -r engine\requirements.txt pyinstaller pytest
if ($LASTEXITCODE) { throw "pip install failed" }

if (-not $SkipChecks) {
    Step "Engine tests"
    & $Python @pyArgs -m pytest -q engine\tests -p no:cacheprovider
    if ($LASTEXITCODE) { throw "engine tests failed" }
}

Step "Engine (PyInstaller)"
# a folder (starts fast), with FFmpeg (PyAV) for DSD and the other formats, and speech recognition
Remove-Item -Recurse -Force dist\msl3-engine -ErrorAction SilentlyContinue
& $Python @pyArgs -m PyInstaller --noconfirm --clean --onedir --console --name msl3-engine --paths (Join-Path $work "engine") `
    --distpath dist --workpath build\pyinstaller --specpath build `
    --icon (Join-Path $work "app\build\icon.ico") --collect-all av --collect-all faster_whisper --collect-all ctranslate2 `
    --collect-all onnxruntime --collect-all tokenizers --collect-submodules send2trash --exclude-module tkinter --exclude-module torch `
    --exclude-module scipy --exclude-module pandas --exclude-module matplotlib (Join-Path $work "engine\launcher.py")
if ($LASTEXITCODE) { throw "PyInstaller failed" }

Push-Location app
try {
    & npm install --include=dev --no-audit --no-fund   # electron and electron-builder are dev dependencies; NODE_ENV=production would drop them
    if ($LASTEXITCODE) { throw "npm install failed" }
    if (-not $SkipChecks) {
        Step "Window tests"
        & npm test
        if ($LASTEXITCODE) { throw "window tests failed" }
    }
    Step "App (electron-builder)"
    Remove-Item -Recurse -Force ..\dist\electron -ErrorAction SilentlyContinue
    & npx electron-builder --win dir --x64 --publish never
    if ($LASTEXITCODE) { throw "electron-builder (folder) failed" }
    if (-not $SkipChecks) {
        Step "End-to-end check of the built app"
        $env:MSL_APP_EXE = Join-Path $work "dist\electron\win-unpacked\MassSyncedLyrics3.exe"
        $env:MSL_SHOTS = Join-Path $work "dist\shots"
        $env:MSL_E2E_HEARD = "1"; $env:MSL_E2E_ONLINE = "1"        # also extract lyrics (tiny model) to check it runs to the end
        & node --test test\e2e.test.js
        $failed = $LASTEXITCODE
        Remove-Item Env:\MSL_APP_EXE, Env:\MSL_SHOTS, Env:\MSL_E2E_HEARD, Env:\MSL_E2E_ONLINE
        if ($failed) { throw "end-to-end check failed (screenshots: dist\shots)" }
    }
} finally { Pop-Location }

Step "Launcher"
# MassSyncedLyrics3.exe starts the app from this computer (Electron can't run from a network drive), setting
# this build up there first, once, from .app3\app.zip beside it.
$pkgVersion = (Get-Content app\package.json -Raw | ConvertFrom-Json).version
$build = "$pkgVersion-" + (Get-Date -Format "yyyyMMdd-HHmmss")
$out = Join-Path $work "dist\launch"
Remove-Item -Recurse -Force $out -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force (Join-Path $out ".app3") | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $work "dist\electron\win-unpacked"), (Join-Path $out ".app3\app.zip"),
    [IO.Compression.CompressionLevel]::Fastest, $false)
Set-Content -Path (Join-Path $out ".app3\build.txt") -Value $build -Encoding ASCII
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /target:winexe /optimize+ "/out:$(Join-Path $out 'MassSyncedLyrics3.exe')" "/win32icon:$(Join-Path $work 'app\build\icon.ico')" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Core.dll `
    (Join-Path $work "launcher\Launcher.cs")
if ($LASTEXITCODE) { throw "compiling the launcher failed" }

if (-not $SkipChecks) {
    Step "Launching MassSyncedLyrics3.exe"
    # the way you start it: this build is set up on this computer, then the window must appear (off screen
    # here) with the engine running. Its own profile and settings, so a copy you have open isn't disturbed.
    $checkHome = Join-Path $env:TEMP "msl3-launch-check"
    Remove-Item -Recurse -Force $checkHome -ErrorAction SilentlyContinue
    $realAppData = $env:APPDATA
    $env:MSL_USER_DATA = Join-Path $checkHome "electron"
    $env:APPDATA = Join-Path $checkHome "roaming"
    $env:MSL_HIDDEN = "1"
    $sw = [Diagnostics.Stopwatch]::StartNew()
    Start-Process (Join-Path $out "MassSyncedLyrics3.exe") | Out-Null
    $installed = Join-Path $env:LOCALAPPDATA "Programs\Mass Synced Lyrics 3\$build"
    $shown = $false
    while ($sw.Elapsed.TotalSeconds -lt 120 -and -not $shown) {
        Start-Sleep -Milliseconds 250
        $win = Get-Process MassSyncedLyrics3 -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$installed*" -and $_.MainWindowTitle -like "Mass Synced Lyrics*" }
        $engine = Get-Process msl3-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$installed*" }
        $shown = [bool]($win -and $engine)
    }
    Remove-Item Env:\MSL_HIDDEN
    $first = [math]::Round($sw.Elapsed.TotalSeconds, 1)
    Get-Process MassSyncedLyrics3, msl3-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$installed*" } | Stop-Process -Force
    if (-not $shown) { throw "MassSyncedLyrics3.exe didn't open its window within 120 s" }
    Start-Sleep 2
    # and again, now that it's set up: this is how long it takes from then on
    $env:MSL_HIDDEN = "1"
    $sw.Restart()
    Start-Process (Join-Path $out "MassSyncedLyrics3.exe") | Out-Null
    $shown = $false
    while ($sw.Elapsed.TotalSeconds -lt 60 -and -not $shown) {
        Start-Sleep -Milliseconds 100
        $shown = [bool](Get-Process MassSyncedLyrics3 -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$installed*" -and $_.MainWindowTitle -like "Mass Synced Lyrics*" })
    }
    Remove-Item Env:\MSL_HIDDEN
    $again = [math]::Round($sw.Elapsed.TotalSeconds, 1)
    Get-Process MassSyncedLyrics3, msl3-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$installed*" } | Stop-Process -Force
    $env:APPDATA = $realAppData
    Remove-Item Env:\MSL_USER_DATA
    if (-not $shown) { throw "MassSyncedLyrics3.exe didn't open its window the second time" }
    Write-Host "MassSyncedLyrics3.exe: window in $first s the first time (setting up), $again s after that"
}

$project = Split-Path $src -Parent
robocopy (Join-Path $out ".app3") (Join-Path $project ".app3") /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "copying the app to the project folder failed" }
Copy-Item (Join-Path $out "MassSyncedLyrics3.exe") (Join-Path $project "MassSyncedLyrics3.exe") -Force
Write-Host "Done: $build -> $(Join-Path $project 'MassSyncedLyrics3.exe') (with .app3\)"

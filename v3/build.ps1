# Builds Mass Synced Lyrics 3 for Windows as one portable .exe, and keeps a copy ready to launch at
#   <project>\MassSyncedLyrics3.exe
# The build runs in a local folder (%TEMP%\msl3-build): Electron and PyInstaller are slow and fragile on
# network drives. Usage (PowerShell, from this folder):  .\build.ps1   [-Python py] [-Tests]
param(
    [string]$Python = "py",
    [switch]$Tests
)
$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$work = Join-Path $env:TEMP "msl3-build"
$pyArgs = @()
if ($Python -eq "py") { $pyArgs = @("-3.12") }

robocopy $src $work /MIR /XD node_modules dist __pycache__ .pytest_cache /XF MassSyncedLyrics3.exe /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "copying the sources failed" }
Set-Location $work

$version = (& $Python @pyArgs -c "import sys; sys.path.insert(0, 'engine'); import msl; print(msl.__version__)").Trim()
Write-Host "Building Mass Synced Lyrics 3 ($version) in $work"
& $Python @pyArgs -m pip install --quiet -r engine\requirements.txt pyinstaller pytest
if ($LASTEXITCODE) { throw "pip install failed" }

if ($Tests) {
    & $Python @pyArgs -m pytest -q engine\tests
    if ($LASTEXITCODE) { throw "engine tests failed" }
}

# the engine: a folder (starts fast), with FFmpeg (PyAV) for DSD and the other formats
Remove-Item -Recurse -Force dist\msl3-engine -ErrorAction SilentlyContinue
& $Python @pyArgs -m PyInstaller --noconfirm --clean --onedir --console --name msl3-engine --paths (Join-Path $work "engine") `
    --distpath dist --workpath build\pyinstaller --specpath build `
    --icon (Join-Path $work "app\build\icon.ico") --collect-all av --collect-all faster_whisper --collect-all ctranslate2 --collect-all onnxruntime `
    --collect-all tokenizers --exclude-module tkinter --exclude-module torch --exclude-module scipy --exclude-module pandas --exclude-module matplotlib (Join-Path $work "engine\launcher.py")
if ($LASTEXITCODE) { throw "PyInstaller failed" }

# the window, with the engine inside it
Push-Location app
try {
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE) { throw "npm install failed" }
    if ($Tests) { & npm test; if ($LASTEXITCODE) { throw "window tests failed" } }
    Remove-Item -Recurse -Force ..\dist\electron -ErrorAction SilentlyContinue
    & npx electron-builder --win portable --x64 --publish never
    if ($LASTEXITCODE) { throw "electron-builder failed" }
} finally { Pop-Location }

$pkgVersion = (Get-Content app\package.json -Raw | ConvertFrom-Json).version
$exe = "dist\electron\MassSyncedLyrics3-$pkgVersion-portable.exe"
$project = Split-Path $src -Parent
Copy-Item $exe (Join-Path $project "MassSyncedLyrics3.exe") -Force
Write-Host "Done: $exe, copied to $(Join-Path $project 'MassSyncedLyrics3.exe')"

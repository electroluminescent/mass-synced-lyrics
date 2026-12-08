@echo off
rem Mass Synced Lyrics 3: starts the built app (..\MassSyncedLyrics3.exe); without it, runs from source.
setlocal
cd /d "%~dp0"
if exist "..\MassSyncedLyrics3.exe" (
  start "" "..\MassSyncedLyrics3.exe"
  exit /b
)
py -3.12 -c "import mutagen, av, numpy" 2>nul || py -3.12 -m pip install --user -r engine\requirements.txt
if not exist app\node_modules\electron (
  pushd app & call npm install --no-audit --no-fund & popd
)
pushd app & call npx electron . & popd

@echo off
rem Mass Synced Lyrics 3 (development): installs what's missing, then starts the app from source.
setlocal
cd /d "%~dp0"
py -3.12 -c "import mutagen, av, numpy" 2>nul || py -3.12 -m pip install --user -r engine\requirements.txt
if not exist app\node_modules\electron (
  pushd app & call npm install --no-audit --no-fund & popd
)
pushd app & call npx electron . & popd

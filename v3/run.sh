#!/bin/sh
# Mass Synced Lyrics 3 (development): installs what's missing, then starts the app from source.
cd "$(dirname "$0")"
python3 -c "import mutagen, av, numpy" 2>/dev/null || python3 -m pip install --user -r engine/requirements.txt
[ -d app/node_modules/electron ] || (cd app && npm install --no-audit --no-fund)
cd app && MSL_PYTHON="${MSL_PYTHON:-python3}" npx electron .

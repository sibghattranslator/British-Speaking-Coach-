@echo off
cd /d "%~dp0"
echo Open http://localhost:8000 in Chrome or Edge. Keep this window open.
start "" http://localhost:8000
python -m http.server 8000

@echo off
cd /d "%~dp0"

where pythonw >nul 2>nul
if %errorlevel%==0 (
    start "" pythonw "server.py"
    exit /b 0
)

where python >nul 2>nul
if %errorlevel%==0 (
    start "" python "server.py"
    exit /b 0
)

where py >nul 2>nul
if %errorlevel%==0 (
    start "" py -3 "server.py"
    exit /b 0
)

echo Python 3 is required to run WavePro Local Engine.
echo Opening Python download page...
start "" "https://www.python.org/downloads/"
pause

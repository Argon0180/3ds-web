@echo off
rem Starts the "play PC games on the same Wi-Fi" server (see docs/lan-play.md).
rem Make a desktop shortcut to this file. Stop with Ctrl+C or by closing the window.
rem First time: "lan-play-server.cmd init-tls" creates the certificates (https, see the docs).
chcp 65001 >nul
set PYTHONUTF8=1
cd /d "%~dp0..\.."
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 azahar-web\scripts\lan-play-server.py %*
) else (
  python azahar-web\scripts\lan-play-server.py %*
)
echo.
pause

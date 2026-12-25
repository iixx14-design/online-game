@echo off
setlocal
cd /d "%~dp0"
title Portal Mobile Play Server

echo.
echo ================================================
echo          PORTAL ONLINE GAME SERVER
echo ================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found.
  echo Install the current Node.js LTS release from https://nodejs.org/
  echo Then close and reopen this window and run this file again.
  echo.
  pause
  exit /b 1
)
node -e "const major=Number(process.versions.node.split('.')[0]); if(major<20){console.error('Portal requires Node.js 20 or newer. Current version: '+process.version);process.exit(1)}"
if errorlevel 1 (
  echo.
  pause
  exit /b 1
)
echo Starting the Portal website and private multiplayer service...
echo If Windows Firewall asks, allow access on Private networks only.
echo Keep this window open while you and your friend play.
echo.
node server/server.js
echo.
echo Portal server stopped.
pause
endlocal

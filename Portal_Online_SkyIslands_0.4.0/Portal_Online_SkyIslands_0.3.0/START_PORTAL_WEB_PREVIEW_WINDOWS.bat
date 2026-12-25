@echo off
setlocal
cd /d "%~dp0portal-web"
echo.
echo ============================================
echo       PORTAL MOBILE WEB PLAYER PREVIEW
echo ============================================
echo.
echo This starts a local website preview on port 8080.
echo On your phone, use your computer's LAN IP and :8080.
echo Windows Firewall may ask to allow local network access.
echo Press Ctrl+C to stop the preview.
echo.
where py >nul 2>nul
if not errorlevel 1 (
  py -3 -m http.server 8080 --bind 0.0.0.0
  goto end
)
where python >nul 2>nul
if not errorlevel 1 (
  python -m http.server 8080 --bind 0.0.0.0
  goto end
)
echo Python 3 was not found. Upload the portal-web folder to your website,
echo or install Python 3 to run the local preview server.
pause
:end
endlocal

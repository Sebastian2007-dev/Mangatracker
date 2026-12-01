@echo off
setlocal EnableExtensions

rem Baut nur das Android-APK und stellt es per WLAN/Hotspot bereit (ohne Kabel).
rem   phone_install.bat            -> bauen + bereitstellen
rem   phone_install.bat --no-build -> vorhandenes installer\app-release.apk bereitstellen

set "ROOT=%~dp0"
pushd "%ROOT%" >nul

if /I "%~1"=="--no-build" goto :serve

if not defined JAVA_HOME for /f "usebackq delims=" %%J in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('JAVA_HOME','Machine')"`) do set "JAVA_HOME=%%J"
if defined JAVA_HOME set "PATH=%JAVA_HOME%\bin;%PATH%"

echo [1/3] Mobile-Web-Build...
call npm run build:mobile
if errorlevel 1 goto :error
call npx cap sync android
if errorlevel 1 goto :error

echo [2/3] Android release APK...
pushd "android" >nul
call "%ROOT%android\gradlew.bat" assembleRelease
if errorlevel 1 (
  popd >nul
  goto :error
)
popd >nul

if not exist "installer" mkdir "installer"
copy /Y "android\app\build\outputs\apk\release\app-release.apk" "installer\app-release.apk" >nul
if errorlevel 1 goto :error

:serve
echo [3/3] Stelle APK bereit...
echo.
echo   Hotspot an: Einstellungen ^> Netzwerk und Internet ^> Mobiler Hotspot
echo   Handy mit dem Hotspot verbinden, dann die Adresse unten im Handy-Browser oeffnen.
echo   Fragt die Windows-Firewall nach Node.js: Zugriff fuer private UND oeffentliche Netze erlauben.
node "%ROOT%scripts\serve-apk.mjs" "installer\app-release.apk" 8080
popd >nul
exit /B 0

:error
echo.
echo Fehlgeschlagen. Siehe Ausgabe oben.
pause
popd >nul
exit /B 1

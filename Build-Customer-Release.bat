@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto :missing_node
where npm >nul 2>nul
if errorlevel 1 goto :missing_npm

for /f "usebackq delims=" %%V in (`node -p "require('./package.json').version" 2^>nul`) do set "VERSION=%%V"
if not defined VERSION (
  echo Could not read the application version from package.json.
  goto :failed
)

echo EaPOS v%VERSION% - Customer Release Build
echo Keep this window open until the build finishes.
echo.

echo [1/2] Installing project dependencies...
call npm ci
if errorlevel 1 goto :failed

echo.
echo [2/2] Building the protected and Authenticode-signed Windows installer...
set "EAPOS_REQUIRE_AUTHENTICODE=1"
call npm run dist:win
set "EAPOS_REQUIRE_AUTHENTICODE="
if errorlevel 1 goto :failed

if not exist "dist\EaPOS_Setup_%VERSION%.exe" goto :missing_output

powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$sig = Get-AuthenticodeSignature -FilePath '%CD%\dist\EaPOS_Setup_%VERSION%.exe'; if ($sig.Status -ne 'Valid' -or -not $sig.SignerCertificate) { Write-Error ('Installer Authenticode signature is not valid: ' + $sig.Status); exit 1 }; Write-Host ('PASS Authenticode: ' + $sig.SignerCertificate.Subject)"
if errorlevel 1 goto :failed

echo.
echo Build completed successfully.
echo Installer: %CD%\dist\EaPOS_Setup_%VERSION%.exe
echo Test the installer on a clean Windows machine before sending it to a customer.
start "" explorer "%CD%\dist"
pause
exit /b 0

:missing_node
echo Node.js is not installed or is not available in PATH. Install Node.js x64, then run this file again.
goto :failed

:missing_npm
echo npm is not available. Reinstall Node.js x64 with npm enabled, then run this file again.
goto :failed

:missing_output
echo The build command finished, but the expected installer was not found in dist.
echo Expected: dist\EaPOS_Setup_%VERSION%.exe
goto :failed

:failed
echo.
echo Build did not complete. Do not send an installer to the customer.
echo Review the error above. Do not share your private signing key.
pause
exit /b 1

@echo off
setlocal EnableExtensions
chcp 65001 >nul

rem Run the license tool from this folder; do not depend on the caller's
rem current directory or change directories into a path that may contain spaces.
set "TOOL=%~dp0license-tool.cjs"

if not exist "%TOOL%" (
  echo [ERROR] لم يتم العثور على ملف أداة التفعيل:
  echo "%TOOL%"
  echo تأكد أن مجلد tools كامل ولم يتم فصل ملف BAT عن ملفات المشروع.
  goto :failed
)

rem Resolve the real Node executable once. This avoids PATH/working-directory
rem surprises when the BAT is launched by double-clicking it.
set "NODE_EXE="
for /f "delims=" %%N in ('where.exe node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"

if not defined NODE_EXE (
  echo [ERROR] Node.js غير مثبت أو غير موجود في PATH.
  echo ثبّت Node.js إصدار x64 ثم افتح نافذة CMD جديدة وأعد المحاولة.
  goto :failed
)

echo.
echo ===== أداة إصدار تراخيص EaPOS =====
echo Node: "%NODE_EXE%"
echo.

"%NODE_EXE%" "%TOOL%" %*
set "RESULT=%ERRORLEVEL%"

if not "%RESULT%"=="0" (
  echo.
  echo [ERROR] فشلت أداة إصدار الترخيص. راجع رسالة الخطأ أعلاه.
  goto :failed
)

echo.
echo [OK] انتهت أداة التفعيل بنجاح.
goto :done

:failed
set "RESULT=1"

:done
echo.
pause
exit /b %RESULT%

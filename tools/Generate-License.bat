@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js غير مثبت على هذا الجهاز. ثبته من nodejs.org ثم أعد التشغيل.
  pause
  exit /b 1
)
node tools\license-tool.cjs %*
if errorlevel 1 echo فشل إنشاء الترخيص. اقرأ الرسالة أعلاه.
echo.
pause

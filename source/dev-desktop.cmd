@echo off
rem Folio desktop dev launcher (CMD / double-click).
rem
rem Equivalent to `npx tauri dev`: Tauri CLI runs beforeDevCommand (npm run dev,
rem starts Vite) and then builds + launches the Rust/Tauri window.
rem Extras:
rem   1. preflight: node_modules, stale single-instance process, port 5173;
rem   2. WebView2 CDP port 9223 by default (set FOLIO_NO_CDP=1 to disable);
rem   3. RUST_BACKTRACE=1 by default.
rem
rem Keep this file ASCII-only: cmd.exe parses batch files in the OEM codepage,
rem so UTF-8 Chinese comments/messages can break parsing under a GBK console.
setlocal
cd /d "%~dp0"

if not exist "node_modules\" (
  echo [dev] node_modules missing. Run "npm install" in this directory first.
  exit /b 1
)

rem Tauri single-instance: an old process swallows the new launch and exits.
rem Use absolute System32 paths: when launched from Git Bash, its PATH may
rem shadow find/netstat with Unix tools of the same name.
for %%P in (folio-app.exe Folio.exe) do (
  "%SystemRoot%\System32\tasklist.exe" /FI "IMAGENAME eq %%P" 2>nul | "%SystemRoot%\System32\findstr.exe" /i /c:"%%P" >nul && (
    echo [dev][warn] %%P is running. Tauri single-instance will forward to it and exit.
    echo [dev][warn] Close the old window first.
  )
)

rem vite.config.ts pins port 5173 with strictPort.
"%SystemRoot%\System32\netstat.exe" -ano | "%SystemRoot%\System32\findstr.exe" /c:":5173" | "%SystemRoot%\System32\findstr.exe" /i /c:"LISTENING" >nul && (
  echo [dev][warn] Port 5173 is already in use; Vite cannot start. Free it first.
)

rem WebView2 CDP: port 9223 by default; FOLIO_CDP_PORT overrides, FOLIO_NO_CDP disables.
rem (goto instead of nested if-blocks so %FOLIO_CDP_PORT% expands correctly.)
if defined FOLIO_NO_CDP goto cdp_ready
if defined WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS goto cdp_ready
if defined FOLIO_CDP_PORT goto cdp_custom
set "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223"
echo [dev] WebView2 CDP port: 9223
goto cdp_ready
:cdp_custom
set "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=%FOLIO_CDP_PORT%"
echo [dev] WebView2 CDP port: %FOLIO_CDP_PORT%
:cdp_ready

if not defined RUST_BACKTRACE set "RUST_BACKTRACE=1"

echo [dev] Starting Vite + Tauri (Rust changes rebuild/restart, frontend uses HMR)...
call npx tauri dev %*
if errorlevel 1 (
  echo.
  echo [dev] Launch failed. See the error output above.
  pause
)
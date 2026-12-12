@echo off
rem Double-click launcher for Windows: runs install.ps1 from the same folder (or, when
rem this file was downloaded alone, the published one) with the execution policy
rem bypassed for this one process, then waits so the window stays open.
rem Arguments go to install.ps1: proxy <url>, read-roots <dir>[,<dir>] | uninstall [purge].
setlocal
set "CE_PS1=%~dp0install.ps1"
if exist "%CE_PS1%" powershell -NoProfile -ExecutionPolicy Bypass -File "%CE_PS1%" %*
if not exist "%CE_PS1%" powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; & ([scriptblock]::Create((Invoke-WebRequest -UseBasicParsing https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1).Content)) %*"
set "CE_CODE=%ERRORLEVEL%"
echo.
pause
exit /b %CE_CODE%

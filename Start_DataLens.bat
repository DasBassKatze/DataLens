@echo off
setlocal EnableExtensions DisableDelayedExpansion
title DataLens - local test

pushd "%~dp0" || goto :bad_directory
if not exist "package-lock.json" goto :bad_project
if not exist "scripts\start-local.mjs" goto :bad_project

where.exe /q node.exe
if errorlevel 1 if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
node.exe -e "if (Number(process.versions.node.split('.')[0]) < 24) process.exit(1)" >nul 2>&1
if errorlevel 1 goto :no_node
where.exe /q npm.cmd
if errorlevel 1 goto :no_node

set "DATALENS_LAUNCH_MODE="
echo.
echo 1. Start DataLens
echo 2. Start DataLens with local Ollama
echo.
choice.exe /C 12 /N /M "Select 1 or 2: "
if errorlevel 255 goto :failed
if not errorlevel 1 goto :done
if errorlevel 2 set "DATALENS_LAUNCH_MODE=--ai"

if not exist "node_modules\esbuild\package.json" goto :install
if not exist "node_modules\zod\package.json" goto :install
if not exist "node_modules\.datalens-package-lock.json" goto :install
fc.exe /b "package-lock.json" "node_modules\.datalens-package-lock.json" >nul 2>&1
if not errorlevel 1 goto :build

:install
echo.
echo Installing project dependencies. The first run needs internet access.
call npm.cmd ci --ignore-scripts --no-audit --no-fund --include=dev --include=optional
if errorlevel 1 goto :failed
copy /y "package-lock.json" "node_modules\.datalens-package-lock.json" >nul

:build
echo.
call npm.cmd run build:docker
if errorlevel 1 goto :failed
node.exe "scripts\start-local.mjs" %DATALENS_LAUNCH_MODE%
if errorlevel 1 goto :failed

:done
popd
exit /b 0

:no_node
echo.
echo Install Node.js 24 LTS with npm from https://nodejs.org/en/download
echo Then close this window and run Start_DataLens.bat again.
goto :failed

:bad_project
echo.
echo Extract the whole DataLens archive and run this file beside package.json.
goto :failed

:bad_directory
echo.
echo Cannot open the DataLens folder. Extract the archive to a writable folder.
pause
exit /b 1

:failed
echo.
echo DataLens stopped with an error. See the message above.
pause
popd
exit /b 1

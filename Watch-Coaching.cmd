@echo off
setlocal
set "electron=%~dp0..\SaltshakerClient\node_modules\electron\dist\electron.exe"
if not exist "%electron%" (
  echo Install the sibling SaltshakerClient development dependencies first.
  pause
  exit /b 1
)
if "%~1"=="" (
  "%electron%" "%~dp0scripts\watch-coaching.cjs"
) else (
  "%electron%" "%~dp0scripts\watch-coaching.cjs" auto %*
)

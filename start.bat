@echo off
cd /d "%~dp0"

if not exist "server\node_modules" (
  echo Installing server packages...
  call npm --prefix server install
)
if not exist "client\node_modules" (
  echo Installing client packages...
  call npm --prefix client install
)
if not exist "client\public\fonts\helvetiker_bold.typeface.json" (
  if not exist "client\public\fonts" mkdir "client\public\fonts"
  copy /Y "server\node_modules\three\examples\fonts\helvetiker_bold.typeface.json" "client\public\fonts\" >nul
  copy /Y "server\node_modules\three\examples\fonts\gentilis_bold.typeface.json" "client\public\fonts\" >nul
  copy /Y "server\node_modules\three\examples\fonts\optimer_bold.typeface.json" "client\public\fonts\" >nul
)
if not exist "client\dist" call npm run build
if not exist "server\dist" call npm run build

echo Starting Alana's 3D Studio...
call npm start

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
set "NEEDS_BUILD=0"
if /I "%~1"=="--rebuild" set "NEEDS_BUILD=1"
if "%NEEDS_BUILD%"=="0" (
  node -e "const fs=require('fs'),p=require('path');const newest=d=>{let m=0;for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())m=Math.max(m,newest(f));else m=Math.max(m,fs.statSync(f).mtimeMs);}return m;};const stale=(o,ds)=>!fs.existsSync(o)||ds.some(d=>newest(d)>fs.statSync(o).mtimeMs);process.exit(stale('client/dist/index.html',['client/src','shared'])||stale('server/dist/server/src/index.js',['server/src','shared'])?0:1);" && set "NEEDS_BUILD=1"
)
if "%NEEDS_BUILD%"=="1" (
  echo Building Alana's 3D Studio...
  call npm run build
  if errorlevel 1 exit /b 1
)

echo Starting Alana's 3D Studio...
call npm start

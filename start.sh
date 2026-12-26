#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"

if [ ! -d "server/node_modules" ] || [ ! -d "client/node_modules" ]; then
  echo "Installing packages for Alana's 3D Studio..."
  npm --prefix server install
  npm --prefix client install
fi

if [ ! -d "client/public/fonts" ] || [ -z "$(ls -A client/public/fonts 2>/dev/null)" ]; then
  mkdir -p client/public/fonts
  cp server/node_modules/three/examples/fonts/helvetiker_bold.typeface.json \
     server/node_modules/three/examples/fonts/gentilis_bold.typeface.json \
     server/node_modules/three/examples/fonts/optimer_bold.typeface.json \
     client/public/fonts/
fi

NEEDS_BUILD=0
if [ "${1:-}" = "--rebuild" ]; then
  NEEDS_BUILD=1
elif [ ! -f "client/dist/index.html" ] || [ ! -f "server/dist/server/src/index.js" ]; then
  NEEDS_BUILD=1
elif [ -n "$(find client/src shared -type f -newer client/dist/index.html -print -quit 2>/dev/null)" ]; then
  NEEDS_BUILD=1
elif [ -n "$(find server/src shared -type f -newer server/dist/server/src/index.js -print -quit 2>/dev/null)" ]; then
  NEEDS_BUILD=1
fi

if [ "$NEEDS_BUILD" -eq 1 ]; then
  echo "Building Alana's 3D Studio..."
  npm run build
fi

echo "Starting Alana's 3D Studio..."
npm start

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

if [ ! -d "client/dist" ] || [ ! -d "server/dist" ]; then
  echo "Building Alana's 3D Studio..."
  npm run build
fi

echo "Starting Alana's 3D Studio..."
npm start

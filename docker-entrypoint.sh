#!/usr/bin/env bash
# Boots Imaginator inside the container.
#   - installs deps into the node_modules volumes (quick when nothing changed)
#   - builds the web bundle when missing
#   - runs the server under tsx watch, so edits to packages/*/src reload instantly
set -euo pipefail
cd /app

echo "▸ installing dependencies"
pnpm install

if [ ! -f packages/web/dist/index.html ]; then
  echo "▸ building web bundle (first run)"
  pnpm --filter @imaginator/web build
fi

echo "▸ starting server (watch mode) on :${IMAGINATOR_PORT:-8080}"
exec pnpm --filter @imaginator/server exec tsx watch src/main.ts

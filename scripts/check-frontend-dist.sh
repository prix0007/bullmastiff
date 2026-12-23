#!/bin/sh
# The v2 HUD (frontend/) check: typecheck, unit tests + token lint (Vitest), build, and a
# freshness check that the committed frontend/dist matches the sources. cargo build embeds
# frontend/dist, so a stale dist would ship old UI code.
#   scripts/check-frontend-dist.sh          full check (installs with npm ci when node_modules is missing)
#   scripts/check-frontend-dist.sh --fresh  only rebuild and compare dist (no tests)
set -e
cd "$(dirname "$0")/../frontend"

[ -d node_modules ] || npm ci --no-fund --no-audit

if [ "$1" != "--fresh" ]; then
  npx tsc --noEmit
  npx vitest run
fi

npm run --silent build >/dev/null

# Committed dist must equal the fresh build: no modified, deleted or new files.
if ! git diff --quiet -- dist || [ -n "$(git ls-files --others --exclude-standard -- dist)" ]; then
  echo "frontend/dist is stale: run 'cd frontend && npm run build' and commit frontend/dist." >&2
  git status --short -- dist >&2
  exit 1
fi

# Initial JS budget (design.md): 250 KB gzipped for the entry chunk.
BUDGET=256000
SIZE=$(gzip -9 -c dist/assets/app.js | wc -c | tr -d ' ')
if [ "$SIZE" -gt "$BUDGET" ]; then
  echo "dist/assets/app.js is $SIZE bytes gzipped, over the $BUDGET budget." >&2
  exit 1
fi
echo "frontend OK: dist fresh, app.js $SIZE bytes gzipped (budget $BUDGET)."

#!/bin/bash
set -e

npm install --no-audit --no-fund

if git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
  if git diff --name-only HEAD~1 HEAD | grep -q '^shared/schema\.ts$'; then
    npm run db:push
  else
    echo "No schema changes in latest commit; skipping db:push."
  fi
else
  npm run db:push
fi

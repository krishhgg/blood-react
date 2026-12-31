#!/usr/bin/env bash
# Installs what the build needs from the lockfiles, and makes dist/app.js.
set -euo pipefail
cd "$(dirname "$0")"
for each in tailwind reconciler core cli; do
  (cd "../../packages/$each" && corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm build)
done
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm build

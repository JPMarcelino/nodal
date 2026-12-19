#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest=dist-pro/Nodal-Pro.zip
git diff --quiet HEAD -- src scripts/build-pro.mjs package*.json docs/Nodal-Pro.md || { echo "Commit release changes before packaging"; exit 1; }
npm run build:pro
chmod 644 dist-pro/Nodal-Pro.html
git archive --format=zip --prefix=source/ --output="$dest" "${1:-HEAD}" -- src scripts/build-pro.mjs package.json package-lock.json tsconfig.json LICENSE
zip -j -q "$dest" dist-pro/Nodal-Pro.html docs/Nodal-Pro.md LICENSE
unzip -tq "$dest"
sha256sum "$dest"

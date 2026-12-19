#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest=dist-pro/Nodal-Pro.zip
git diff --quiet HEAD -- src scripts/build-pro.mjs package*.json docs/Nodal-Pro.md || { echo "Commit release changes before packaging"; exit 1; }
if [[ "${1:-}" != --built ]]; then npm run build:pro; fi
chmod 644 dist-pro/Nodal-Pro.html
# Ship the report tests only. The editor integration suite depends on separate services.
mapfile -d '' -t files < <(git ls-tree -rz --name-only HEAD -- src | grep -zv '^src/__tests__/')
git archive --format=zip --prefix=source/ --output="$dest" HEAD -- "${files[@]}" src/__tests__/pro.test.ts scripts/build-pro.mjs package.json package-lock.json tsconfig.json LICENSE
zip -j -q "$dest" dist-pro/Nodal-Pro.html docs/Nodal-Pro.md LICENSE
unzip -tq "$dest"
sha256sum "$dest"

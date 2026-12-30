#!/usr/bin/env bash
# Build a self-contained static copy of the game (single-player/offline) into dist/.
# The multiplayer server serves client/ directly and does not need this.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist/shared dist/data
cp client/*.js client/index.html dist/
cp shared/*.js dist/shared/
cp data/map.json data/map-*.png dist/data/
# client files live one level down in the repo; flatten their relative paths
sed -i "s#'\.\./shared/#'./shared/#g; s#'\.\./data/'#'./data/'#g" dist/*.js
echo "dist/ ready: $(du -sh dist | cut -f1)"

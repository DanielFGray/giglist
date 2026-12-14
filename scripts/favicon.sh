#!/usr/bin/env bash
# Rebuild public/favicon.ico from public/favicon.svg after editing the SVG.
# The .ico exists for browsers that skip SVG icons; run this and commit both
# files together.
set -euo pipefail
cd "$(dirname "$0")/.."
magick -background none public/favicon.svg -define icon:auto-resize=16,32 public/favicon.ico

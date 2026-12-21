#!/usr/bin/env bash
# Checks a deployed copy of the whole app: the API, the pages, the assets and the 404s.
#
#   bash scripts/checkProduction.sh [--skip-headers] <base-url>
#
# Response headers are checked against the route's responseHeaders in cartridge.json. Only the
# public route sends them: the staged copy's tailnet route sends none, so check it with
# --skip-headers.
set -euo pipefail

usage='Usage: bash scripts/checkProduction.sh [--skip-headers] https://your-domain'
skip_headers=0
if [[ ${1:-} == --skip-headers ]]; then
  skip_headers=1
  shift
fi
base=${1:?$usage}
base=${base%/}

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

expect_status() {
  local expected=$1 method=$2 path=$3 accept=${4:-*/*}
  local actual
  actual=$(curl --silent --show-error --max-time 15 --request "$method" --header "Accept: $accept" \
    --output "$scratch/body" --dump-header "$scratch/headers" \
    --write-out '%{http_code}' "$base$path")
  if [[ "$actual" != "$expected" ]]; then
    echo "$method $path: expected $expected, received $actual" >&2
    exit 1
  fi
}

expect_headers() {
  [[ $skip_headers == 1 ]] && return 0
  local expected
  while IFS= read -r expected; do
    if ! rg --ignore-case --fixed-strings --quiet "$expected" "$scratch/headers"; then
      echo "missing response header: $expected" >&2
      exit 1
    fi
  done < <(jq -r '.services[0].routes[0].responseHeaders[] | "\(.name): \(.value)"' "$root/cartridge.json")
}

expect_status 200 GET /api/auth/me
expect_headers
[[ $(cat "$scratch/body") == null ]]

# These requests are harmless if a deployment accidentally enables the test API.
expect_status 404 GET '/api/testing/user-secrets?username=production_probe'
expect_status 404 POST /api/testing/login
expect_status 404 GET /api/does-not-exist
expect_status 404 POST /api/does-not-exist

# The API serves the app page for an unknown path only when the request accepts HTML, as a browser
# does; a missing script or image, and an unknown /api path, still get 404.
expect_status 404 GET /api/does-not-exist text/html
expect_status 200 GET /login text/html
expect_headers
rg --quiet 'text/html' "$scratch/headers"
rg --quiet '<div id="root"' "$scratch/body"
script=$(rg --only-matching '/assets/[^" ]+\.js' "$scratch/body" | head -n 1)
expect_status 200 GET "$script"
rg --quiet 'javascript' "$scratch/headers"
expect_status 200 GET /alphatab/alphaTab.js
rg --quiet 'javascript' "$scratch/headers"
expect_status 200 GET /alphatab/soundfont/sonivox.sf2
[[ $(head -c 4 "$scratch/body") == RIFF ]]
expect_status 404 GET /assets/does-not-exist.js
expect_status 404 GET /alphatab/does-not-exist.js
echo 'Production checks passed.'

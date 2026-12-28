#!/bin/bash
# Check a change on a version that takes NO traffic, before it is deployed.
#
#   bash scripts/preview-version.sh <alias>
#
# For what CLAUDE.md asks of every change to proxy.ts (the OpenNext Node middleware is an
# experimental path) and of Next / OpenNext upgrades: build exactly as ship2-v53.command does,
# upload the result with `wrangler versions upload --preview-alias` (the live deployment is not
# touched), open the preview address for as long as the smoke test and the route audit take, and
# shut it again — also when a step fails. Nothing here deploys. Deploy with ship2-v53.command.
#
# The route audit skips its bare-domain probes on a preview address (they would be asking the
# live site); those run after the deploy.
set -u
ALIAS="${1:-}"
case "$ALIAS" in ''|*[!a-z0-9-]*) echo "usage: bash scripts/preview-version.sh <alias>   (lowercase letters, digits, hyphens)"; exit 2;; esac
cd "$(dirname "$0")/.." || exit 1
fail() { echo; echo "!!!!! $* !!!!!"; echo "PREVIEW CHECK FAILED"; exit 1; }

echo "node $(node --version) · wrangler $(wrangler --version 2>/dev/null)"
rm -rf .open-next .next
bash scripts/icloud-nosync.sh
export NODE_OPTIONS=--max-old-space-size=4096
npx opennextjs-cloudflare build || fail "BUILD FAILED"
bash scripts/icloud-nosync.sh
[ -s .open-next/worker.js ] || fail ".open-next/worker.js MISSING or empty"
[ -s .open-next/server-functions/default/handler.mjs ] || fail "server handler MISSING"
node scripts/opennext-env-guard.mjs || fail "PRIVATE ENV VALUES IN THE BUNDLE"
wrangler versions upload --preview-alias "$ALIAS" --message "preview: $ALIAS (no traffic)" || fail "UPLOAD FAILED"

# The trap goes in BEFORE the address is opened: `on` switches previews on first and reads the
# address second, so a failure (or Ctrl-C) between the two used to leave the preview open with
# nothing to shut it. Shutting a preview that is already shut changes nothing.
trap 'node scripts/worker-preview.mjs off' EXIT
URL=$(node scripts/worker-preview.mjs on "$ALIAS") || fail "COULD NOT OPEN THE PREVIEW ADDRESS"
echo "preview address: $URL"
n=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$URL/api/public/stats")" = "200" ] || [ $n -ge 20 ]; do sleep 4; n=$((n+1)); done

RED=0
bash scripts/smoke.sh "$URL" || RED=1
AUDIT=$(BASE="$URL" node scripts/route-audit.mjs)
echo "$AUDIT" | grep -E '^FAIL|^SUMMARY'
echo "$AUDIT" | grep -q '^FAIL' && RED=1
echo "$AUDIT" | grep -q '^SUMMARY' || RED=1
[ "$RED" = 0 ] || fail "SMOKE OR ROUTE AUDIT RED ON THE PREVIEW"
echo "================ PREVIEW CHECK GREEN $(date) — nothing was deployed ================"

#!/usr/bin/env bash
# Stayloop post-deploy smoke — read-only probes against prod (or any base URL).
#
#   bash scripts/smoke.sh                      # probes https://www.stayloop.ai
#   bash scripts/smoke.sh https://preview.url  # probes a preview deploy
#
# All probes are READ-ONLY: GETs on public pages plus at most THREE anonymous
# /api/agent/turn calls (the anon lane is limited to 15/hour per IP — do not
# add more turn probes, and re-runs within the hour may see 429 → SKIP).
set -u

BASE="${1:-https://www.stayloop.ai}"
PASS=0; FAIL=0; SKIP=0
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

ok()   { PASS=$((PASS+1)); echo "PASS  $1"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL  $1${2:+ — $2}"; }
skip() { SKIP=$((SKIP+1)); echo "SKIP  $1${2:+ — $2}"; }

# ── Page probes: 200 + expected content ─────────────────────────────────────
probe_page() { # name path [needle (grep -Ei)]
  local name="$1" path="$2" needle="${3:-}" code
  code=$(curl -sS -o "$TMP/page" -w '%{http_code}' --max-time 30 "$BASE$path" 2>"$TMP/err") || { bad "$name" "curl: $(cat "$TMP/err")"; return; }
  [ "$code" = "200" ] || { bad "$name" "http $code"; return; }
  if [ -n "$needle" ] && ! grep -qiE "$needle" "$TMP/page"; then
    bad "$name" "200 but expected content missing (/$needle/)"; return
  fi
  ok "$name"
}

echo "── Stayloop smoke → $BASE ──"

probe_page "home 200 + brand string"        "/?v=$(date +%s)" "stayloop"

# Security headers (middleware-set) must be present on document responses.
probe_headers() {
  local hdrs
  hdrs=$(curl -sSI --max-time 30 "$BASE/?h=$(date +%s)" 2>"$TMP/err") || { bad "security headers" "curl: $(cat "$TMP/err")"; return; }
  if echo "$hdrs" | grep -qi '^strict-transport-security:' && echo "$hdrs" | grep -qi '^x-frame-options:'; then
    ok "security headers (HSTS + XFO)"
  else
    bad "security headers (HSTS + XFO)" "missing from response"
  fi
}
probe_headers
probe_page "pricing 200"                    "/pricing"        "stayloop"
probe_page "listings browse 200"            "/listings"       "stayloop"
probe_page "tenant role page 200"           "/tenant"         "stayloop"
probe_page "screening page 200"             "/screening"      "stayloop"
# Invalid/expired public passport share must render the friendly dead-link
# page (never a 500, never someone's data).
probe_page "public share invalid-token page" \
  "/p/smoke-invalid-token-000000000000000000" \
  "已失效|no longer active"

# ── Anonymous agent-turn probes (max 2 — anon limit is 15/h per IP) ──────────
turn_probe() { # name payload_file assert_py
  local name="$1" payload="$2" assert="$3" code
  code=$(curl -sS -o "$TMP/turn" -w '%{http_code}' --max-time 120 \
    -H 'Content-Type: application/json' \
    -X POST --data @"$payload" "$BASE/api/agent/turn" 2>"$TMP/err") || { bad "$name" "curl: $(cat "$TMP/err")"; return; }
  if [ "$code" = "429" ]; then skip "$name" "anon rate limit (15/h) — rerun later"; return; fi
  [ "$code" = "200" ] || { bad "$name" "http $code: $(head -c 160 "$TMP/turn")"; return; }
  if out=$(python3 -c "$assert" "$TMP/turn" 2>&1); then
    ok "$name${out:+ ($out)}"
  else
    bad "$name" "$(echo "$out" | tail -1 | head -c 200)"
  fi
}

WORKFLOW='{"workflow_type":"","workflow_id":null,"current_stage":"","completed_steps":[],"status":"active"}'

cat > "$TMP/p1.json" <<EOF
{"role":"tenant","agentName":"Luna","message":"安省租房押金一般交多少？第一个月还要交什么？","memories":[],"workflow":$WORKFLOW,"history":[],"lang":"zh"}
EOF
# Full-workflow anon turn: reply exists; ZERO persistence (no memory_writes,
# no proposed_action); model_used present = model-config resolution (incl.
# whitelist/dirty-value fallback) produced a servable model.
ASSERT_ANON='
import json, sys
d = json.loads(open(sys.argv[1]).read())
assert "error" not in d, "turn error: %s" % d.get("error")
assert isinstance(d.get("reply"), str) and d["reply"].strip(), "reply missing/empty"
assert not d.get("memory_writes"), "anon turn must not write memory: %r" % d.get("memory_writes")
assert d.get("proposed_action") is None, "anon turn must not propose actions"
assert isinstance(d.get("model_used"), str) and d["model_used"], "model_used missing — model config fallback broken"
print("model_used=%s" % d["model_used"])
'
turn_probe "anon turn: reply + zero persistence + model fallback" "$TMP/p1.json" "$ASSERT_ANON"

cat > "$TMP/p2.json" <<EOF
{"role":"tenant","agentName":"Luna","message":"房东说明年要给我涨租到 \$3200，我住在 Liberty Village 两居室，该怎么应对？","memories":[],"workflow":$WORKFLOW,"history":[],"lang":"zh"}
EOF
# Renewal lane: negotiation turns must NEVER return listing cards, but should
# carry the market-evidence card.
ASSERT_RENEWAL='
import json, sys
d = json.loads(open(sys.argv[1]).read())
assert "error" not in d, "turn error: %s" % d.get("error")
assert isinstance(d.get("reply"), str) and d["reply"].strip(), "reply missing/empty"
assert not d.get("listings"), "renewal turn returned listing cards: %d" % len(d.get("listings") or [])
assert d.get("market"), "renewal turn missing the market evidence card"
print("market keys=%s" % ",".join(sorted(d["market"].keys()))[:80])
'
turn_probe "anon renewal turn: no listings, market card present" "$TMP/p2.json" "$ASSERT_RENEWAL"

# Home-search lane (2026-10-27 incident): the Stayloop read must actually reach
# the listings table. For two weeks anon had no SELECT on it and the turn kept
# saying「库里没有符合条件的房源」while /listings showed the rows — this probe
# asserts at least one Stayloop-sourced card comes back.
# Until 2026-12-08 the question was pinned to one particular listing in North
# York. No probe should depend on a single listing staying on the shelf, so
# the question is built from what the public library holds at this moment: one
# GET of /api/listings/search
# gives a city and a bedroom count that some public listing satisfies. An
# empty library skips the probe — nothing to find is not a broken read.
SEARCH_NAME="anon home search: finds Stayloop listings in the library"
BUILD_SEARCH='
import io, json, sys
src, out, workflow, with_beds, any_beds = sys.argv[1:6]
try:
    items = json.loads(io.open(src, encoding="utf-8").read()).get("items") or []
except Exception:
    print("err"); sys.exit(0)
items = [i for i in items if i.get("source") == "stayloop" and (i.get("city") or "").strip()]
if not items:
    print("empty"); sys.exit(0)
it = items[0]
city = "".join(ch for ch in it["city"].strip() if ch.isalnum() or ch in " -.")[:40]
beds = it.get("bedrooms")
msg = (with_beds % (city, beds)) if isinstance(beds, int) and beds >= 1 else (any_beds % city)
body = {"role": "tenant", "agentName": "Luna", "message": msg, "memories": [], "workflow": json.loads(workflow), "history": [], "lang": "zh"}
io.open(out, "w", encoding="utf-8").write(json.dumps(body, ensure_ascii=False))
print("ok")
'
ASSERT_SEARCH='
import json, sys
d = json.loads(open(sys.argv[1]).read())
assert "error" not in d, "turn error: %s" % d.get("error")
ls = d.get("listings") or []
own = [l for l in ls if l.get("source") == "stayloop"]
assert own, "home search returned no Stayloop listing (%d cards) — is the listings read still reaching the table?" % len(ls)
print("stayloop cards=%d first=%s" % (len(own), (own[0].get("address") or "")[:40]))
'
SEARCH_STATE="err"
if curl -sS -o "$TMP/library.json" --max-time 30 "$BASE/api/listings/search?v=$(date +%s)" 2>"$TMP/err"; then
  SEARCH_STATE=$(python3 -c "$BUILD_SEARCH" "$TMP/library.json" "$TMP/p3.json" "$WORKFLOW" "帮我找 %s、预算不限的 %d 房，尽快入住。" "帮我找 %s、预算不限的房源，户型不限，尽快入住。" 2>/dev/null || echo err)
fi
case "$SEARCH_STATE" in
  ok)    turn_probe "$SEARCH_NAME" "$TMP/p3.json" "$ASSERT_SEARCH" ;;
  empty) skip "$SEARCH_NAME" "no public listing in the library right now" ;;
  *)     bad "$SEARCH_NAME" "could not read /api/listings/search" ;;
esac

echo "──────────────────────────────────────"
echo "SUMMARY: $PASS passed, $FAIL failed, $SKIP skipped (base: $BASE)"
[ "$FAIL" -eq 0 ] || exit 1

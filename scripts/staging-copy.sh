#!/usr/bin/env bash
# Copies the production catalog, store configs and store rows (without tokens)
# into the staging database, through the staging deployment's
# /api/admin/staging-import. Reads production only. No customer data.
#
# Usage: scripts/staging-copy.sh <staging-url> [store_id ...]
#   default stores: 676367158 (Drip On) 71470216 (Nalo)
# Needs: the agent environment's api.supabase.com credential (Management API,
# production project) and VERCEL_BYPASS for the protected staging deployment.
set -euo pipefail
STAGING="${1:?staging url}"; shift || true
STORES=("${@:-676367158 71470216}"); STORES=(${STORES[@]})
PROD=cjwrmrpacgqaekvddqvk
: "${VERCEL_BYPASS:?VERCEL_BYPASS not set}"
if [[ "$STAGING" == "https://guider-app.vercel.app"* ]]; then echo "refusing: that is production" >&2; exit 1; fi

q() { jq -Rs '{query: .}' <<<"$1" | curl -sS -f -X POST "https://api.supabase.com/v1/projects/$PROD/database/query" \
      -H "Authorization: Bearer dummy" -H "Content-Type: application/json" --data-binary @-; }
push() { # table, json array file
  local out; out=$(jq -c --arg t "$1" '{table: $t, rows: .}' "$2" | curl -sS -X POST "$STAGING/api/admin/staging-import" \
      -H "x-vercel-protection-bypass: $VERCEL_BYPASS" -H "Content-Type: application/json" --data-binary @-)
  echo "$1: $out"; jq -e '.ok == true' >/dev/null <<<"$out"
}
ids=$(printf "'%s'," "${STORES[@]}"); ids="${ids%,}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

q "select salla_store_id, store_name, store_domain, is_active, plan, salla_app, installed_at from stores where salla_store_id in ($ids)" > "$tmp/s.json"
push stores "$tmp/s.json"
q "select store_id, persona, rules, updated_at from store_config where store_id in ($ids)" > "$tmp/c.json"
push store_config "$tmp/c.json"
for s in "${STORES[@]}"; do
  off=0
  while :; do
    q "select store_id, salla_product_id, name, sku, type, status, is_available, quantity, price, regular_price, sale_price, currency, url, image,
       brand, categories, options, description, metadata, synced_at, removed_at, content_hash
       from products where store_id = '$s' order by salla_product_id limit 300 offset $off" > "$tmp/p.json"
    n=$(jq length "$tmp/p.json"); [[ "$n" == 0 ]] && break
    push products "$tmp/p.json" >/dev/null && echo "products $s: +$n"
    off=$((off + n)); [[ "$n" -lt 300 ]] && break
  done
done
echo "done"

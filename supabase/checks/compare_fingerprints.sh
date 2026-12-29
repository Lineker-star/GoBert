#!/usr/bin/env bash
# Compares two schema fingerprints (output of schema_fingerprint.sql: kind|name|hash|detail).
# Prints only object names that differ (never row data). Exit 1 if any difference is not allowed.
# usage: compare_fingerprints.sh hosted.txt lab.txt [allowed-names.txt]
set -euo pipefail
hosted=$1; lab=$2; allow=${3:-/dev/null}
only_hosted=$(comm -23 <(sort -u "$hosted") <(sort -u "$lab") | cut -d'|' -f1,2 | sort -u)
only_lab=$(comm -13 <(sort -u "$hosted") <(sort -u "$lab") | cut -d'|' -f1,2 | sort -u)
echo "hosted: $(wc -l < "$hosted") objects, lab: $(wc -l < "$lab") objects"
differ=$(printf '%s\n%s\n' "$only_hosted" "$only_lab" | sed '/^$/d' | sort -u)
if [ -z "$differ" ]; then echo "identical"; exit 0; fi
allowed=$(printf '%s\n' "$differ" | grep -xF -f "$allow" || true)
unexpected=$(printf '%s\n' "$differ" | grep -vxF -f "$allow" || true)
[ -n "$allowed" ] && { echo "allowed differences (Supabase platform objects):"; printf '  %s\n' $allowed; }
if [ -n "$unexpected" ]; then
  echo "UNEXPECTED differences:"
  while IFS= read -r k; do
    side=""; grep -qxF "$k" <<<"$only_hosted" && side="hosted"; grep -qxF "$k" <<<"$only_lab" && side="${side:+$side+}lab"
    echo "  $k ($([ "$side" = "hosted+lab" ] && echo different || echo "only $side"))"
  done <<<"$unexpected"
  exit 1
fi
echo "match (apart from allowed platform objects)"

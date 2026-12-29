#!/usr/bin/env bash
# Refuses a migration that would destroy or rewrite data (rule R8: those need the owner's
# explicit approval and a separate plan). Comments and function bodies ($$ ... $$) are ignored,
# so "drop ... if exists" of a trigger, policy or function being recreated is allowed, and so is
# "delete from" inside a function. Exit 0 = additive, exit 1 = refused (lines are printed).
# usage: migration_guard.sh file.sql
set -euo pipefail
f=$1
body=$(perl -0777 -pe 's/(\$[A-Za-z_0-9]*\$).*?\1/\$\$/gs; s/--[^\n]*//g; s{/\*.*?\*/}{}gs' "$f")
pattern='\bdrop[[:space:]]+(table|schema|view|materialized[[:space:]]+view|type|domain|sequence|extension|database|owned)\b|\bdrop[[:space:]]+column\b|\balter[[:space:]]+table\b[^;]*\bdrop\b[[:space:]]+(column\b|[a-z_"])|(^|;)[[:space:]]*truncate\b|(^|;)[[:space:]]*delete[[:space:]]+from\b|(^|;)[[:space:]]*update[[:space:]]+[a-z_."]+[[:space:]]+set\b|\brename\b|\balter[[:space:]]+column[^;]*\btype\b'
hits=$(printf '%s\n' "$body" | grep -Ein "$pattern" || true)
if [ -n "$hits" ]; then
  echo "$f would drop, truncate, delete, update, rename or change a column type:"
  printf '%s\n' "$hits"
  exit 1
fi
echo "OK: $f is additive"

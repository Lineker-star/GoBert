#!/usr/bin/env bash
# Test Lab guard: stops the job unless every target is on this machine.
# Usage: scripts/lab/guard.sh URL [URL...]   (also checks $BASE_URL, $SUPABASE_URL and $DB_URL)
set -euo pipefail
fail=0
for url in "$@" ${BASE_URL:-} ${SUPABASE_URL:-} ${DB_URL:-}; do
  [ -z "$url" ] && continue
  # host = text after "://" and any "user:password@", up to the next ":" "/" "?" or end
  host=$(printf '%s' "$url" | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#^[^@/]*@##; s#[:/?].*$##')
  case "$host" in
    localhost|127.0.0.1) ;;
    *) echo "::error title=Lab guard::refusing a target that is not localhost: ${host:-<none>}"; fail=1 ;;
  esac
done
[ "$fail" = 0 ] || exit 1
echo "Lab guard: all targets are local."

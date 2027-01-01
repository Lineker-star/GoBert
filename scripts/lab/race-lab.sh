#!/usr/bin/env bash
# Test Lab, Phase 7: start a local Supabase (database + API only), run the race conditions of
# scripts/lab/race-lab.mjs (50 parallel requests, 20 rounds), then stop everything.
set -euo pipefail
: "${RUNNER_TEMP:=/tmp}"

supabase start -x studio,imgproxy,logflare,vector,edge-runtime,supavisor,mailpit,postgres-meta,realtime,storage-api
supabase status -o env > "$RUNNER_TEMP/lab.env"
set -a; . "$RUNNER_TEMP/lab.env"; set +a
rm "$RUNNER_TEMP/lab.env"
export SUPABASE_URL="$API_URL"
export ANON_KEY="${ANON_KEY:-${PUBLISHABLE_KEY:-}}"
[ -n "${JWT_SECRET:-}" ] || { echo "::error::supabase status gave no JWT_SECRET"; exit 1; }
# nosemgrep: unsafe-add-mask-workflow-command -- throwaway keys of this machine's local Supabase
echo "::add-mask::$ANON_KEY"
# nosemgrep: unsafe-add-mask-workflow-command -- throwaway keys of this machine's local Supabase
echo "::add-mask::$JWT_SECRET"
export DB_URL
scripts/lab/guard.sh "$SUPABASE_URL" "$DB_URL"

status=0
node scripts/lab/race-lab.mjs || status=$?
supabase stop --no-backup
exit "$status"

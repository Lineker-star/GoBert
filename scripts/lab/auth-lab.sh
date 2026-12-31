#!/usr/bin/env bash
# Test Lab, Phase 5: start a local Supabase (Auth + database + gateway), serve the edge functions,
# run scripts/lab/auth-lab.mjs in the given mode, then stop everything.
# Usage: scripts/lab/auth-lab.sh captcha-fail|flows
set -euo pipefail
mode="$1"
: "${SEND_SMS_HOOK_SECRET:?}" "${LAB_TURNSTILE_SECRET:?}" "${RUNNER_TEMP:?}"

supabase start -x studio,imgproxy,logflare,vector,edge-runtime,supavisor,mailpit,postgres-meta,realtime,storage-api
supabase status -o env > "$RUNNER_TEMP/lab.env"
set -a; . "$RUNNER_TEMP/lab.env"; set +a
rm "$RUNNER_TEMP/lab.env"
export SUPABASE_URL="$API_URL"
export ANON_KEY="${ANON_KEY:-${PUBLISHABLE_KEY:-}}"
# nosemgrep: unsafe-add-mask-workflow-command -- a throwaway key of this machine's local Supabase
echo "::add-mask::$ANON_KEY"
scripts/lab/guard.sh "$SUPABASE_URL"

export FN_LOG="$RUNNER_TEMP/fn.log"
supabase functions serve --env-file "$RUNNER_TEMP/lab-fn.env" > "$FN_LOG" 2>&1 &
serve_pid=$!
# Wait until the functions answer (an empty POST to phone-verify gives 400).
for i in $(seq 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" \
         -H 'Content-Type: application/json' -d '{}' "$SUPABASE_URL/functions/v1/phone-verify" || true)
  [ "$code" = 400 ] && break
  sleep 2
done
[ "$code" = 400 ] || { echo "::error::edge functions did not start (last HTTP $code)"; tail -40 "$FN_LOG"; exit 1; }

status=0
node scripts/lab/auth-lab.mjs "$mode" || status=$?
kill "$serve_pid" 2>/dev/null || true
supabase stop --no-backup
exit "$status"

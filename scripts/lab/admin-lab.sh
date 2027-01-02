#!/usr/bin/env bash
# Test Lab, Phase 8: start a local Supabase (database, API, Auth, Storage, edge functions), serve the
# functions, run scripts/lab/admin-lab.mjs against them, then stop everything. FAKE data only.
set -euo pipefail
: "${RUNNER_TEMP:=/tmp}"

supabase start -x studio,imgproxy,logflare,vector,supavisor,mailpit,postgres-meta,realtime
supabase status -o env > "$RUNNER_TEMP/lab.env"
set -a; . "$RUNNER_TEMP/lab.env"; set +a
rm "$RUNNER_TEMP/lab.env"
export SUPABASE_URL="$API_URL"
export ANON_KEY="${ANON_KEY:-${PUBLISHABLE_KEY:-}}"
export SERVICE_KEY="${SERVICE_ROLE_KEY:-${SECRET_KEY:-}}"
[ -n "$ANON_KEY" ] && [ -n "$SERVICE_KEY" ] || { echo "::error::supabase status did not give the local keys"; exit 1; }
# nosemgrep: unsafe-add-mask-workflow-command -- throwaway keys of this machine's local Supabase
echo "::add-mask::$ANON_KEY"
# nosemgrep: unsafe-add-mask-workflow-command -- throwaway keys of this machine's local Supabase
echo "::add-mask::$SERVICE_KEY"
export DB_URL
scripts/lab/guard.sh "$SUPABASE_URL" "$DB_URL"

# The result SMS go to a fake gateway that admin-lab.mjs runs on this machine (port 9998).
printf 'ADMIN_ORIGINS=http://localhost:3001\nSMSGATE_USERNAME=lab\nSMSGATE_PASSWORD=lab\nSMSGATE_URL=http://host.docker.internal:9998/3rdparty/v1/message\n' > "$RUNNER_TEMP/lab-fn.env"
export FN_LOG="$RUNNER_TEMP/fn.log"
supabase functions serve --env-file "$RUNNER_TEMP/lab-fn.env" > "$FN_LOG" 2>&1 &
serve_pid=$!
# Wait until admin-document answers (an empty POST with the anon key is not an admin: 400/401/403).
code=000
for i in $(seq 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" \
         -H 'Content-Type: application/json' -d '{}' "$SUPABASE_URL/functions/v1/admin-document" || true)
  case "$code" in 400|401|403) break ;; esac
  sleep 2
done
case "$code" in 400|401|403) ;; *) echo "::error::edge functions did not start (last HTTP $code)"; tail -40 "$FN_LOG"; exit 1 ;; esac

status=0
node scripts/lab/admin-lab.mjs || status=$?
kill "$serve_pid" 2>/dev/null || true
# Let functions serve remove its own container first; the lab result does not depend on the stop.
wait "$serve_pid" 2>/dev/null || true
supabase stop --no-backup || echo "::warning::supabase stop failed after the admin lab (result above is unaffected)"
exit "$status"

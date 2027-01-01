#!/usr/bin/env bash
# Test Lab, Phase 6 item 10: OWASP ZAP against this machine only.
#   1. full scan (spider + active attacks) of the web app's production build on :3000
#   2. API scan of the local Supabase REST API as a visitor
#   3. API scan of the same API signed in as a fake customer
# Env: BASE_URL, SUPABASE_URL, ANON_KEY, CUSTOMER_TOKEN (all local). Reports go to zap-out/.
set -euo pipefail
: "${BASE_URL:?}" "${SUPABASE_URL:?}" "${ANON_KEY:?}" "${CUSTOMER_TOKEN:?}"
scripts/lab/guard.sh "$BASE_URL" "$SUPABASE_URL"
mkdir -p zap-out && chmod 777 zap-out
IMAGE="ghcr.io/zaproxy/zaproxy:stable"
docker pull -q "$IMAGE"

# 1-2 = alerts found (reported below), 3+ = ZAP itself failed.
run() { local env=(); while [ "$1" = "-e" ]; do env+=("-e" "$2"); shift 2; done
        docker run --rm --network host "${env[@]}" -v "$PWD/zap-out:/zap/wrk:rw" "$IMAGE" "$@" || [ $? -le 2 ]; }

run zap-full-scan.py -t "$BASE_URL/fr" -m 3 -I -J web-full.json -r web-full.html

# The API description PostgREST publishes, pointed at the gateway address the apps use.
curl -sf -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" "$SUPABASE_URL/rest/v1/" > zap-out/openapi.raw.json
node -e '
  const fs = require("fs"); const u = new URL(process.argv[1]);
  const j = JSON.parse(fs.readFileSync("zap-out/openapi.raw.json", "utf8"));
  Object.assign(j, { host: u.host, basePath: "/rest/v1", schemes: [u.protocol.replace(":", "")] });
  fs.writeFileSync("zap-out/openapi.json", JSON.stringify(j));' "$SUPABASE_URL"
apikey="-config replacer.full_list(0).description=apikey -config replacer.full_list(0).enabled=true -config replacer.full_list(0).matchtype=REQ_HEADER -config replacer.full_list(0).matchstr=apikey -config replacer.full_list(0).regex=false -config replacer.full_list(0).replacement=$ANON_KEY"
run -e "ZAP_AUTH_HEADER_VALUE=Bearer $ANON_KEY" \
    zap-api-scan.py -t /zap/wrk/openapi.json -f openapi -I -J api-visitor.json -r api-visitor.html -z "$apikey"
run -e "ZAP_AUTH_HEADER_VALUE=Bearer $CUSTOMER_TOKEN" \
    zap-api-scan.py -t /zap/wrk/openapi.json -f openapi -I -J api-customer.json -r api-customer.html -z "$apikey"

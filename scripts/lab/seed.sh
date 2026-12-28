#!/usr/bin/env bash
# Loads the FAKE data set into a Test Lab database. Refuses any database not on localhost.
# Usage: DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres scripts/lab/seed.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${DB_URL:?set DB_URL to the local lab database}"
"$here/guard.sh" "$DB_URL"
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$here/../../supabase/lab/seed_fake.sql"

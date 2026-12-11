#!/bin/sh
set -eu
umask 077
export LC_ALL=C
start=$(date +%s)
result=fail
scratch=$(mktemp -d "${TMPDIR:-/tmp}/hm-restore.XXXXXXXX")
export PGHOST="$scratch" PGDATABASE=postgres PGUSER=drill
finish() {
    pg_ctl -D "$scratch/db" -m immediate stop >/dev/null 2>&1 || :
    rm -r "$scratch"
    echo "result=$result elapsed_seconds=$(($(date +%s) - start)) restore_point_age_seconds=${age:-unknown}"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

# Resolve the checkpoint once so a provider can atomically advance its current link.
checkpoint=$(realpath "${CHECKPOINT_ROOT:-/backup}/current")
cd "$checkpoint"
age=$((start - $(cat captured-at)))
[ "$age" -ge 0 ] && [ "$age" -le "${MAX_AGE_SECONDS:?}" ] || exit 1
# The provider exports exactly these samples from the recorded object and volume versions.
test -s metadata.dump
test -s key-version
cmp -s key-version "${KEY_VERSION_FILE:-/recovery/key-version}"
worker_digest=$(sha256sum worker-file | cut -d ' ' -f1)
test "$worker_digest" = "$(cat worker-sha256)"
object_digest=$(sha256sum object-file | cut -d ' ' -f1)
initdb -D "$scratch/db" -U drill -A trust >/dev/null 2>&1
pg_ctl -D "$scratch/db" -o "-c listen_addresses='' -k $scratch" -l "$scratch/server.log" -w start >/dev/null
pg_restore --exit-on-error --no-owner --no-privileges -d postgres metadata.dump >/dev/null 2>&1
ok=$(psql -XqAt -v ON_ERROR_STOP=1 -v project="$(cat project-id)" \
    -v worker="$(cat worker-id)" -v version="$(cat object-version)" \
    -v digest="$object_digest" -v schema="${EXPECTED_SCHEMA_VERSION:?}" <<'SQL'
SELECT EXISTS (
    SELECT 1 FROM projects p
    JOIN workspaces w ON w.metadata::jsonb->>'project_id' = p.id
    JOIN project_file_versions f ON f.project_id = p.id
    WHERE p.id = :'project' AND w.id = :'worker' AND f.version = :'version'
      AND f.sha256 = :'digest'
) AND (SELECT max(version) FROM schema_migrations) = :'schema'::integer;
SQL
)
test "$ok" = t
test "$(($(date +%s) - start))" -le "${MAX_RESTORE_SECONDS:?}"
result=pass

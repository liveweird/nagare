#!/bin/sh
set -eu

run_fast_checks() {
    for target in launcher-check blood-check edge-check web-check; do
        docker build --target "$target" .
    done
}

case "$#:${1-}" in
    0:) ;;
    1:--fast)
        run_fast_checks
        exit 0
        ;;
    *)
        printf 'Usage: %s [--fast]\n' "$0" >&2
        exit 2
        ;;
esac

check_local_subnet=${NAGARE_CHECK_LOCAL_SUBNET-}
check_private_subnet=${NAGARE_CHECK_PRIVATE_SUBNET-}
use_network_override=false

if [ "${NAGARE_CHECK_LOCAL_SUBNET+x}" = x ] || [ "${NAGARE_CHECK_PRIVATE_SUBNET+x}" = x ]; then
    if [ -z "$check_local_subnet" ] || [ -z "$check_private_subnet" ]; then
        echo "NAGARE_CHECK_LOCAL_SUBNET and NAGARE_CHECK_PRIVATE_SUBNET must be set together to non-empty values" >&2
        exit 2
    fi
    use_network_override=true
    export NAGARE_CHECK_LOCAL_SUBNET NAGARE_CHECK_PRIVATE_SUBNET
fi

run_fast_checks

env_file=$(mktemp)
isolated_project="nagare-check-$$"

# Compose gives shell variables precedence over the test fixture file.
unset NAGARE_OWNER_TOKEN NAGARE_AGENT_TOKEN NAGARE_PG_PASSWORD NAGARE_AGENT_PROJECT

compose() {
    if [ "$use_network_override" = true ]; then
        set -- -f compose.check-network.yaml "$@"
    fi
    docker compose --env-file "$env_file" --project-name "$isolated_project" \
        -f compose.yaml -f compose.check.yaml "$@"
}

cleanup() {
    compose down --volumes --remove-orphans >&2 || true
    rm -f "$env_file"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Isolated test data only. The gateway has no published port in this stack.
cat > "$env_file" <<'ENV'
NAGARE_OWNER_TOKEN=contract-owner-000000000000000000000000000000001
NAGARE_AGENT_TOKEN=contract-agent-000000000000000000000000000000002
NAGARE_PG_PASSWORD=contract-database-00000000000000000000000000003
NAGARE_AGENT_PROJECT=nagare
ENV

compose up --build --wait --wait-timeout 90 db api gateway || {
    compose logs --tail=80 db api gateway
    exit 1
}
compose build check
compose run --no-deps --rm check npm test
browser_ticket=$(compose exec -T gateway node --input-type=module < scripts/read-local-ticket.mjs)
webkit_ticket=$(compose exec -T gateway node --input-type=module < scripts/read-local-ticket.mjs)
NAGARE_TEST_BROWSER_TICKET="$browser_ticket" NAGARE_TEST_WEBKIT_TICKET="$webkit_ticket" \
    compose run --no-deps --rm -e NAGARE_TEST_BROWSER_TICKET -e NAGARE_TEST_WEBKIT_TICKET check npm run test:browser
unset browser_ticket webkit_ticket
compose up --force-recreate --wait --wait-timeout 90 db api gateway
compose run --no-deps --rm check npm run test:persistence

# Check whether the running API notices and recovers from a database outage.
compose stop db
compose run --no-deps --rm check node readiness.mjs unavailable
compose start --wait --wait-timeout 30 db
compose run --no-deps --rm check node readiness.mjs ready

# Test upgrades separately from the fresh database and same-version restart.
compose exec -T db createdb -U nagare nagare_upgrade
compose exec -T db psql -X -v ON_ERROR_STOP=1 -U nagare -d nagare_upgrade < tests/fixtures/upgrade-v11.sql
compose -f compose.upgrade.yaml up --no-deps --force-recreate --wait --wait-timeout 90 api gateway || {
    compose -f compose.upgrade.yaml logs --tail=80 api gateway
    exit 1
}
compose -f compose.upgrade.yaml run --no-deps --rm check node upgrade.mjs

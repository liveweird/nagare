#!/bin/sh
set -eu

for target in blood-check edge-check web-check; do
    docker build --target "$target" .
done

env_file=$(mktemp)
isolated_project="nagare-check-$$"

compose() {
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
compose run --no-deps --rm check npm run test:browser
compose up --force-recreate --wait --wait-timeout 90 db api gateway
compose run --no-deps --rm check npm run test:persistence

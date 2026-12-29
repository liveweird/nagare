#!/bin/sh
set +x
set -eu

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

platform=$(uname -s)
case "$platform" in
    Darwin) ;;
    Linux) command -v xdg-open >/dev/null || fail 'Install xdg-open to launch Nagare in your desktop browser.' ;;
    *) fail 'make open requires macOS or a Linux desktop.' ;;
esac

if [ -n "${DOCKER_CONTEXT:-}" ]; then
    endpoint=$(docker context inspect --format '{{(index .Endpoints "docker").Host}}' "$DOCKER_CONTEXT")
elif [ -n "${DOCKER_HOST:-}" ]; then
    endpoint=$DOCKER_HOST
else
    endpoint=$(docker context inspect --format '{{(index .Endpoints "docker").Host}}')
fi
case "$endpoint" in
    unix:///*) ;;
    *) fail 'make open requires a local Docker Unix socket.' ;;
esac

# Discover the running gateway without interpolating the Compose startup configuration.
checkout=$(pwd -P)
project=${COMPOSE_PROJECT_NAME:-nagare}
gateways=$(docker ps -q \
    --filter "label=com.docker.compose.project.working_dir=$checkout" \
    --filter "label=com.docker.compose.project=$project" \
    --filter 'label=com.docker.compose.service=gateway') || fail 'Could not list the local Docker gateways.'
[ -n "$gateways" ] || fail "No gateway is running for Compose project '$project' in this checkout. Run make up first."

gateway=
port=
while IFS= read -r candidate; do
    binding=$(docker port "$candidate" 8080/tcp 2>/dev/null) || continue
    case "$binding" in
        127.0.0.1:*) candidate_port=${binding#127.0.0.1:} ;;
        *) continue ;;
    esac
    case "$candidate_port" in
        ''|*[!0-9]*) continue ;;
    esac
    [ -z "$gateway" ] || fail "Multiple gateways for Compose project '$project' are published on 127.0.0.1."
    gateway=$candidate
    port=$candidate_port
done <<EOF
$gateways
EOF
[ -n "$gateway" ] || fail "No running gateway for Compose project '$project' is published on 127.0.0.1."

ticket=$(docker exec -i "$gateway" node --input-type=module < scripts/read-local-ticket.mjs)
case "$ticket" in
    ''|*[!0-9a-f]*) fail 'The gateway returned an invalid sign-in ticket.' ;;
esac
[ "${#ticket}" -eq 64 ] || fail 'The gateway returned an invalid sign-in ticket.'
url="http://127.0.0.1:$port/#nagare-ticket=$ticket"

if [ "$platform" = Darwin ]; then
    printf 'open location "%s"\n' "$url" | osascript - >/dev/null 2>&1 || fail 'Could not open your browser.'
    exit 0
fi

# Pass a private file to xdg-open so the ticket stays out of process arguments.
umask 077
launch_dir=$(mktemp -d "${TMPDIR:-/tmp}/nagare-open.XXXXXXXX")
cleanup() { rm -f "$launch_dir/open.html" && rmdir "$launch_dir"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
printf '<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=%s">\n' "$url" > "$launch_dir/open.html"
(sleep 65; cleanup) </dev/null >/dev/null 2>&1 &
xdg-open "$launch_dir/open.html" >/dev/null 2>&1 || fail 'Could not open your browser.'
trap - EXIT

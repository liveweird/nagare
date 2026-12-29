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

binding=$(docker compose port gateway 8080) || fail 'Run make up before opening Nagare.'
case "$binding" in
    127.0.0.1:*) port=${binding#127.0.0.1:} ;;
    *) fail 'make open requires the gateway to be published on 127.0.0.1.' ;;
esac
case "$port" in
    ''|*[!0-9]*) fail 'Could not determine the local Nagare port.' ;;
esac

ticket=$(docker compose exec -T gateway node --input-type=module < scripts/read-local-ticket.mjs)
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

#!/bin/sh
set -eu

if [ -e .env ]; then
    printf '%s\n' 'Using the existing .env.'
    exit 0
fi

umask 077
temporary_file=$(mktemp ./.env.XXXXXX)
trap 'rm -f "$temporary_file"' EXIT
docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
    --user node "$1" node --input-type=module -e '
import { randomBytes } from "node:crypto";

for (const name of ["NAGARE_OWNER_TOKEN", "NAGARE_AGENT_TOKEN", "NAGARE_PG_PASSWORD"]) {
    process.stdout.write(name + "=" + randomBytes(32).toString("hex") + "\n");
}
process.stdout.write("NAGARE_AGENT_PROJECT=nagare\nNAGARE_PORT=8076\n");
' > "$temporary_file"
ln "$temporary_file" .env
printf '%s\n' 'Created .env. Open it to copy your owner token when Nagare asks for it.'

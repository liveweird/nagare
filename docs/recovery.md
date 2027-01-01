# Database backup and recovery

The PostgreSQL dump includes all projects, cards, history, agent runs, and managed token digests. Keep it private and retain the separate instance configuration securely. Record the Nagare version and PostgreSQL major version with each backup. Keep at least one verified pre-upgrade dump under a distinct filename.

## Create a backup

Use the Compose project and configuration of the running instance. The example uses the defaults from the Nagare checkout. For a custom instance, use its project name, env file, and Compose files in both commands.

```sh
(
    set -eu
    umask 077
    backup_dir="$HOME/.local/share/nagare/backups"
    mkdir -p "$backup_dir"
    chmod 700 "$backup_dir"
    backup="$backup_dir/nagare.dump"
    temporary=$(mktemp "$backup_dir/.nagare.dump.XXXXXX")
    trap 'rm -f "$temporary"' EXIT

    docker compose exec -T db pg_dump -U nagare -d nagare -Fc > "$temporary" &&
        docker compose exec -T db pg_restore --list < "$temporary" > /dev/null &&
        mv -f "$temporary" "$backup"
)
```

The dump can run while Nagare is serving requests. Quiesce writes before taking the final backup for a cutover. The temporary file is private, and both files are in the same directory so a failed dump or archive check leaves the previous backup intact. Reading the archive catalog checks its format. A trial restore verifies the contents. [PostgreSQL backup tools](https://www.postgresql.org/docs/18/backup-dump.html)

## Restore and verify in a separate stack

Use a separate checkout of the Nagare version that created the dump, or a supported newer release. Use the same PostgreSQL major version for a recovery rehearsal. In a fresh shell in that checkout, run `make init` to generate fresh instance credentials. Set `NAGARE_AGENT_PROJECT` in the recovery checkout's `.env` to an existing project slug if the original instance uses a scope other than `nagare`. Use a free loopback port and give every restore attempt a fresh Compose project name so its database starts with an empty volume. Keep the following commands in the same shell.

```sh
unset NAGARE_OWNER_TOKEN NAGARE_AGENT_TOKEN NAGARE_PG_PASSWORD NAGARE_AGENT_PROJECT
backup="$HOME/.local/share/nagare/backups/nagare.dump"
recovery_project="nagare-recovery-$(date +%Y%m%d%H%M%S)-$$"
recovery_port=8078

recovery() {
    NAGARE_PORT="$recovery_port" docker compose -f compose.yaml \
        --env-file .env --project-name "$recovery_project" "$@"
}

recovery up -d --wait db &&
    recovery exec -T db pg_restore --single-transaction --no-owner --no-acl \
        -U nagare -d nagare < "$backup" &&
    recovery up -d --build --wait api gateway
```

The restore runs before Nagare can apply migrations to the recovered database. If any command fails, stop the recovery stack with `recovery down` and retry with a fresh project name after diagnosing the failure. If Docker has exhausted its automatic address pools, set both subnet variables described in the [development notes](../README.md#development) and add `-f compose.check-network.yaml` after `-f compose.yaml` in the `recovery` function. Use dumps you trust. PostgreSQL restores the schema as well as data. [PostgreSQL pg_restore](https://www.postgresql.org/docs/18/app-pgrestore.html)

Run `COMPOSE_PROJECT_NAME="$recovery_project" make open` in the recovery checkout. Check representative boards, card IDs, comments, archived cards, and recorded agent runs. Confirm expected changes were present by the time the backup was taken.

Leave agents disconnected until you have reviewed **Owner → Agent tokens** on the recovered boards. A dump restores managed tokens to their state at backup time, so revoke previously revoked tokens again if they came back active. Reissue tokens created after the backup as needed. For clients that use the configured agent token in `.env`, load the recovered instance’s credential before reconnecting them.

## Put the recovered stack into service

Confirm the backup's timestamp and decide how to carry over any later work before switching instances. Keep the current database volume, its configuration, and the verified dump available until recovery has been accepted.

1. Stop writers and stop the original stack using its usual Compose configuration. `make down` preserves its volume.
2. Set `recovery_port` to the original port in the same recovery shell and run `recovery up -d --wait gateway`. Record that port as `NAGARE_PORT` in the recovery checkout’s `.env` and use the recovery project name for subsequent starts and sign-ins.
3. Check `/healthz` on that loopback port, sign in, and verify the board and agent scope before resuming work. If the switch fails, stop the recovery stack to free the port and restart the original with its prior compatible app version, configuration, and volume.

Schema migrations are forward-only. For a rollback across an incompatible migration, restore the verified pre-upgrade dump into another fresh volume and start the matching earlier release against it. Work written since that dump requires a separate handoff.

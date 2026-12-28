# Nagare

Nagare is a local Kanban board for you and your coding agents. An agent can register an idea, start a Ready card, or leave a question through MCP. The board updates while you work, and you can answer questions after an agent session ends.

## Run locally

Requires Docker with Compose and `make`. The Blood compiler, Node, package installs, PostgreSQL, and test browsers run inside containers.

```sh
make init
make up
```

Open [Nagare](http://127.0.0.1:8076) and use the owner token from the generated `.env` file. The project selected by `NAGARE_AGENT_PROJECT` is created on first start. The browser keeps the owner token in the current tab. The gateway binds to loopback. Keep the generated tokens private.

Use `make down` to stop without deleting your data. PostgreSQL uses a named Docker volume. To export a database backup while Nagare is running, run `docker compose exec -T db pg_dump -U nagare -d nagare -Fc > nagare.dump`. Keep the backup somewhere separate from the worktree.

Back up the database before upgrading. Run `make up` with the newer code to apply its forward migrations to the existing volume.

## Use the board

Choose **Import Markdown** from a project board to preview an existing checklist before adding its new cards. Open a card to edit its description and tags, read or add comments, and handle questions in **Needs you**. Archive completed cards from their details, and use **Archive** on the project board to read their history or restore them.

Open the **Owner** menu and choose **Appearance** to set **System**, **Light**, or **Dark**. Nagare remembers the choice in this browser.

## Connect an agent

Use the Streamable HTTP endpoint `http://127.0.0.1:8076/mcp`. Send the value of `NAGARE_AGENT_TOKEN` from `.env` as `Authorization: Bearer …`. The supplied credential is scoped to the project named by `NAGARE_AGENT_PROJECT`. A client running elsewhere needs a separate deployment with an appropriate access boundary.

For Codex, expose the agent token to the Codex process as an environment variable and add this server entry to the relevant configuration.

```toml
[mcp_servers.nagare]
url = "http://127.0.0.1:8076/mcp"
bearer_token_env_var = "NAGARE_AGENT_TOKEN"
```

Use `list_projects` and `list_cards` to see the accessible board. Call `start_card` with the current version of a Ready card. Call `request_attention` with a specific question. After an owner answers it, the card's latest answer is visible through `list_cards`.

Use `update_card_details` with the current version to update the description and tags. Use `list_comments` and `add_comment` for ordinary discussion. When retrying an `add_comment` call after a connection failure, reuse its request ID.

## Development

- `make check` builds and tests the Blood backend, UI, and gateway, then exercises the API contract, MCP, browser workflows, and persistence in an isolated Compose project.
- `make logs` shows the local stack logs.
- The [OpenAPI contract](openapi/nagare.yaml) describes the HTTP interface. See the [workflow notes](docs/workflow.md) for pilot boundaries and live updates.

`make check` normally lets Docker choose the isolated stack's network subnets. If those address pools are exhausted, choose two unused subnets and set `NAGARE_CHECK_LOCAL_SUBNET` and `NAGARE_CHECK_PRIVATE_SUBNET` together.

```sh
NAGARE_CHECK_LOCAL_SUBNET=10.221.90.0/28 \
NAGARE_CHECK_PRIVATE_SUBNET=10.221.90.16/28 \
make check
```

Replace the example subnets with ranges that are free on your machine. Both variables need a non-empty value to enable the override.

Blood is pinned to 0.0.23 in the workspace and Docker toolchain. The installer in `docker/blood` is the unmodified upstream copy used by Aleph for that release, with its [MIT license](docker/blood/LICENSE). The Docker build verifies the installer checksum before running it. Upgrade the pin in both places and run the full gate together.

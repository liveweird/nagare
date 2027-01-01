# Nagare

Nagare is a local Kanban board for you and your coding agents. An agent can register an idea, start a Ready card, or leave a question through MCP. The board updates while you work, and you can answer questions after an agent session ends.

## Run locally

Requires Docker with Compose and `make`. The Blood compiler, Node, package installs, PostgreSQL, and test browsers run inside containers.

```sh
make init
make up
make open
```

`make open` finds the running gateway through the local Docker socket and opens Nagare in your desktop browser on macOS or Linux. You can run it without loading any tokens into your shell. If you named the Compose project something other than `nagare`, set `COMPOSE_PROJECT_NAME` when running `make open`. Refresh or reopen the board in the same browser profile to continue your session. After eight hours, after **Disconnect**, or after a gateway restart, run `make open` again. The owner token in `.env` also works as a manual fallback. The project selected by `NAGARE_AGENT_PROJECT` is created on first start.

Keep the gateway published on `127.0.0.1` and keep the generated tokens private. Local sign-in uses the literal loopback URL and requires access to the machine’s Docker socket. Run the board directly on loopback, without a proxy or tunnel.

Use `make down` to stop without deleting your data. PostgreSQL uses a named Docker volume. Follow the [backup and recovery runbook](docs/recovery.md) to create a private dump and verify that it restores before upgrading. Run `make up` with the newer code to apply its forward migrations to the existing volume.

## Use the board

Use **Import / export** on a project board to preview a Markdown backlog, import structured JSON, or download the project and its history. Open a card to edit its details, link prerequisites and subtasks, manage checklist items, or read and add comments. Handle questions in **Needs you**. Archive individual cards from their details, and use **Archive** on the project board to read their history or restore them.

Bookmark the browser address when a board or card is open, or choose **Copy link** in a card’s details. Card links use the card ID, so the same link opens the card after a move or archive. Sign in to Nagare to open a saved link.

Open **Search** on the board to find cards, including by selecting tags. A card matches when it has every selected tag. To tag a card, open **Edit details**, enter one tag per line in **Tags**, and choose **Save details**. Use **Project tools** for the project overview, recent changes, and lane controls. Use **Edit details** to rename a card or change its lane. Choose **Link card** to add a prerequisite, parent, or subtask. Drag cards to move or reorder them, or use **Move card** in the details header. The header icons open confirmations for merging, splitting, and archiving cards.

Agents put finished work in **Feedback**. As the owner, return it to **Ready** with a note for the agent, move it to **Release** to approve the project’s release procedure, or move it straight to **Done** if a release is unnecessary. To abandon a card in Feedback, use **Archive card**.

Turn on **Relationship lines** beside **Project tools** to see arrows between visible cards. Solid arrows point from blocking prerequisites to dependent cards, dashed arrows show advisory prerequisites, and dotted arrows point from parents to subtasks. Open a card to highlight its connections. Expand a collapsed lane or status to see its arrows. Lines start off and the browser remembers your choice.

Choose **Project tools → Column colors** to set a color for each status on the current board. The color appears in the column header and tints its cards. The browser saves these choices for that board. Use **Reset column colors** to restore the defaults.

Open the **Owner** menu and choose **Appearance** to set **System**, **Light**, or **Dark**. Nagare remembers the choice in this browser.

## Connect an agent

### Create a project token

Open the project’s board in the browser, then choose **Owner → Agent tokens**. Give the token a label such as `Claude Code on Aleph` and click **Create token**. Copy the secret before closing the panel. Nagare shows it once and keeps only its digest. You can reopen **Agent tokens** to see labels and revoke credentials.

Create a separate token for each agent you want to manage independently. Every token grants agent access to the project selected when you created it. You can run agents on different projects at the same time and switch boards independently in the browser.

### Prepare Nagare and load the token

Run `make init` and `make up` from the Nagare checkout. On the machine running Nagare, the Streamable HTTP endpoint is `http://127.0.0.1:8076/mcp`. Clients send the agent token in the `Authorization: Bearer <agent token>` header. If you changed `NAGARE_PORT` in `.env`, use that port in the examples below. A client running elsewhere needs a separate deployment with an appropriate access boundary.

In the terminal you’ll use to start Codex or Claude Code, run the following command in Bash or Zsh. Paste the token when the command waits for input, then press Enter.

```sh
read -rs NAGARE_MCP_TOKEN && export NAGARE_MCP_TOKEN
```

For the original configured credential, you can load the value from the `.env` generated by `make init`. Replace the path with the location of your Nagare checkout.

```sh
export NAGARE_MCP_TOKEN="$(sed -n 's/^NAGARE_AGENT_TOKEN=//p' '/path/to/nagare/.env')"
```

Load the appropriate token in each new terminal before launching its client. Both examples below read `NAGARE_MCP_TOKEN`, leaving the Compose variable `NAGARE_AGENT_TOKEN` available for the original configured credential. If your client already has a `nagare` entry, update its variable reference to match. Use `make open` for browser sign-in.

### Codex CLI

Open the repository where you want Codex to work. Register Nagare and check that it is listed.

```sh
codex mcp add nagare --url http://127.0.0.1:8076/mcp \
  --bearer-token-env-var NAGARE_MCP_TOKEN
codex mcp list
```

If you already configure MCP servers by hand, add or update the following entry in `~/.codex/config.toml` or the trusted repository’s `.codex/config.toml`.

```toml
[mcp_servers.nagare]
url = "http://127.0.0.1:8076/mcp"
bearer_token_env_var = "NAGARE_MCP_TOKEN"
```

Start a fresh session in that terminal with `codex --no-daemon`. This keeps the session’s MCP connection in a process that inherits the project token you exported. Each terminal can launch Codex with a different token. Use `/mcp` to check that `nagare` is available. See the [Codex MCP guide](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

### Claude Code

Create `.mcp.json` at the root of the repository where you want Claude Code to work. If the file already exists, add `nagare` to its `mcpServers` object alongside the existing entries. Keep `${NAGARE_MCP_TOKEN}` literal so Claude Code expands it at startup.

```json
{
  "mcpServers": {
    "nagare": {
      "type": "http",
      "url": "http://127.0.0.1:8076/mcp",
      "headers": {
        "Authorization": "Bearer ${NAGARE_MCP_TOKEN}"
      }
    }
  }
}
```

Run `claude` from that repository in the terminal with the token loaded. Approve the project’s `nagare` server when prompted, then check it with `/mcp`. You can also run `claude mcp list` from the same directory to check its status. See the [Claude Code MCP guide](https://code.claude.com/docs/en/mcp).

### Verify the connection

In either client, ask it to use Nagare’s `list_projects` tool and then `list_cards` to show the Ready cards for the project it can access. An empty Ready list is valid if the board has no Ready cards.

- If the connection is refused, run `curl -fsS http://127.0.0.1:8076/healthz` to check the gateway. A running gateway returns `{"status":"ok"}`.
- If you see `401` or `invalid_token`, check that the client configuration references the variable you loaded and that the credential is active. Launch a fresh client process from that terminal. In Claude Code’s project directory, `claude mcp get nagare` should show **Connected**. After exiting an existing Claude Code session, you can resume the most recent conversation from that directory with `claude --continue`.
- If a board is missing, load an active token created from that board. For the original `.env` credential, `NAGARE_AGENT_PROJECT` selects its project. Changing that setting and rerunning `make up` changes the scope for all clients using the original credential. Managed tokens keep their own project scope.

### Work with cards

Use `move_card` with `project`, `cardId`, `status`, and `expectedVersion` to change the status of accepted work. Supply `beforeCardId` to place the card before another card in the destination status. `start_card` is a shortcut for moving a Ready card to In Progress. The owner accepts new ideas and handles blocking feedback. See the [status rules](docs/workflow.md#status-and-feedback).

Call `request_attention` with a specific question. After an owner answers it, the card’s latest answer is visible through `list_cards`.

Use `update_card_details` with the current version to update the description and tags. Use `list_comments` and `add_comment` for ordinary discussion. When retrying an `add_comment` call after a connection failure, reuse its request ID.

Use `get_project_overview`, `search_cards`, `get_card`, and `list_activity` to browse the board. `update_card_details` can also change the title or lane. Use `reorder_card`, `merge_cards`, and `split_card` with current card versions. Use `list_lanes` to get the revision for `reorder_lanes`, `merge_lanes`, or `split_lane`. See the [workflow notes](docs/workflow.md) for merge and split behavior.

Use `update_card_relationships` to set a parent or manage blocking and advisory prerequisites, and `update_card_checklist` to manage individual items. The [project transfer workflow](docs/workflow.md#project-export-and-structured-import) covers `export_project` and `import_structured_cards`. For bulk import, run `preview_markdown_import` then pass the reviewed candidates and original Markdown to `import_markdown`.

### Track an agent run

The local Python 3 launcher attaches a new, non-interactive Claude Code or Codex run to one card. Load the project's `NAGARE_MCP_TOKEN` as above, then run the launcher from the repository where the agent should work. Pass the project slug and the card ID from the card link.

```sh
python3 /path/to/nagare/scripts/agent-run.py --project nagare --card 42 --estimate 10 20 claude 'Work on Nagare card 42'
python3 /path/to/nagare/scripts/agent-run.py --project nagare --card 42 codex 'Work on Nagare card 42'
```

`--estimate` gives an optional initial range in minutes. Set `NAGARE_PORT` when you use a custom gateway port. The launcher passes through the agent's JSON Lines output and exit status. Claude Code reports per-model totals when its result provides them. Codex reports the turn's measured totals, displayed under **Unknown model**. Usage becomes available as the clients emit their summaries.

Tracked cards show activity in In Progress and Release, with token totals in the card details. The launcher supports fresh runs. Interactive integrations can call `report_card_run` over MCP to send their own measured usage and activity snapshots. See [agent runs](docs/workflow.md#agent-runs).

### Watch project events

Nagare supports [MCP Events](https://modelcontextprotocol.io/extensions/events/overview) through push and polling on the same local `/mcp` endpoint. Reconnect your client after upgrading. In an eligible local, interactive [Claude Code session](https://code.claude.com/docs/en/mcp#subscribe-to-events-from-an-mcp-server) with version 2.1.345 or later, enable MCP Events and turn off Code Mode when launching.

```sh
CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0 claude
```

Ask Claude to subscribe and approve the subscription prompt. Replace `aleph` with your project slug.

> Subscribe to Nagare’s `card.ready` event for project `aleph` with actor `owner`. When a card becomes actionable, use `get_card` to check its current state and tell me what’s ready.

Use `/tasks` to check that the MCP monitor is running or to stop it. A new subscription watches future changes. Check the Ready column for work that was already waiting. Exiting the session ends the monitor.

Choose `board.changed` for all recorded activity. See [event topics, filters and replay](docs/workflow.md#agent-subscriptions). The client controls when subscriptions run and whether they can wake an agent. Nagare sends no outbound webhooks.

If your client lacks [MCP Events support](https://modelcontextprotocol.io/extensions/client-matrix), poll [`list_activity` with a saved cursor](docs/workflow.md#browse-the-project). Local applications can also listen with a project token at `GET /api/v1/events`. This Server-Sent Events stream can combine notifications and has no replay. Fetch changes after connecting, on each notification and after reconnecting.

## Development

- `make check-fast` runs the agent launcher, Blood, gateway, and UI static, type, and unit checks inside containers without starting Compose.
- `make check` runs those same checks, then exercises the API contract, MCP, browser workflows, persistence, database outage recovery, and a populated database upgrade in an isolated Compose project.
- `make logs` shows the local stack logs.
- The [OpenAPI contract](openapi/nagare.yaml) describes the HTTP interface. See the [workflow notes](docs/workflow.md) for pilot boundaries and live updates.

Merge via a pull request against `master`. GitHub requires the Quality gate job named `check` to pass with the pull request up to date before merging.

`make check` normally lets Docker choose the isolated stack's network subnets. If those address pools are exhausted, choose two unused subnets and set `NAGARE_CHECK_LOCAL_SUBNET` and `NAGARE_CHECK_PRIVATE_SUBNET` together.

```sh
NAGARE_CHECK_LOCAL_SUBNET=10.221.90.0/28 \
NAGARE_CHECK_PRIVATE_SUBNET=10.221.90.16/28 \
make check
```

Replace the example subnets with ranges that are free on your machine. Both variables need a non-empty value to enable the override.

The [Security scans workflow](.github/workflows/security.yml) runs a redacted Git history scan on pull requests and pushes to `master`. Weekly and manual runs audit the production dependencies in the web and gateway npm lockfiles and scan the API, gateway, and PostgreSQL runtime images. The advisory jobs report known findings and fail on high or critical severity. The Blood package lock records upstream commits and content hashes.

Blood is pinned to 0.0.28 in the [workspace](server/workspace.blood) and [Dockerfile](Dockerfile). The Docker build verifies the checksum of the [MIT-licensed installer](docker/blood/LICENSE) originally vendored from Aleph for Blood 0.0.23. The installer also verifies the Linux compiler archive against the [digests committed in Nagare](docker/blood/compiler.sha256) before it unpacks or executes it. Nagare uses Blood’s built-in `crypto.Unaudited` and `tls.Unaudited` providers for local PostgreSQL connections. [Blood warns against production use](https://github.com/anomalyco/blood/releases/tag/v0.0.28) of these providers.

For upgrades, review the release migrations and verify each Linux compiler archive against the release's published SHA-256 digest. Update the version in the workspace and Dockerfile and record the two verified digests, then run `blood pkg update` in the toolchain container to refresh `server/package.lock` and run `make check`.

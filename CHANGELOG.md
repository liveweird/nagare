# Changelog

## 0.4.0 (2026-12-28)

### Added

- Archive and restore individual cards from the board or MCP. Archiving preserves the card’s workflow status and requires any open attention request to be resolved.
- Mark a prerequisite as advisory to keep the relationship visible without blocking workflow transitions.
- Download a complete project JSON export with active and archived cards, lane order, comments, attention history, and activity.
- Assign an immutable external ID when creating or importing a card. Find it by exact match within its project.
- Import structured JSON with descriptions, tags, workflow statuses, archived and completed cards, nested checklists, parent links, and prerequisites. An import recreates cards and relationships from an export. The export also retains project history for reference.

### Upgrading from 0.3.0

Back up the database, then run `make up` from the new checkout to apply the forward migration. Reconnect MCP clients to discover the new tools.

## 0.3.0 (2026-12-28)

### Added

- Link prerequisites, parents, and subtasks from the browser or MCP. Kanban cards show what they are waiting on, where they belong, and how many subtasks or dependents they have. Card details link to related work.
- Add a checklist to a card and manage its items from the browser or MCP. Kanban cards show how many items are checked.
- Upload a Markdown or plain-text backlog in the browser. Scoped agents can preview and confirm the same bulk import through MCP. Each batch adds up to 50 cards.

### Changed

- Cards can move into In Progress, Releasing, or Done once their prerequisites are Done.
- Splitting a card automatically links the new cards as subtasks of the original.

### Upgrading from 0.2.0

Back up the database, then run `make up` from the new checkout to apply the forward migration for card relationships and checklists. Reconnect MCP clients to discover the new tools.

## 0.2.0 (2026-12-28)

### Added

- Create and revoke project-scoped agent tokens from the board. Use separate tokens for agents working on different projects.
- Rename, move, reorder, merge, and split cards. Reorder lanes, combine them, or split selected cards into a new lane.
- Browse project overviews, search cards, and see recent changes from the board and MCP.
- Choose System, Light, or Dark appearance and keep the preference across reloads.

### Changed

- Agents can move accepted work between workflow statuses through MCP. The owner accepts new ideas and resolves feedback requests.
- The Codex CLI setup uses `codex --no-daemon` so each terminal can supply its own project token.

### Upgrading from 0.1.0

Back up the database, then run `make up` from the new checkout. Nagare applies forward migrations for project tokens and lane order on the existing PostgreSQL volume. Reconnect MCP clients to discover the new tools.

## 0.1.0 (2026-12-28)

### Added

- Run a local Kanban board shared by the browser and project-scoped coding agents through MCP.
- Let agents pick up Ready work, leave actionable questions, and read the owner's answers in later sessions.
- Receive live updates in open tabs and recover missed changes on reconnect.
- Record descriptions, tags, and ordinary comments. Comments stay separate from the Needs you inbox.
- Archive and restore completed cards while preserving their work history and saved rank.
- Preview a Markdown backlog before importing all approved cards into New. Repeated confirmations return the original receipt.

### Upgrading an existing pilot board

Back up the database before running `make up` with the release. Nagare applies forward migrations to the existing PostgreSQL volume.

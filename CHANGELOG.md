# Changelog

## 0.18.0 (2027-01-01)

- **Search → Card ID** finds an exact card ID. Enter it with or without the leading `#`.
- **Search → More filters → Not changed in the last** finds cards last updated before your chosen window. Use minutes, hours, or days alongside the other filters.
- **Status history** uses the configured column color for each visit, including the current status.
- **More → Group by lane** has a lane icon aligned with the other actions.

### Upgrading from 0.17.0

Run `make up` to rebuild the local stack and `make open` to sign in. The database schema is unchanged.

## 0.17.0 (2027-01-01)

### Board

- **Search** and **Add card** stay easy to reach on narrow boards. **More filters** opens the advanced criteria. Clear active filters from the match summary after closing Search.
- **More** groups board settings, project tools, archive, and import and export. The pile **Collapse** button uses smaller type and keeps its keyboard and touch target.
- The visible board still receives full snapshots. Background projects use smaller attention summaries, and changes from a local edit and its live notification share a read when possible. Move and reorder share rank placement.

### Agent activity and gateway

- Match the managed credential ID in **More → Project tools → Changes** with **Owner → Agent tokens**. Revoked credentials retain their attribution. Older events retain the actor role.
- Gateway requests have a 15-second upstream deadline and cancel on disconnect. Board and MCP event streams share an eight-stream limit per credential.

### Checks and recovery

- HTTP and MCP behavior is checked against OpenAPI. `make check-fast` runs the containerized compiler, unit, and build checks. The full gate also upgrades a populated database.
- Pull requests run redacted secret scans. Scheduled checks audit runtime packages and images. Compiler archives are verified against committed digests.
- The [database recovery guide](docs/recovery.md) covers backups, rehearsal restores, and rollback.

### Upgrading from 0.16.1

Take a verified database backup, then run `make up` and `make open`. Nagare applies the attribution migration on startup.

## 0.16.1 (2027-01-01)

### Fixed

- A board shows loading and retry states while waiting for its first snapshot. Failed refreshes keep the last loaded cards visible.
- Narrow boards open to a populated status when Ready is empty. Lane counts reflect the selected status, and focused lane links stay visible beneath the sticky header.
- The mobile navigation drawer keeps focus within the navigation, closes on Escape or a backdrop click, and returns focus to its trigger.
- The backend status indicator reflects PostgreSQL readiness and recovers after the database restarts.

### Checks

- GitHub requires the Quality gate before merging to `master`. The isolated stack ignores inherited credentials and checks launcher tests, browser behavior, and database outage recovery.

### Upgrading from 0.16.0

Run `make up` to rebuild the local stack and `make open` to sign in again. This release adds no database migration.

## 0.16.0 (2026-12-31)

### Added

- **Recorded tokens** shows input, output, and overall usage for the task. Group the breakdown by model, agent client, or both, including for previously recorded runs.

### Changed

- **Move card** in the details header opens status and ordering controls on demand. Dragging a Feedback card to Ready still opens the move form so the owner can leave a note.
- Merge, Split, and Archive are header icon buttons in both pane sizes. Each opens a confirmation, and Archive puts initial focus on Cancel.
- Agents open attention requests. Owners can still comment, answer questions, and resolve older requests. The HTTP API returns 403 when an owner tries to create an attention request.

### Upgrading from 0.15.0

Run `make up` to rebuild the local stack and `make open` to sign in again. This release adds no database migration.

## 0.15.0 (2026-12-31)

### Added

- Open **Search → Tags** on the board and select one or more labels. A card matches when it has every selected tag. Tag filters combine with the other search criteria and stay active when you collapse Search.

### Upgrading from 0.14.0

Run `make up` to rebuild the local stack and `make open` to sign in again.

## 0.14.0 (2026-12-31)

### Added

- Open **Search** on the board to combine title, description, workflow statuses, lanes, a tag, flags, and a recent-change window. Collapse the panel to keep filters applied while you use the board.
- Mark a favourite with **Focus** in task details. Search can filter for Focus and for cards with a blocking attention request.

### Changed

- Manage lanes in a vertical list. Drag a lane or use the arrow buttons to reorder it. Check a lane and confirm to merge it, or check the cards to move into a new lane when splitting.
- A colored column gives its lane backgrounds a softer tint than its task cards.
- Open recent activity directly from the **Changes** tab in Project tools.

### Upgrading from 0.13.0

Back up the database, run `make up` to update the API and gateway together, and run `make open` to sign in again. The database migration adds the Focus flag, which starts off for existing cards.

## 0.13.0 (2026-12-31)

### Added

- **Expand card details** fills the browser window and keeps the task interactive. Use **Restore side pane** to return to the board with your draft intact. The close and restore controls stay visible as you scroll.

### Upgrading from 0.12.0

Run `make up` to rebuild the local stack, then `make open` to sign in again.

## 0.12.0 (2026-12-31)

### Added

- Open **Status history** in card details to see every recorded workflow visit on a shared timeline, including repeat visits and the elapsed time in the current status.
- Tracked agent runs show their activity and optional remaining-time estimate. **Agent activity → Recorded tokens** shows the task total and per-model counts once usage is reported.
- The Claude Code setup guide shows how to subscribe to scoped Ready notifications and check the monitor in `/tasks`. The MCP integration checks cover replaying a Ready notification after reconnecting.

### Upgrading from 0.11.0

Back up the database, run `make up` to update the API and gateway together, then run `make open`. Reconnect MCP clients after the upgrade. The database migration adds storage for agent runs. Existing cards begin showing totals as runs report usage.

## 0.11.0 (2026-12-31)

### Added

- Board cards show their Nagare ID in a small, tinted badge. The number matches the task’s link and stays readable in light and dark themes.

### Upgrading from 0.10.0

Run `make up` to rebuild the local stack and `make open` to sign in again.

## 0.10.0 (2026-12-31)

### Added

- Toggle **Group by lane** to switch between lane rows and a single rank-ordered stack per status.
- Open a lane by its name to get a bookmarkable single-lane view.
- Collapse individual card piles to keep the top card visible and see how many cards are hidden.
- Drag cards to change their rank within a status. In a grouped view, drag within a lane’s pile. Turn off grouping to reorder across the full column.

### Upgrading from 0.9.0

Run `make up` to rebuild the local stack and `make open` to sign in again.

## 0.9.0 (2026-12-31)

### Added

- Visible cards slide between status columns when the board receives an update. The board keeps its open card, focus, scroll position, and collapsed lanes. Nagare respects the browser’s reduced-motion setting.

### Upgrading from 0.8.0

Run `make up` to rebuild the local stack and `make open` to sign in again.

## 0.8.0 (2026-12-31)

### Added

- The status light beside **Owner** shows whether the backend is reachable, being checked, or unreachable. Hover or focus it to see the last successful check or a failure reason. The light updates when the connection recovers.

### Upgrading from 0.7.1

Run `make up` to rebuild the local stack and `make open` to sign in again.

## 0.7.1 (2026-12-31)

### Changed

- Updated the Blood compiler and backend packages from 0.0.23 to 0.0.28. The API now selects Blood’s built-in providers for PostgreSQL authentication and TLS explicitly. Existing connection settings and the database schema are unchanged.

### Upgrading from 0.7.0

Run `make up` to rebuild the local stack, then `make open` to start a fresh browser session.

## 0.7.0 (2026-12-29)

### Added

- Agents send finished work to **Feedback**. The owner can send it back to **Ready** with a note, approve **Release**, mark it **Done**, or archive it. Rework notes save with the status change.
- Drag cards between columns or use **Move card** in the details panel.
- Bookmark board and card URLs. Card details include **Copy link**.
- Set per-board column colors in **Project tools**. Cards pick up the tint of their current column.

### Changed

- **Releasing** is now **Release**. The API and MCP continue to use `releasing`. Agents can move cards into **Done** from **Release** after completing the project’s release procedure.
- Board actions have consistent labels and icons, and import and export are grouped together. Collapsed columns show vertical labels.
- Primary buttons have stronger dark-mode contrast. Task details keep keyboard focus inside the panel on narrow screens.

### Upgrading from 0.6.2

Back up the database, run `make up`, and then run `make open`. The migration moves legacy Releasing cards whose latest entry was by an agent or lacks approval history to Feedback for owner review. Cards last moved into Releasing by the owner stay in Release.

## 0.6.2 (2026-12-29)

### Changed

- The app logo and browser tab icon now use the Lift design, featuring a card moving across a board.

### Upgrading from 0.6.1

Run `make up`, then `make open` to start a fresh browser session.

## 0.6.1 (2026-12-29)

### Fixed

- `make open` finds the running local gateway even when the shell has empty Compose credential variables.

### Changed

- The in-app logo and browser favicon use the same standalone SVG. The in-app logo follows the selected theme.

### Upgrading from 0.6.0

Run `make up`, then `make open` to start a fresh browser session.

## 0.6.0 (2026-12-29)

### Added

- Run `make open` on the machine running Nagare to sign in as the owner without pasting a token. The launcher opens the local board in your desktop browser on macOS or Linux.
- Refresh or reopen the board in the same browser profile to continue your session. Sessions last up to eight hours. Use **Disconnect** to sign out.

### Upgrading from 0.5.1

Run `make up`, then `make open` to start a local browser session.

## 0.5.1 (2026-12-29)

### Fixed

- Task descriptions render Markdown in the details panel, including headings, lists, links, tables, and code blocks. Use **Edit details** to edit the Markdown source.

### Upgrading from 0.5.0

Run `make up` and reload open browser tabs.

## 0.5.0 (2026-12-29)

### Added

- Subscribe to project activity with MCP Events push or polling. Watch all changes, actionable Ready cards, status changes, unblocked cards, resolved questions or comments. Filter by card or actor and resume after reconnecting.
- Read committed project changes in order through `GET /api/v1/projects/{project}/changes`. The feed excludes user-authored text.
- Enable **Relationship lines** to trace blocking, advisory and parent links across visible cards. Open a card to highlight its connections. The browser remembers the setting, which starts off.

### Changed

- Card details group status, position, blockers and checklist progress. Use **Link card** to choose a relationship and see how it affects progress.
- The new card form adapts to narrow screens and explains external ID requirements before submission.

### Upgrading from 0.4.0

Back up the database, run `make up`, reload open browser tabs and reconnect MCP clients. No database migration is needed. New readiness and unblocking events are recorded from this release onward. MCP Events requires a compatible push or polling client. Outbound webhooks are unavailable.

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

# Nagare workflow

Nagare tracks work across projects without depending on an active agent session. Each project has one board. A column is a workflow status, a lane is a project-specific topic, and the order within a status is its priority across lanes.

The statuses are New, Accepted, Ready, In Progress, On Hold, Feedback, Release, and Done. On Hold is an intentional pause. The owner manages WIP using visible counts.

## Browser sign-in

`make open` gets a one-time sign-in ticket through a socket private to the gateway container. The ticket expires after one minute. The browser exchanges it on the configured loopback origin for an HttpOnly session cookie paired with an origin-scoped browser proof. The gateway maps valid browser sessions to the owner credential when calling Blood.

The session lasts up to eight hours and survives reloads in the same browser profile. Disconnecting revokes the session. Restarting the gateway clears sessions. The browser also supports manual owner-token sign-in for the current tab.

## Agent access

The owner can create, list, and revoke named agent tokens on each project board. A managed token has one project scope for its entire lifetime and has the usual agent permissions in that project. The token is shown only when created. Its digest, label, and lifecycle timestamps are persisted. Revocation blocks subsequent authentication and leaves a record in the project’s token list.

The original credential configured in `.env` remains scoped by `NAGARE_AGENT_PROJECT`. Restoring a database backup restores the managed tokens’ state at the time of the backup. Review restored credentials and revoke any that should no longer work.

For activity recorded with a managed credential, the owner can match the token ID in **Changes**, under the board's project tools, to the ID beside the label in **Agent tokens**. Revoked credentials retain their IDs for attribution. Older events and activity from the original configured credential display the actor role.

## Card details

Owners and agents can edit a card’s title, lane, description, and tags in an accessible project. Descriptions are stored as text and rendered as Markdown in the browser’s details panel. Tags are ordered labels. Supply the current card version and the fields to change. Details edits preserve rank, status age, and attention history.

The owner can toggle **Focus** from card details. The star on the board marks favourites without changing rank or status. Focus is included in project exports and can be set when the owner imports structured cards.

**Status history** shows each recorded workflow visit in chronological order. Each bar shares the same time axis and uses the configured column color for that status. The duration appears next to the status. Returning to a status adds another row. The current row updates while the card is open.

## Relationships and checklists

Open a card’s Relationships section to set its parent, link an existing card as a subtask, or add a prerequisite. A card has at most one parent and can have several prerequisites. The links show card titles and statuses in both directions. Board cards show relationship counts and call out unfinished prerequisites. New relationships connect active cards in the same project, and each relationship type rejects cycles.

Blocking prerequisites must be Done before a card can move into In Progress, Release, or Done. Mark a prerequisite Advisory to keep the link visible without restricting transitions. An archived Done card still satisfies its prerequisite. Archiving an unfinished prerequisite leaves it unfinished.

An active card can have a checklist of up to 100 items. Structured import can initialize a nested checklist. Removing a parent checklist item promotes its descendants one level. Owners and agents can add, rename, check, uncheck, and remove items. Checklist progress appears on the board. A checklist and its parent or child links are independent of workflow status. MCP exposes the same data in `get_card` and `list_cards`, and accepts versioned changes through `update_card_relationships` and `update_card_checklist`.

## Status and feedback

Only the owner can change a New card’s status or move a card into Accepted from another status. Once work is Ready, agents use `start_card` to move it to In Progress. When implementation and its checks are complete, the agent moves the card to Feedback and can leave a comment describing what changed and how it was verified.

Only the owner can move a card out of Feedback. Return it to Ready for fixes and add a comment with the requested changes. The owner can attach that comment to the move itself or add it separately beforehand. Move the card to Release to approve the release procedure, or directly to Done when a release is unnecessary.

Release uses the existing API and MCP value `releasing`. After the owner approves, the agent follows the project’s release procedure and verifies its required CI checks, version tag, published release, and deployment. The agent can move the card to Done from Release once those steps succeed. If a release step fails, the agent leaves the card in Release and records the blocker.

During the upgrade, cards last placed in Release by the owner keep their status. Other cards in the old Releasing status return to Feedback for review, with their history intact.

While a blocking attention request is open, only the owner can change the card’s status. Nonblocking questions stay attached during moves. Both owners and agents can reorder cards within their current status.

## Card and lane workflows

To merge two cards, choose the card to keep and resolve any open question on the source first. If an active card has an unfinished blocking prerequisite on the source, complete the source or change the prerequisite before merging. The destination keeps its workflow position. Nagare combines the descriptions and tags unless you supply replacements. The source goes to Archive with its status, discussion, answers, relationships, and checklist. Only the owner can merge a source card in Feedback or restore a card archived in Feedback.

Splitting keeps the original card and creates the smaller tasks in New. Children use the original lane by default. You can supply a remaining description for the original. Card operations use the current versions and apply together, so retrying with stale versions returns a conflict.

Lane order is saved per project. A merge moves all active cards from one lane to another. A split moves an explicit set of cards into a new lane beside the source. These operations preserve card status, rank, and history. Reload the current lane layout and its revision when a lane operation reports a conflict.

## Browse the project

Open **Search** on the board to filter active cards by title or card ID. **Card ID** matches the exact number shown on the card, with or without the leading `#`. Open **More filters** for description, status, lane, tags, flags, and change history. For updates within a time window, use **Changed in the last**. For cards whose last update is older than that window, use **Not changed in the last**. Both accept minutes, hours, or days. A card must satisfy every populated criterion, including all selected tags and flags. Within status or lane, any selected option matches. Collapsing Search keeps the filters applied. **Clear filters** is available beside the match count and inside Search.

The app-wide **Requires attention** flag matches an open blocking attention request. **Focus** matches a card marked by the owner. A card can have both flags.

**More → Project tools** opens the overview, changes, lane controls, and column colors. The search API and MCP tool provide paginated literal text search for programmatic callers.

Changes lists recorded card and lane activity. The owner can open archived cards from the feed. Agents see a brief record when a card leaves the active board. To poll through MCP, use the saved event ID as `after` and follow `nextBefore` for the older pages. Save the first page’s `latestEventId` after reading all pages in that poll.

## Attention and activity

Only agents can open an attention request. An agent uses a blocking request when it needs an owner decision to continue. It can ask a nonblocking question while work proceeds. Both appear in the card’s current column and in **Needs you**. A card can have one open request at a time.

The owner uses **Comments** for notes and instructions and answers requests from **Needs you** or task details. The answer remains available for the next agent. Owners can still answer requests they opened in earlier releases.

Show a labeled indication for an open question, an explicit blocker, and a recent change. A status age measures elapsed time since the last status transition. Reordering or answering a question does not restart status age.

## Agent runs

When starting work on a card, a client can create an explicit run using `report_card_run` over MCP or `POST /api/v1/projects/{project}/cards/{id}/runs`. Use a new random run ID for each invocation and increasing sequence numbers for snapshots. Include the client, the run state (`active`, `idle`, or `finished`), its cumulative measured usage by model, and either a remaining-time range in minutes or null. Use an empty usage array until measurements are available and a null model for counts the client can’t attribute. Input totals include any reported cached input. Output totals include any reported reasoning tokens.

Send periodic reports while a run is active, including during long-running tools. Nagare marks active and idle reports as stale after two minutes without an update. A finished report closes the run. Retry the latest snapshot with its original sequence. Usage shown on the card is the sum of the latest snapshots for its runs, so a heartbeat or retry does not add usage.

The board shows an activity label and elapsed run time on tracked cards in In Progress or Release. In card details, **Agent activity** shows the latest run. **Recorded tokens** shows the task-wide input, output, and combined totals. Group the breakdown by model, agent client, or both. Nagare reports when there are no measurements to total. A client can submit a final snapshot after moving a card to Feedback or Done. Archived cards are read-only. Run reports are saved in the database and omitted from project import and export.

## Comments

Owners and agents can add plain-text comments to cards in accessible projects. Each comment records the author role and time. Comments are counted separately from attention requests and do not enter Needs you. Adding a comment records recent activity and leaves the card version and status age intact.

## Archive

Use **Archive card** when you decide to abandon a card in Feedback. Resolve any open attention request first. Only the owner can archive or restore cards in Feedback. Scoped agents can read the archive via `list_archived_cards` and can use `archive_card` and `restore_card` for the other statuses in their projects. Archived cards are read-only and retain their details, comments, and prior answer. Restoring a card returns it to its saved rank in its original status and shifts other active cards when that position is occupied.

## External IDs

Provide an optional `externalId` when creating or importing a card, such as `github:example/repo#42`. It is case-sensitive, unique across active and archived cards in that project, and retains its exact value for the card’s lifetime. To find a card by its exact external ID over HTTP, send `GET /api/v1/projects/{project}/cards/by-external-id?externalId={externalId}`. The response can be an active or archived card. MCP callers can use `get_card_by_external_id` with the `project` and `externalId` fields to find either an active or archived card.

## Project export and structured import

Use **Export JSON** on a project board or `export_project` over MCP to get a versioned project snapshot for portability and reference. It includes lane order, active and archived cards, timestamps, relationships, checklists, comments, attention history, and project activity. Use the [PostgreSQL backup and recovery runbook](recovery.md) to recover the full instance, including managed credential state and recorded agent runs.

Use **Import JSON** on a board to preview and import a document with a `cards` array. Use `import_structured_cards` over MCP. Each card needs a unique document-local `ref` and a `title`. Use `parentRef` and `prerequisites: [{ "ref": "another-card", "blocking": false }]` to link cards in the same batch, including references to later entries. Prerequisites default to blocking. Supply a workflow `status`, or use `completed: true` to initialize historical work as Done. Initializing a card in Release requires the owner. Later transitions follow the regular workflow.

Import supports descriptions, tags, lanes, external IDs, archived cards, and checklists with checked values and nesting. Browser and MCP input also accept checklist items with `children`. The HTTP format uses a flat array in preorder with a `depth` for each item. Batches are atomic and accept up to 500 cards, 5,000 prerequisite links, and 100 checklist items per card within a 1 MiB card request. For larger MCP batches, pass the JSON as `source` to avoid the tool’s structured argument limit. A retry with the same request ID and card data returns the original receipt.

Import recreates cards and relationships from an export’s `cards` array with new card IDs, timestamps, and activity. The exported comments, attention history, and project activity remain available for reference in the JSON file. Large exports can exceed the batch limits. Every parent and prerequisite reference must resolve within its import batch.

## Markdown import

In the browser, open **Import Markdown** and paste a backlog or choose a Markdown or plain-text file. Unordered bullets and unchecked tasks become New cards. Headings set the lane, with General as the default. The preview identifies completed tasks, non-task lines, and duplicates without adding cards. An active card with the same title and lane blocks a duplicate, even if it is Done. Archived cards do not block import.

Owners and agents can import into their accessible projects. Through MCP, use `preview_markdown_import` to review the candidates and then `import_markdown` with the original source, exact candidate list, and a request ID. Confirming adds the reviewed cards together in source order. If another board change affects the candidate list, review a fresh preview before confirming again. A retry of the same confirmed request returns its original receipt.

## Agent subscriptions

With a project token, use `events/list` to discover topics, then `events/stream` for push or `events/poll` for polling. Use the MCP 2026-07-28 protocol with the `io.modelcontextprotocol/events` extension. Each subscription needs a project slug. Include a string `cardId` to follow one card or `actor` to select `owner` or `agent` writes. For example, these parameters watch owner comments on one card.

```json
{ "name": "comment.added", "arguments": { "project": "aleph", "cardId": "42", "actor": "owner" } }
```

| Topic | What triggers it |
| --- | --- |
| `board.changed` | Each recorded card or lane activity, including reorders. One write may produce multiple events. |
| `card.status_changed` | A move to a different workflow status. |
| `card.ready` | An active Ready card becomes actionable, including on import, restore or removal of its last blocker. |
| `card.unblocked` | An active card loses its last blocking question or unfinished blocking prerequisite, regardless of status. |
| `attention.resolved` | The owner answers a blocking or nonblocking question. |
| `comment.added` | A new comment is recorded. |

Omitting the cursor starts at the current end of the project log. To include existing work, establish the cursor first and read the current board. Save the returned cursor after processing each batch, including empty filtered pages. Drain `hasMore` before waiting. For push, `notifications/events/active` confirms the stream is running and provides the initial cursor. Save subsequent cursors from event and heartbeat notifications as you consume them. Resume with the same project, topic and filters, and deduplicate by event ID on retries. Access is checked on each read, including while a push subscription is idle.

The gateway allows eight concurrent event streams per credential across board events and MCP push. An idle MCP push stream checks the project log once per second. Close streams you no longer need. If the gateway returns HTTP 429, wait for the `Retry-After` delay and retry with your saved cursor when a slot is free. Polling and ordinary tools remain available.

Events contain identifiers, actor role, activity kind, time and available status information. Use `get_card` or `list_comments` to read current content. Check the latest card version before calling `start_card`. Watch `card.status_changed` for owner moves to `releasing` and recheck the card before starting a release. The Feedback-to-Ready notification also works through `card.ready`. Read the owner’s latest comments before starting the fixes.

HTTP clients can read the same underlying records in project order at `GET /api/v1/projects/{project}/changes`. Omit `after` to get an empty page with the current cursor, pass `after=0` for retained history, or pass the previous HTTP cursor as `after` to continue. Pages contain up to 50 records. Keep these numeric cursors separate from MCP subscription cursors. Readiness and unblocking records begin with version 0.5.0.

## Live board

The browser opens one authenticated Server-Sent Events stream through the gateway. The gateway checks project access with the Blood service and sends change notifications after Blood confirms a write. Browser and agent writes use the existing HTTP and MCP interfaces. The browser fetches current data from the JSON API when a notification arrives.

Browser sessions and direct owner-token requests share the owner credential's event-stream quota. Ordinary API relays and MCP backend requests have a 15-second upstream deadline, including the response body. The gateway stops waiting when the client disconnects. Health and event authorization use shorter deadlines. A timed-out write may already have committed. Verify the current state before retrying and reuse the original request ID when the operation supports it.

On connect, reconnect, visibility changes, and every 30 seconds in a visible tab, Nagare refreshes the project list, full snapshots for the open board or archive, and attention counts for background projects. **Needs you** loads all accessible boards to show the actual questions and blockers. Live notifications update the affected project. The browser combines nearby refreshes, allows one request per snapshot at a time, and follows a request with another read when a later notification arrives during it.

Board snapshots reconcile by card ID and version. A fresh snapshot can change a sibling card's rank without incrementing its version. The board keeps its selection, collapsed lanes, and scroll container during updates.

## Local rollout checks

Nagare used its own development backlog for the 0.1.0 pilot. Fresh Codex and Claude Code sessions both read a shared card comment through MCP. Chromium checks covered a 56-card board with four lanes and the details panel open, up to 250% zoom. They also covered keyboard card moves and focus during Markdown import. Restoring the pre-upgrade backup into an isolated PostgreSQL instance recovered the existing cards, a saved attention answer, and the pilot comment.

When checking a rollout, use an existing backlog and try the handoff in two agent clients. Check the dense board at laptop width and browser zoom with realistic titles, multiple lanes, and the details panel open.

# Nagare workflow

Nagare tracks work across projects without depending on an active agent session. Each project has one board. A column is a workflow status, a lane is a project-specific topic, and the order within a status is its priority across lanes.

The pilot statuses are New, Accepted, Ready, In Progress, On Hold, Releasing, and Done. On Hold is an intentional pause. The owner manages WIP using visible counts. The first handoff lets an agent register work in New and pick up a Ready card. The owner can move and reorder cards.

## Attention and activity

An attention request records a question or issue and can mark the card as blocked. It appears on the card's current column and in Needs you. The owner resolves it by recording an answer, which remains available for the next agent. The pilot allows one open request per card.

Show a labeled indication for an open question, an explicit blocker, and a recent change. A status age measures elapsed time since the last status transition. Reordering or answering a question does not restart status age. Active agent work time would require session instrumentation. Ordinary comments should count separately from actionable attention requests when comments are added.

## Live board

The pilot uses refreshes to see changes. Add live streaming after the handoff is proven. The browser only needs change notifications, so try Server-Sent Events through the gateway. Keep writes on the existing HTTP and MCP tools. Publish only committed, authorized project changes. On reconnect, refetch the board to recover any missed changes and reconcile updates by card ID and version. Keep selection, lane collapse, and scroll position stable when cards move.

## Before broad rollout

Prove the handoff in two real agent clients. Pilot the board with one existing backlog. Add ordinary comments, card descriptions and tags, archival, and a previewable Markdown import. Check the dense board in a laptop window and at browser zoom with realistic titles, multiple lanes, and the details panel open.

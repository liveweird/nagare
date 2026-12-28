# Changelog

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

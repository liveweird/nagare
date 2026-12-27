# Working on Nagare

Nagare is a local Kanban board shared by the owner through a browser and by coding agents through MCP. Read [workflow notes](docs/workflow.md) and [the OpenAPI contract](openapi/nagare.yaml) before changing workflow or API behavior.

- The Blood service owns persistence, authorization, workflow, and rank. The TypeScript MCP gateway calls the same HTTP interface as the browser.
- Keep the Blood and Node toolchains, dependency installations, database, and checks inside containers. Use `make check` to verify changes in an isolated stack.
- Preserve the compact board layout and keyboard alternatives for card moves. Check crowded lanes and the open details panel at laptop width.
- Keep local tokens out of commits, test artifacts, and logs. The published local port binds to 127.0.0.1.
- The default branch is `master`.

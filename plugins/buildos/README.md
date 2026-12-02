<!-- plugins/buildos/README.md -->

# BuildOS plugin

One plugin directory, two plugin systems. It connects an agent to the remote BuildOS MCP
connector at `https://build-os.com/mcp/buildos` and ships a skill that teaches the agent how
to work inside a BuildOS workspace.

| Client      | Manifest                     | Transport                                        |
| ----------- | ---------------------------- | ------------------------------------------------ |
| Claude Code | `.claude-plugin/plugin.json` | inline `mcpServers` → remote HTTP MCP with OAuth |
| Codex       | `.codex-plugin/plugin.json`  | `.app.json` → the BuildOS ChatGPT app (Apps SDK) |
| Both        | `skills/buildos-context/`    | Skill loaded by either plugin system             |

Keep the Claude Code MCP server inline in its manifest. Do not add a root `.mcp.json`: Codex
loads one automatically, and its cloud threads cannot complete OAuth for a direct server, so
BuildOS shows up there as "MCP server failed to start" beside the working app (tasker 116).

## Claude Code

```bash
claude plugin marketplace add https://github.com/Wolverine971/buildos-platform.git --sparse .claude-plugin plugins/buildos
claude plugin install buildos@buildos
```

Start Claude Code (or run `/reload-plugins` in an open session). In `/mcp`, select
`plugin:buildos:buildos` and authenticate with the BuildOS account that joined the project.
If a manually configured server takes precedence, check the active entry with `claude mcp list`.
[Claude Code terminal guide](https://build-os.com/integrations/claude-code)

## Codex

The Codex plugin loads the bundled skill and uses the published BuildOS app for OAuth.
Register this repository as a marketplace and enable the plugin.

```bash
codex plugin marketplace add Wolverine971/buildos-platform --sparse .agents/plugins --sparse plugins/buildos
codex plugin add buildos@buildos
```

The linked app offers search and fetch. For edits, add a direct MCP connection in your local terminal:

```bash
codex mcp add buildos-actions --url https://build-os.com/mcp/buildos
```

Sign in as the collaborator, approve **Read and write**, select the shared project and open a new
Codex session. [Codex terminal guide](https://build-os.com/integrations/codex#intent=write)

## Verify a shared project

Open the project in BuildOS and choose **Share → Connect my agent**. Copy its access check into the
terminal where you will work. To confirm you can add a task, the same BuildOS server must return
`ready` and `can_write: true` for that project and offer `create_onto_task`. The check leaves
the project untouched. For a document, verify `create_onto_document` instead.

## ChatGPT

Connect the BuildOS app in ChatGPT. ChatGPT receives its instructions and tool schemas from
the remote connector. The read-only data profile offers `search` and `fetch`. A general
connection exposes tools according to its grants.

## Headless / personal use

If you would rather not go through OAuth on your own machine, point the client at the
stdio bridge launcher instead; it reads your agent key from the macOS Keychain:

```bash
pnpm --filter @buildos/mcp-server build
security add-generic-password -a "$USER" -s buildos-agent-token -w 'boca_...'
claude mcp add --scope user --transport stdio buildos -- \
  /abs/path/to/buildos-platform/packages/buildos-mcp-server/bin/buildos-mcp-bridge.sh
```

See `packages/buildos-mcp-server/README.md` for the bridge itself.

# Codex Trace Lite

A zero-dependency, read-only web viewer for local Codex JSONL sessions.

The parsed view includes turns, nested tool calls, structured web-search results, and a collapsed
initial-metadata section for session instructions and injected context.
Turns start collapsed with a one-line user-message preview for quick navigation.

Use the sidebar refresh button to discover new sessions without reloading the current trace.
`Ctrl+F` (or `Cmd+F`) searches within the open trace, expands matching sections, and supports
Enter/Shift+Enter navigation.

Requirements: Node.js 20 or newer. No `npm install`, Rust, Tauri, WebKit, or Docker.

```bash
node lite/server.mjs
```

Then open `http://127.0.0.1:11425`.

Options:

```bash
node lite/server.mjs --port 8080
node lite/server.mjs --sessions-dir /path/to/.codex/sessions
```

The server binds only to `127.0.0.1`, accepts only `GET` requests, confines file access to the
configured sessions directory, and requires a random per-launch token for API requests.

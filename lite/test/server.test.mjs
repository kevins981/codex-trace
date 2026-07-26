import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  createServer,
  listSessions,
  resolveSessionPath,
} from "../server-lib.mjs"

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "codex-trace-lite-"))
  const day = join(root, "2026", "07", "25")
  await mkdir(day, { recursive: true })
  const session = join(day, "rollout-test.jsonl")
  await writeFile(
    session,
    [
      JSON.stringify({
        type: "session_meta",
        payload: { id: "abc", cwd: "/project" },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: { type: "user_message", message: "Inspect this" },
      }),
    ].join("\n"),
  )
  return { root, session }
}

test("listSessions returns safe relative ids and previews", async () => {
  const { root } = await fixture()
  const sessions = await listSessions(root)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].id, "2026/07/25/rollout-test.jsonl")
  assert.equal(sessions[0].sessionId, "abc")
  assert.equal(sessions[0].preview, "Inspect this")
})

test("resolveSessionPath rejects traversal", async () => {
  const { root } = await fixture()
  await assert.rejects(
    () => resolveSessionPath(root, "../../etc/passwd"),
    /escapes/,
  )
})

test("HTTP API requires its per-launch token", async (context) => {
  const { root } = await fixture()
  const server = createServer({ sessionsDirectory: root, token: "secret" })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  context.after(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address()

  const denied = await fetch(`http://127.0.0.1:${port}/api/sessions`)
  assert.equal(denied.status, 403)

  const allowed = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
    headers: { "X-Codex-Trace-Token": "secret" },
  })
  assert.equal(allowed.status, 200)
  assert.equal((await allowed.json()).sessions.length, 1)
})

test("viewer includes the sidebar session refresh control", async (context) => {
  const { root } = await fixture()
  const server = createServer({ sessionsDirectory: root, token: "secret" })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  context.after(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address()

  const response = await fetch(`http://127.0.0.1:${port}/`)
  const html = await response.text()
  assert.equal(response.status, 200)
  assert.match(html, /id="refresh-sessions"/)
  assert.match(html, /aria-label="Refresh sessions"/)

  const searchModule = await fetch(`http://127.0.0.1:${port}/search.js`)
  assert.equal(searchModule.status, 200)
  assert.match(await searchModule.text(), /findOccurrences/)

  const displayModule = await fetch(`http://127.0.0.1:${port}/display.js`)
  assert.equal(displayModule.status, 200)
  assert.match(await displayModule.text(), /turnSnippet/)
})

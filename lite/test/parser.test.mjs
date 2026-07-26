import assert from "node:assert/strict"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { consumeEntry, parseSession } from "../parser.mjs"

test("consumeEntry builds a turn and correlates tool output", () => {
  const state = {
    meta: {},
    turns: [],
    current: null,
    tools: new Map(),
    lineNumber: 1,
    modernTurns: false,
    activeToolCallId: null,
  }
  const entries = [
    {
      timestamp: "t0",
      type: "event_msg",
      payload: { type: "task_started", turn_id: "1" },
    },
    {
      timestamp: "t0",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "setup" }],
      },
    },
    {
      timestamp: "t1",
      type: "event_msg",
      payload: { type: "user_message", message: "Hello" },
    },
    {
      timestamp: "t2",
      type: "response_item",
      payload: {
        type: "function_call",
        call_id: "c1",
        name: "exec",
        arguments: '{"cmd":"pwd"}',
      },
    },
    {
      timestamp: "t2",
      type: "event_msg",
      payload: {
        type: "web_search_end",
        call_id: "exec-search-1",
        query: "example query",
        action: { type: "search", queries: ["example query"] },
        results: [
          {
            type: "text_result",
            title: "Example",
            url: "https://example.com",
            snippet: "Example result",
          },
        ],
      },
    },
    {
      timestamp: "t3",
      type: "response_item",
      payload: { type: "function_call_output", call_id: "c1", output: "/tmp" },
    },
    {
      timestamp: "t4",
      type: "event_msg",
      payload: {
        type: "agent_message",
        phase: "final_answer",
        message: "Done",
      },
    },
    { timestamp: "t5", type: "event_msg", payload: { type: "task_complete" } },
  ]
  for (const entry of entries) consumeEntry(state, entry)

  assert.equal(state.turns.length, 1)
  assert.equal(state.turns[0].user, "Hello")
  assert.deepEqual(state.turns[0].tools[0].input, { cmd: "pwd" })
  assert.equal(state.turns[0].tools[0].output, "/tmp")
  assert.equal(state.turns[0].tools[0].children.length, 1)
  assert.equal(state.turns[0].tools[0].children[0].kind, "web_search")
  assert.equal(state.turns[0].tools[0].children[0].input.query, "example query")
  assert.equal(state.turns[0].tools[0].children[0].output[0].title, "Example")
  assert.equal(state.turns[0].messages[0].text, "Done")
  assert.equal(state.turns[0].status, "complete")
})

test("legacy response-item user messages delimit turns", () => {
  const state = {
    meta: {},
    turns: [],
    current: null,
    tools: new Map(),
    lineNumber: 1,
    modernTurns: false,
    activeToolCallId: null,
  }
  consumeEntry(state, {
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ text: "First" }] },
  })
  consumeEntry(state, {
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ text: "Second" }] },
  })

  assert.deepEqual(
    state.turns.map((turn) => turn.user),
    ["First", "Second"],
  )
})

test("standalone web-search completion is preserved as a top-level tool", () => {
  const state = {
    meta: {},
    turns: [],
    current: null,
    tools: new Map(),
    lineNumber: 42,
    modernTurns: false,
    activeToolCallId: null,
  }
  consumeEntry(state, {
    type: "event_msg",
    payload: {
      type: "web_search_end",
      call_id: "search-1",
      query: "standalone query",
      action: { type: "search", queries: ["standalone query"] },
      results: [{ title: "Result" }],
    },
  })

  assert.equal(state.turns[0].tools.length, 1)
  assert.equal(state.turns[0].tools[0].kind, "web_search")
  assert.equal(state.turns[0].tools[0].output[0].title, "Result")
})

test("initial context captures prompt text structurally and excludes runtime details", () => {
  const state = {
    meta: {},
    turns: [],
    current: null,
    tools: new Map(),
    lineNumber: 1,
    modernTurns: false,
    activeToolCallId: null,
    initialContext: [],
    beforeFirstUser: true,
  }
  const entries = [
    {
      type: "session_meta",
      payload: {
        id: "session-1",
        cwd: "/workspace",
        base_instructions: { text: "Base instruction text" },
      },
    },
    { type: "event_msg", payload: { type: "task_started", turn_id: "turn-1" } },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "developer",
        content: [
          {
            type: "input_text",
            text: "<permissions instructions>Read only</permissions instructions>",
          },
        ],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "developer",
        content: [
          {
            type: "input_text",
            text: "<future_feature_rules>New Codex block</future_feature_rules>",
          },
          {
            type: "input_text",
            text: "Unlabelled coordination text",
          },
        ],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "# AGENTS.md instructions\nBe concise" },
        ],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: "<environment_context><cwd>/workspace</cwd></environment_context>",
          },
        ],
      },
    },
    {
      type: "world_state",
      payload: { state: { arbitrary_runtime_detail: "ignored" } },
    },
    {
      type: "turn_context",
      payload: { arbitrary_runtime_detail: "ignored" },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Actual question" }],
      },
    },
    {
      type: "event_msg",
      payload: { type: "user_message", message: "Actual question" },
    },
  ]
  for (const entry of entries) consumeEntry(state, entry)

  assert.ok(
    state.initialContext.some((item) => item.title === "Base instructions"),
  )
  assert.ok(
    state.initialContext.some(
      (item) => item.title === "Permissions instructions",
    ),
  )
  assert.ok(
    state.initialContext.some((item) => item.title === "Future feature rules"),
  )
  assert.ok(
    state.initialContext.some(
      (item) => item.title === "Developer instructions 2",
    ),
  )
  assert.ok(
    state.initialContext.some(
      (item) => item.title === "AGENTS.md instructions",
    ),
  )
  assert.ok(
    !state.initialContext.some((item) => item.title === "Session metadata"),
  )
  assert.ok(
    !state.initialContext.some((item) => item.title === "Task start details"),
  )
  assert.ok(
    !state.initialContext.some((item) => item.title === "Environment context"),
  )
  assert.ok(
    !state.initialContext.some((item) =>
      item.content.includes("runtime_detail"),
    ),
  )
  assert.ok(
    !state.initialContext.some((item) => item.content === "Actual question"),
  )
  for (const item of state.initialContext) {
    assert.equal(item.characters, item.content.length)
    assert.equal(item.estimatedTokens, Math.ceil(item.content.length / 4))
  }
  assert.equal(state.turns[0].user, "Actual question")
})

test("initial context deduplicates repeated prompt text and reports aggregate size", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-trace-lite-"))
  const path = join(directory, "rollout-context.jsonl")
  const repeated = "<rules>Repeat once</rules>"
  await writeFile(
    path,
    [
      JSON.stringify({
        type: "session_meta",
        payload: { id: "session-1", base_instructions: { text: "Base" } },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: repeated }],
        },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: repeated }],
        },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: { type: "user_message", message: "Question" },
      }),
    ].join("\n"),
  )

  const parsed = await parseSession(path)
  assert.deepEqual(
    parsed.initialContext.map((item) => item.content),
    ["Base", repeated],
  )
  const characters = "Base".length + repeated.length
  assert.deepEqual(parsed.initialContextSummary, {
    characters,
    estimatedTokens: Math.ceil(characters / 4),
  })
})

test("parseSession tolerates malformed lines", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-trace-lite-"))
  const path = join(directory, "rollout-test.jsonl")
  await writeFile(
    path,
    [
      JSON.stringify({
        type: "session_meta",
        payload: { id: "session-1", cwd: "/workspace" },
      }),
      "not json",
      JSON.stringify({
        type: "event_msg",
        payload: { type: "user_message", message: "Question" },
      }),
    ].join("\n"),
  )

  const parsed = await parseSession(path)
  assert.equal(parsed.meta.id, "session-1")
  assert.equal(parsed.invalidLines, 1)
  assert.equal(parsed.turns[0].user, "Question")
})

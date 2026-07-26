import { createReadStream } from "node:fs"
import { open } from "node:fs/promises"
import { createInterface } from "node:readline"

const PREVIEW_BYTES = 1024 * 1024
const MAX_PREVIEW_LINES = 300

function asText(value) {
  if (typeof value === "string") return value
  if (!Array.isArray(value)) return ""
  return value
    .map((part) => {
      if (typeof part === "string") return part
      if (!part || typeof part !== "object") return ""
      return part.text ?? part.input_text ?? part.output_text ?? ""
    })
    .filter(Boolean)
    .join("\n")
}

function parseArguments(value) {
  if (typeof value !== "string") return value ?? null
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function newTurn(timestamp, id = "") {
  return {
    id,
    timestamp: timestamp ?? "",
    status: "ongoing",
    user: "",
    messages: [],
    tools: [],
  }
}

function ensureTurn(state, entry) {
  if (!state.current) {
    state.current = newTurn(entry.timestamp)
    state.turns.push(state.current)
  }
  return state.current
}

function addMessage(turn, role, text, phase, timestamp) {
  if (!text) return
  const duplicate = turn.messages.some(
    (message) =>
      message.role === role && message.text === text && message.phase === phase,
  )
  if (!duplicate)
    turn.messages.push({ role, text, phase, timestamp: timestamp ?? "" })
}

function addInitialContext(state, title, content, role = null) {
  if (!content) return
  const text =
    typeof content === "string"
      ? content.trim()
      : JSON.stringify(content, null, 2)
  if (!text) return
  state.initialContext ??= []
  state.initialContextTexts ??= new Set()
  if (state.initialContextTexts.has(text)) return
  state.initialContextTexts.add(text)
  state.initialContext.push({
    title,
    content: text,
    role,
    characters: text.length,
    estimatedTokens: Math.ceil(text.length / 4),
  })
}

function humanizeLabel(value) {
  const words = value.replaceAll(/[_-]+/g, " ").replaceAll(/\s+/g, " ").trim()
  return words ? `${words[0].toUpperCase()}${words.slice(1)}` : ""
}

function contextTitle(text, role, index) {
  const openingTag = text.match(/^\s*<([A-Za-z][^>]*)>/)
  if (openingTag) return humanizeLabel(openingTag[1])

  const heading = text.match(/^\s*#{1,6}\s+(.+?)\s*$/m)
  if (heading) return heading[1]

  return `${humanizeLabel(role)} instructions ${index + 1}`
}

function isInstructionDocument(text) {
  return /^\s*#{1,6}\s+\S/m.test(text)
}

function captureInitialEntry(state, entry, payload) {
  if (entry.type === "session_meta") {
    const baseInstructions = payload.base_instructions
    const baseText =
      typeof baseInstructions === "string"
        ? baseInstructions
        : baseInstructions?.text
    addInitialContext(state, "Base instructions", baseText)
    return
  }

  if (entry.type === "response_item" && payload.type === "message") {
    const role = payload.role ?? "unknown"
    if (role !== "developer" && role !== "system" && role !== "user") return
    const content = Array.isArray(payload.content)
      ? payload.content
      : [payload.content]
    content.forEach((part, index) => {
      const text = asText([part])
      if (role === "user" && !isInstructionDocument(text)) return
      addInitialContext(state, contextTitle(text, role, index), text, role)
    })
  }
}

function discardDuplicatedUserPrompt(state, message) {
  const normalized = String(message ?? "").trim()
  if (!normalized || !state.initialContext) return
  state.initialContext = state.initialContext.filter(
    (item) => !(item.role === "user" && item.content.trim() === normalized),
  )
}

export function consumeEntry(state, entry) {
  if (!entry || typeof entry !== "object") return
  const payload =
    entry.payload && typeof entry.payload === "object" ? entry.payload : {}
  state.beforeFirstUser ??= true
  const isUserEvent =
    entry.type === "event_msg" && payload.type === "user_message"
  const isLegacyUserMessage =
    entry.type === "response_item" &&
    payload.type === "message" &&
    payload.role === "user" &&
    !state.modernTurns

  if (state.beforeFirstUser && !isUserEvent && !isLegacyUserMessage) {
    captureInitialEntry(state, entry, payload)
  }
  if (state.beforeFirstUser && (isUserEvent || isLegacyUserMessage)) {
    if (isUserEvent) discardDuplicatedUserPrompt(state, payload.message)
    state.beforeFirstUser = false
  }

  if (entry.type === "session_meta") {
    state.meta = {
      id: payload.id ?? payload.session_id ?? "",
      timestamp: payload.timestamp ?? entry.timestamp ?? "",
      cwd: payload.cwd ?? "",
      originator: payload.originator ?? "",
      cliVersion: payload.cli_version ?? "",
      modelProvider: payload.model_provider ?? "",
      gitBranch: payload.git?.branch ?? "",
    }
    return
  }

  if (entry.type === "event_msg" && payload.type === "task_started") {
    state.modernTurns = true
    state.current = newTurn(entry.timestamp, payload.turn_id ?? "")
    state.turns.push(state.current)
    return
  }

  if (entry.type === "event_msg" && payload.type === "user_message") {
    let turn = state.current
    if (!state.modernTurns && turn?.user && turn.user !== payload.message) {
      turn = newTurn(entry.timestamp)
      state.turns.push(turn)
      state.current = turn
    }
    turn ??= ensureTurn(state, entry)
    turn.user = payload.message ?? asText(payload.content) ?? ""
    return
  }

  if (entry.type === "event_msg" && payload.type === "agent_message") {
    const turn = ensureTurn(state, entry)
    addMessage(
      turn,
      "assistant",
      payload.message ?? "",
      payload.phase ?? "commentary",
      entry.timestamp,
    )
    return
  }

  if (entry.type === "response_item" && payload.type === "message") {
    const turn = ensureTurn(state, entry)
    const text = asText(payload.content)
    if (payload.role === "user") {
      if (!state.modernTurns) {
        if (turn.user && turn.user !== text) {
          state.current = newTurn(entry.timestamp)
          state.turns.push(state.current)
        }
        if (!state.current.user) state.current.user = text
      }
    } else if (payload.role === "assistant") {
      addMessage(
        turn,
        "assistant",
        text,
        payload.phase ?? "message",
        entry.timestamp,
      )
    }
    return
  }

  if (
    entry.type === "response_item" &&
    (payload.type === "function_call" || payload.type === "custom_tool_call")
  ) {
    const turn = ensureTurn(state, entry)
    const tool = {
      callId: payload.call_id ?? payload.id ?? `line-${state.lineNumber}`,
      name: payload.name ?? "unknown",
      kind: "tool",
      input: parseArguments(payload.arguments ?? payload.input),
      output: null,
      children: [],
      timestamp: entry.timestamp ?? "",
    }
    turn.tools.push(tool)
    state.tools.set(tool.callId, tool)
    state.activeToolCallId = tool.callId
    return
  }

  if (entry.type === "event_msg" && payload.type === "web_search_end") {
    const turn = ensureTurn(state, entry)
    const webSearch = {
      callId: payload.call_id ?? `line-${state.lineNumber}`,
      name: "web_search",
      kind: "web_search",
      input: {
        query: payload.query ?? "",
        action: payload.action ?? null,
      },
      output: Array.isArray(payload.results) ? payload.results : [],
      children: [],
      timestamp: entry.timestamp ?? "",
    }
    const parent = state.tools.get(state.activeToolCallId)
    if (parent) parent.children.push(webSearch)
    else turn.tools.push(webSearch)
    state.tools.set(webSearch.callId, webSearch)
    return
  }

  if (
    entry.type === "response_item" &&
    (payload.type === "function_call_output" ||
      payload.type === "custom_tool_call_output")
  ) {
    const tool = state.tools.get(payload.call_id)
    if (tool) tool.output = payload.output ?? ""
    if (state.activeToolCallId === payload.call_id)
      state.activeToolCallId = null
    return
  }

  if (entry.type === "event_msg" && payload.type === "task_complete") {
    const turn = ensureTurn(state, entry)
    turn.status = "complete"
    turn.durationMs = payload.duration_ms ?? null
    if (payload.last_agent_message) {
      addMessage(
        turn,
        "assistant",
        payload.last_agent_message,
        "final_answer",
        entry.timestamp,
      )
    }
    return
  }

  if (
    entry.type === "event_msg" &&
    (payload.type === "turn_aborted" || payload.type === "token_budget_abort")
  ) {
    const turn = ensureTurn(state, entry)
    turn.status = "aborted"
    turn.error = payload.reason ?? payload.message ?? payload.type
  }
}

export async function parseSession(filePath) {
  const state = {
    meta: {},
    turns: [],
    current: null,
    tools: new Map(),
    lineNumber: 0,
    invalidLines: 0,
    modernTurns: false,
    activeToolCallId: null,
    initialContext: [],
    initialContextTexts: new Set(),
    beforeFirstUser: true,
  }
  const input = createReadStream(filePath, { encoding: "utf8" })
  const lines = createInterface({ input, crlfDelay: Infinity })

  for await (const line of lines) {
    state.lineNumber += 1
    if (!line.trim()) continue
    try {
      consumeEntry(state, JSON.parse(line))
    } catch {
      state.invalidLines += 1
    }
  }

  return {
    meta: state.meta,
    initialContext: state.initialContext,
    initialContextSummary: {
      characters: state.initialContext.reduce(
        (total, item) => total + item.characters,
        0,
      ),
      estimatedTokens: Math.ceil(
        state.initialContext.reduce(
          (total, item) => total + item.characters,
          0,
        ) / 4,
      ),
    },
    turns: state.turns.filter(
      (turn) => turn.user || turn.messages.length > 0 || turn.tools.length > 0,
    ),
    lineCount: state.lineNumber,
    invalidLines: state.invalidLines,
  }
}

export async function readSessionPreview(filePath) {
  const handle = await open(filePath, "r")
  try {
    const buffer = Buffer.alloc(PREVIEW_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/)
    let meta = {}
    let preview = ""

    for (const line of lines.slice(0, MAX_PREVIEW_LINES)) {
      try {
        const entry = JSON.parse(line)
        const payload = entry.payload ?? {}
        if (entry.type === "session_meta") {
          meta = {
            id: payload.id ?? payload.session_id ?? "",
            timestamp: payload.timestamp ?? entry.timestamp ?? "",
            cwd: payload.cwd ?? "",
            modelProvider: payload.model_provider ?? "",
            gitBranch: payload.git?.branch ?? "",
          }
        }
        if (
          !preview &&
          entry.type === "event_msg" &&
          payload.type === "user_message"
        ) {
          preview = payload.message ?? ""
        }
      } catch {
        // The final buffer line may be partial.
      }
      if (meta.id && preview) break
    }
    return { meta, preview }
  } finally {
    await handle.close()
  }
}

export async function readRawPage(filePath, offset = 0, limit = 200) {
  const input = createReadStream(filePath, { encoding: "utf8" })
  const lines = createInterface({ input, crlfDelay: Infinity })
  const events = []
  let lineNumber = 0

  for await (const line of lines) {
    lineNumber += 1
    if (lineNumber <= offset) continue
    if (events.length >= limit) break
    try {
      events.push({ line: lineNumber, value: JSON.parse(line) })
    } catch {
      events.push({ line: lineNumber, value: line, invalid: true })
    }
  }
  input.destroy()
  return {
    events,
    nextOffset: events.length === limit ? offset + events.length : null,
  }
}

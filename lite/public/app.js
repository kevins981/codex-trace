import { turnSnippet } from "./display.js"
import { findOccurrences } from "./search.js"

const token = document.querySelector('meta[name="codex-trace-token"]').content
const sessionsElement = document.querySelector("#sessions")
const viewerElement = document.querySelector("#viewer")
const searchElement = document.querySelector("#session-search")
const refreshElement = document.querySelector("#refresh-sessions")
const statusElement = document.querySelector("#status")

let sessions = []
let selectedId = ""
let rawOffset = 0
let traceSearchRanges = []
let traceSearchIndex = -1
let traceSearchDetailsState = null

async function api(path) {
  const response = await fetch(path, {
    headers: { "X-Codex-Trace-Token": token },
  })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? response.statusText)
  return body
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function removeTraceHighlights() {
  if (!globalThis.CSS?.highlights) return
  CSS.highlights.delete("trace-search-results")
  CSS.highlights.delete("trace-search-current")
}

function restoreTraceDetails() {
  if (!traceSearchDetailsState) return
  for (const [details, wasOpen] of traceSearchDetailsState) {
    if (details.isConnected) details.open = wasOpen
  }
}

function resetTraceSearch({ restoreDetails = true } = {}) {
  if (restoreDetails) restoreTraceDetails()
  removeTraceHighlights()
  traceSearchRanges = []
  traceSearchIndex = -1
  traceSearchDetailsState = null
}

function textNodesInTrace() {
  const nodes = []
  const walker = document.createTreeWalker(
    viewerElement,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT
        const parent = node.parentElement
        if (
          !parent ||
          parent.closest(".viewer-toolbar, [data-trace-search-exclude]")
        ) {
          return NodeFilter.FILTER_REJECT
        }
        return NodeFilter.FILTER_ACCEPT
      },
    },
  )
  while (walker.nextNode()) nodes.push(walker.currentNode)
  return nodes
}

function expandRangeAncestors(range) {
  let details = range.startContainer.parentElement?.closest("details")
  while (details) {
    details.open = true
    details = details.parentElement?.closest("details")
  }
}

function updateTraceSearchStatus(search, count) {
  const status = search.querySelector(".trace-search-status")
  const previous = search.querySelector(".trace-search-previous")
  const next = search.querySelector(".trace-search-next")
  status.textContent =
    count === 0 ? "0 / 0" : `${traceSearchIndex + 1} / ${count}`
  previous.disabled = count === 0
  next.disabled = count === 0
}

function showCurrentTraceMatch(search, shouldScroll = true) {
  removeTraceHighlights()
  if (globalThis.CSS?.highlights && traceSearchRanges.length) {
    CSS.highlights.set(
      "trace-search-results",
      new Highlight(...traceSearchRanges),
    )
    CSS.highlights.set(
      "trace-search-current",
      new Highlight(traceSearchRanges[traceSearchIndex]),
    )
  }
  updateTraceSearchStatus(search, traceSearchRanges.length)
  if (!shouldScroll || traceSearchIndex < 0) return

  const range = traceSearchRanges[traceSearchIndex]
  const match = range.getBoundingClientRect()
  const viewport = viewerElement.getBoundingClientRect()
  viewerElement.scrollTop +=
    match.top - viewport.top - viewport.height / 2 + match.height / 2
}

function searchCurrentTrace(search, query) {
  restoreTraceDetails()
  removeTraceHighlights()
  traceSearchRanges = []
  traceSearchIndex = -1

  if (!query) {
    traceSearchDetailsState = null
    updateTraceSearchStatus(search, 0)
    return
  }

  traceSearchDetailsState ??= new Map(
    Array.from(viewerElement.querySelectorAll("details"), (details) => [
      details,
      details.open,
    ]),
  )

  for (const node of textNodesInTrace()) {
    for (const occurrence of findOccurrences(node.nodeValue, query)) {
      const range = document.createRange()
      range.setStart(node, occurrence.index)
      range.setEnd(node, occurrence.index + occurrence.length)
      traceSearchRanges.push(range)
      expandRangeAncestors(range)
    }
  }

  if (traceSearchRanges.length) traceSearchIndex = 0
  showCurrentTraceMatch(search)
}

function moveTraceSearch(search, offset) {
  if (!traceSearchRanges.length) return
  traceSearchIndex =
    (traceSearchIndex + offset + traceSearchRanges.length) %
    traceSearchRanges.length
  showCurrentTraceMatch(search)
}

function createTraceSearch() {
  const search = element("div", "trace-search")
  const input = element("input", "trace-search-input")
  input.type = "search"
  input.placeholder = "Find in trace…"
  input.setAttribute("aria-label", "Find in current trace")
  input.title = "Find in current trace (Ctrl/Cmd+F)"

  const status = element("span", "trace-search-status", "0 / 0")
  const previous = element("button", "trace-search-previous", "↑")
  previous.type = "button"
  previous.title = "Previous match (Shift+Enter)"
  previous.setAttribute("aria-label", "Previous match")
  previous.disabled = true
  const next = element("button", "trace-search-next", "↓")
  next.type = "button"
  next.title = "Next match (Enter)"
  next.setAttribute("aria-label", "Next match")
  next.disabled = true

  input.addEventListener("input", () => searchCurrentTrace(search, input.value))
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      moveTraceSearch(search, event.shiftKey ? -1 : 1)
    } else if (event.key === "Escape") {
      input.value = ""
      searchCurrentTrace(search, "")
      input.blur()
    }
  })
  previous.addEventListener("click", () => moveTraceSearch(search, -1))
  next.addEventListener("click", () => moveTraceSearch(search, 1))
  search.append(input, status, previous, next)
  return search
}

function createViewerActions(toggleLabel, toggleHandler) {
  const actions = element("div", "viewer-actions")
  const toggle = element("button", "raw-button", toggleLabel)
  toggle.addEventListener("click", toggleHandler)
  actions.append(createTraceSearch(), toggle)
  return actions
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function renderSessions() {
  const query = searchElement.value.toLowerCase()
  sessionsElement.replaceChildren()
  for (const session of sessions) {
    const haystack =
      `${session.preview} ${session.cwd} ${session.id}`.toLowerCase()
    if (query && !haystack.includes(query)) continue
    const button = element(
      "button",
      `session${session.id === selectedId ? " selected" : ""}`,
    )
    const date = new Date(session.timestamp || session.modifiedAt)
    button.append(
      element("strong", "", session.preview || session.id.split("/").at(-1)),
      element(
        "small",
        "",
        `${
          Number.isNaN(date.valueOf()) ? "" : date.toLocaleString()
        } · ${formatBytes(session.size)}`,
      ),
      element("small", "path", session.cwd || session.id),
    )
    button.addEventListener("click", () => loadSession(session.id))
    sessionsElement.append(button)
  }
}

async function refreshSessions({ showViewerError = false } = {}) {
  const scrollTop = sessionsElement.scrollTop
  refreshElement.disabled = true
  refreshElement.classList.add("refreshing")
  refreshElement.setAttribute("aria-busy", "true")
  statusElement.textContent = "Refreshing sessions…"

  try {
    const result = await api("/api/sessions")
    sessions = result.sessions
    renderSessions()
    sessionsElement.scrollTop = scrollTop
    statusElement.textContent = `${sessions.length} sessions · localhost only`
  } catch (error) {
    statusElement.textContent = "Failed to refresh sessions"
    if (showViewerError) {
      viewerElement.replaceChildren(element("div", "error", error.message))
    }
  } finally {
    refreshElement.disabled = false
    refreshElement.classList.remove("refreshing")
    refreshElement.removeAttribute("aria-busy")
  }
}

function block(label, value) {
  const wrapper = element("div", "block")
  wrapper.append(element("div", "label", label), element("pre", "", value))
  return wrapper
}

function renderWebResults(results) {
  const wrapper = element("div", "web-results")
  wrapper.append(element("div", "label", `${results.length} results`))
  if (!results.length) {
    wrapper.append(element("div", "web-result-empty", "No results returned."))
    return wrapper
  }
  for (const result of results) {
    const item = element("div", "web-result")
    const title = element(
      "a",
      "web-result-title",
      result.title || result.url || "Untitled result",
    )
    if (result.url) {
      title.href = result.url
      title.target = "_blank"
      title.rel = "noopener noreferrer"
    }
    item.append(title)
    if (result.domain)
      item.append(element("div", "web-result-domain", result.domain))
    if (result.snippet)
      item.append(element("div", "web-result-snippet", result.snippet))
    if (result.url) item.append(element("div", "web-result-url", result.url))
    wrapper.append(item)
  }
  return wrapper
}

function renderTool(tool) {
  const details = element(
    "details",
    `tool${tool.kind === "web_search" ? " web-search" : ""}`,
  )
  const summary = element("summary")
  summary.append(
    element("span", "tool-name", tool.name),
    element("code", "", tool.callId),
  )
  details.append(summary)
  if (tool.input !== null) {
    details.append(
      block(
        "Input",
        typeof tool.input === "string"
          ? tool.input
          : JSON.stringify(tool.input, null, 2),
      ),
    )
  }
  if (tool.kind === "web_search" && Array.isArray(tool.output)) {
    details.append(renderWebResults(tool.output))
  } else if (tool.output !== null) {
    details.append(block("Output", String(tool.output)))
  }
  if (tool.children?.length) {
    const nested = element("div", "nested-tools")
    nested.append(
      element("div", "label", `${tool.children.length} nested tool calls`),
    )
    for (const child of tool.children) {
      const childElement = renderTool(child)
      childElement.open = true
      nested.append(childElement)
    }
    details.append(nested)
  }
  return details
}

function formatCount(value) {
  return Number(value ?? 0).toLocaleString()
}

function renderInitialContext(items, suppliedSummary) {
  const characters =
    suppliedSummary?.characters ??
    items.reduce(
      (total, item) => total + (item.characters ?? item.content.length),
      0,
    )
  const estimatedTokens =
    suppliedSummary?.estimatedTokens ?? Math.ceil(characters / 4)
  const outer = element("details", "initial-context")
  const summary = element("summary", "initial-context-summary")
  summary.append(
    element("span", "initial-context-title", "Initial metadata"),
    element("span", "initial-context-count", `${items.length} items`),
    element(
      "span",
      "initial-context-size",
      `${formatCount(characters)} chars · ~${formatCount(estimatedTokens)} tokens`,
    ),
  )
  const body = element("div", "initial-context-body")
  for (const item of items) {
    const details = element("details", "initial-context-item")
    const itemSummary = element("summary", "initial-context-item-summary")
    itemSummary.append(
      element("span", "", item.title),
      element(
        "span",
        "initial-context-size",
        `${formatCount(item.characters ?? item.content.length)} chars · ~${formatCount(
          item.estimatedTokens ?? Math.ceil(item.content.length / 4),
        )} tokens`,
      ),
    )
    details.append(itemSummary, element("pre", "", item.content))
    body.append(details)
  }
  outer.append(summary, body)
  return outer
}

function renderTurn(turn, index) {
  const disclosure = element("details", "turn")
  const heading = element("summary", "turn-heading")
  const snippet = element("span", "turn-snippet", turnSnippet(turn.user))
  snippet.dataset.traceSearchExclude = ""
  heading.append(
    element("span", "turn-number", `Turn ${index + 1}`),
    snippet,
    element("span", `status ${turn.status}`, turn.status),
  )
  if (turn.durationMs)
    heading.append(element("span", "duration", `${turn.durationMs} ms`))
  const body = element("div", "turn-body")
  if (turn.user) body.append(block("User", turn.user))
  for (const message of turn.messages) {
    body.append(
      block(
        message.phase === "final_answer" ? "Final answer" : "Assistant",
        message.text,
      ),
    )
  }
  if (turn.error) body.append(block("Error", turn.error))
  if (turn.tools.length) {
    const tools = element("div", "tools")
    tools.append(element("div", "label", `${turn.tools.length} tool calls`))
    for (const tool of turn.tools) tools.append(renderTool(tool))
    body.append(tools)
  }
  disclosure.append(heading, body)
  return disclosure
}

async function loadSession(id) {
  resetTraceSearch({ restoreDetails: false })
  selectedId = id
  rawOffset = 0
  renderSessions()
  viewerElement.replaceChildren(element("div", "empty", "Loading session…"))
  try {
    const session = await api(`/api/session?id=${encodeURIComponent(id)}`)
    const fragment = document.createDocumentFragment()
    const toolbar = element("div", "viewer-toolbar")
    const title = element("div")
    title.append(
      element("h2", "", session.meta.cwd || session.meta.id || "Session"),
      element(
        "small",
        "",
        `${session.turns.length} turns · ${session.lineCount} JSONL records`,
      ),
    )
    toolbar.append(
      title,
      createViewerActions("Raw events", () => loadRaw(id, 0)),
    )
    fragment.append(toolbar)
    if (session.initialContext?.length) {
      fragment.append(
        renderInitialContext(
          session.initialContext,
          session.initialContextSummary,
        ),
      )
    }
    if (!session.turns.length)
      fragment.append(element("div", "empty", "No displayable turns."))
    session.turns.forEach((turn, index) =>
      fragment.append(renderTurn(turn, index)),
    )
    viewerElement.replaceChildren(fragment)
  } catch (error) {
    viewerElement.replaceChildren(element("div", "error", error.message))
  }
}

async function loadRaw(id, offset) {
  resetTraceSearch({ restoreDetails: false })
  viewerElement.replaceChildren(element("div", "empty", "Loading raw events…"))
  try {
    const page = await api(
      `/api/raw?id=${encodeURIComponent(id)}&offset=${offset}&limit=200`,
    )
    rawOffset = offset
    const fragment = document.createDocumentFragment()
    const toolbar = element("div", "viewer-toolbar")
    const title = element("div")
    title.append(
      element("h2", "", "Raw JSONL events"),
      element("small", "", `After line ${offset}`),
    )
    toolbar.append(
      title,
      createViewerActions("Parsed turns", () => loadSession(id)),
    )
    fragment.append(toolbar)
    for (const event of page.events) {
      const details = element("details", "raw-event")
      const type = event.value?.type ?? event.value?.record_type ?? "invalid"
      const subtype = event.value?.payload?.type
      details.append(
        element(
          "summary",
          "",
          `Line ${event.line} · ${type}${subtype ? ` / ${subtype}` : ""}`,
        ),
        element("pre", "", JSON.stringify(event.value, null, 2)),
      )
      fragment.append(details)
    }
    const pager = element("div", "pager")
    if (offset > 0) {
      const previous = element("button", "", "Previous")
      previous.addEventListener("click", () =>
        loadRaw(id, Math.max(0, rawOffset - 200)),
      )
      pager.append(previous)
    }
    if (page.nextOffset !== null) {
      const next = element("button", "", "Next")
      next.addEventListener("click", () => loadRaw(id, page.nextOffset))
      pager.append(next)
    }
    fragment.append(pager)
    viewerElement.replaceChildren(fragment)
  } catch (error) {
    viewerElement.replaceChildren(element("div", "error", error.message))
  }
}

searchElement.addEventListener("input", renderSessions)
refreshElement.addEventListener("click", () => refreshSessions())
document.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f") {
    return
  }
  const input = viewerElement.querySelector(".trace-search-input")
  if (!input) return
  event.preventDefault()
  input.focus()
  input.select()
})

await refreshSessions({ showViewerError: true })

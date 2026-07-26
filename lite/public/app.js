const token = document.querySelector('meta[name="codex-trace-token"]').content
const sessionsElement = document.querySelector("#sessions")
const viewerElement = document.querySelector("#viewer")
const searchElement = document.querySelector("#session-search")
const refreshElement = document.querySelector("#refresh-sessions")
const statusElement = document.querySelector("#status")

let sessions = []
let selectedId = ""
let rawOffset = 0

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
  const article = element("article", "turn")
  const heading = element("div", "turn-heading")
  heading.append(
    element("span", "turn-number", `Turn ${index + 1}`),
    element("span", `status ${turn.status}`, turn.status),
  )
  if (turn.durationMs)
    heading.append(element("span", "duration", `${turn.durationMs} ms`))
  article.append(heading)
  if (turn.user) article.append(block("User", turn.user))
  for (const message of turn.messages) {
    article.append(
      block(
        message.phase === "final_answer" ? "Final answer" : "Assistant",
        message.text,
      ),
    )
  }
  if (turn.error) article.append(block("Error", turn.error))
  if (turn.tools.length) {
    const tools = element("div", "tools")
    tools.append(element("div", "label", `${turn.tools.length} tool calls`))
    for (const tool of turn.tools) tools.append(renderTool(tool))
    article.append(tools)
  }
  return article
}

async function loadSession(id) {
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
    const rawButton = element("button", "raw-button", "Raw events")
    rawButton.addEventListener("click", () => loadRaw(id, 0))
    toolbar.append(title, rawButton)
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
    const turnsButton = element("button", "raw-button", "Parsed turns")
    turnsButton.addEventListener("click", () => loadSession(id))
    toolbar.append(title, turnsButton)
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

await refreshSessions({ showViewerError: true })

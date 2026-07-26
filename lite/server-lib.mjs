import { createReadStream, existsSync } from "node:fs"
import { readdir, realpath, stat } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import { extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { parseSession, readRawPage, readSessionPreview } from "./parser.mjs"

const PUBLIC_DIR = fileURLToPath(new URL("./public/", import.meta.url))
const SESSION_NAME = /^rollout-.*\.jsonl$/
const MIME = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
}

function json(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })
  response.end(body)
}

async function collectSessionPaths(directory, output = []) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return output
  }
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await collectSessionPaths(path, output)
    else if (entry.isFile() && SESSION_NAME.test(entry.name)) output.push(path)
  }
  return output
}

export async function listSessions(rootDirectory) {
  const paths = await collectSessionPaths(rootDirectory)
  const sessions = []
  for (const path of paths) {
    const [fileStat, preview] = await Promise.all([
      stat(path),
      readSessionPreview(path),
    ])
    sessions.push({
      ...preview.meta,
      id: relative(rootDirectory, path),
      sessionId: preview.meta.id ?? "",
      size: fileStat.size,
      modifiedAt: fileStat.mtime.toISOString(),
      preview: preview.preview,
    })
  }
  sessions.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
  return sessions
}

export async function resolveSessionPath(rootDirectory, id) {
  if (!id || id.includes("\0")) throw new Error("Missing session id")
  const root = await realpath(rootDirectory)
  const candidate = resolve(root, id)
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    throw new Error("Session path escapes the configured directory")
  }
  const actual = await realpath(candidate)
  if (
    !actual.startsWith(`${root}${sep}`) ||
    !SESSION_NAME.test(actual.split(sep).at(-1))
  ) {
    throw new Error("Invalid session path")
  }
  const fileStat = await stat(actual)
  if (!fileStat.isFile()) throw new Error("Session is not a file")
  return actual
}

function authorized(request, token) {
  return request.headers["x-codex-trace-token"] === token
}

function serveAsset(response, pathname, token) {
  const asset = pathname === "/" ? "index.html" : pathname.slice(1)
  if (
    !["index.html", "app.js", "display.js", "search.js", "styles.css"].includes(
      asset,
    )
  ) {
    json(response, 404, { error: "Not found" })
    return
  }
  const filePath = join(PUBLIC_DIR, asset)
  let headers = {
    "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream",
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  }
  if (asset === "index.html") {
    const chunks = []
    const stream = createReadStream(filePath)
    stream.on("data", (chunk) => chunks.push(chunk))
    stream.on("error", () =>
      json(response, 500, { error: "Unable to read UI" }),
    )
    stream.on("end", () => {
      const body = Buffer.concat(chunks)
        .toString("utf8")
        .replace("__CODEX_TRACE_TOKEN__", token)
      headers = { ...headers, "Content-Length": Buffer.byteLength(body) }
      response.writeHead(200, headers)
      response.end(body)
    })
    return
  }
  response.writeHead(200, headers)
  createReadStream(filePath).pipe(response)
}

export function createServer({ sessionsDirectory, token }) {
  if (!existsSync(sessionsDirectory)) {
    throw new Error(`Sessions directory does not exist: ${sessionsDirectory}`)
  }

  return createHttpServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1")
      if (request.method !== "GET") {
        json(response, 405, { error: "Read-only server: GET requests only" })
        return
      }
      if (!url.pathname.startsWith("/api/")) {
        serveAsset(response, url.pathname, token)
        return
      }
      if (!authorized(request, token)) {
        json(response, 403, { error: "Forbidden" })
        return
      }
      if (url.pathname === "/api/sessions") {
        json(response, 200, { sessions: await listSessions(sessionsDirectory) })
        return
      }
      if (url.pathname === "/api/session") {
        const path = await resolveSessionPath(
          sessionsDirectory,
          url.searchParams.get("id"),
        )
        json(response, 200, await parseSession(path))
        return
      }
      if (url.pathname === "/api/raw") {
        const path = await resolveSessionPath(
          sessionsDirectory,
          url.searchParams.get("id"),
        )
        const offset = Math.max(
          0,
          Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0,
        )
        const requestedLimit =
          Number.parseInt(url.searchParams.get("limit") ?? "200", 10) || 200
        const limit = Math.min(500, Math.max(1, requestedLimit))
        json(response, 200, await readRawPage(path, offset, limit))
        return
      }
      json(response, 404, { error: "Not found" })
    } catch (error) {
      json(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })
}

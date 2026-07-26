#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "./server-lib.mjs";

function argument(name, fallback) {
  const prefix = `${name}=`;
  const inline = process.argv.find((value) => value.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const host = "127.0.0.1";
const port = Number.parseInt(argument("--port", "11425"), 10);
const sessionsDirectory = resolve(
  argument("--sessions-dir", join(homedir(), ".codex", "sessions")),
);
const token = randomBytes(24).toString("base64url");
const server = createServer({ sessionsDirectory, token });

server.listen(port, host, () => {
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  console.log(`Codex Trace Lite: http://${host}:${actualPort}`);
  console.log(`Sessions: ${sessionsDirectory}`);
  console.log("Read-only and listening on localhost only. Press Ctrl+C to stop.");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

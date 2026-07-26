import assert from "node:assert/strict"
import test from "node:test"
import { turnSnippet } from "../public/display.js"

test("turnSnippet produces a compact one-line preview", () => {
  assert.equal(
    turnSnippet("  First line\n\nsecond   line  "),
    "First line second line",
  )
})

test("turnSnippet truncates long messages with an ellipsis", () => {
  assert.equal(turnSnippet("A message that is too long", 12), "A message t…")
})

test("turnSnippet labels turns without a user message", () => {
  assert.equal(turnSnippet(""), "No user message")
})

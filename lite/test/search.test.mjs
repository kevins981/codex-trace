import assert from "node:assert/strict"
import test from "node:test"
import { findOccurrences } from "../public/search.js"

test("findOccurrences searches case-insensitively", () => {
  assert.deepEqual(findOccurrences("Tool call and TOOL result", "tool"), [
    { index: 0, length: 4 },
    { index: 14, length: 4 },
  ])
})

test("findOccurrences treats search text literally", () => {
  assert.deepEqual(findOccurrences("a.b a-b a.b", "a.b"), [
    { index: 0, length: 3 },
    { index: 8, length: 3 },
  ])
})

test("findOccurrences ignores an empty query", () => {
  assert.deepEqual(findOccurrences("anything", ""), [])
})

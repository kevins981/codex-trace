export function findOccurrences(text, query) {
  if (!query) return []
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const expression = new RegExp(escaped, "giu")
  return Array.from(text.matchAll(expression), (match) => ({
    index: match.index,
    length: match[0].length,
  }))
}

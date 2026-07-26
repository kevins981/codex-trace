export function turnSnippet(text, maxLength = 160) {
  const compact = String(text ?? "")
    .replaceAll(/\s+/g, " ")
    .trim()
  if (!compact) return "No user message"
  if (compact.length <= maxLength) return compact
  return `${compact.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
}

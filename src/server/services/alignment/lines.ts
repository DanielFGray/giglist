import { anchorLine, enclosingSection, isChordOnly, parseDoc, type ChartDoc } from "gigbag.js/charts/doc"

/** A line of a lyrics chart that can be matched to bars: words, chords only, or both. */
export type ChartLineRef = {
  /** The line's index in the parsed chart. */
  readonly index: number
  /** Its range in the chart's anchor text, which the alignment stores. */
  readonly start: number
  readonly end: number
  /** The label of the section it is in, or null. */
  readonly section: string | null
  /** Lines of one block sit together: same section, with no blank line between them. */
  readonly block: number
  readonly words: string
}

export function chartLines(source: string): { doc: ChartDoc; lines: Array<ChartLineRef> } {
  const doc = parseDoc(source)
  const lines: Array<ChartLineRef> = []
  let offset = 0
  let block = 0
  let open = false
  let sectionAt = -1
  for (const [index, line] of doc.entries()) {
    const start = offset
    offset += anchorLine(line).length + 1
    const matchable = line.kind === "lyrics" && (line.text.trim() !== "" || isChordOnly(line))
    if (!matchable) {
      // A blank line or a directive ends a block.
      if (open) block++
      open = false
      continue
    }
    const section = enclosingSection(doc, index)
    if (open && (section?.start ?? -1) !== sectionAt) block++
    sectionAt = section?.start ?? -1
    open = true
    lines.push({
      index,
      start,
      end: offset - 1,
      section: section ? sectionLabel(doc, section.start) : null,
      block,
      words: line.text,
    })
  }
  return { doc, lines }
}

function sectionLabel(doc: ChartDoc, at: number): string | null {
  const line = doc[at]
  const label = line?.kind === "directive" ? /^\{\s*start_of_\w+\s*:\s*(.*?)\s*\}$/.exec(line.raw)?.[1] : undefined
  return label || null
}

/** A rough count of the sung syllables in a line: its runs of vowels, at least one a word. */
export function syllables(words: string): number {
  return words
    .split(/\s+/)
    .filter((w) => /\p{L}/u.test(w))
    .reduce((sum, word) => {
      const lower = word.toLowerCase().replace(/[^\p{L}]/gu, "")
      // A final "e" after a consonant is usually silent ("grace"), and "le" is not.
      const trimmed = lower.replace(/([^aeiouyl])e$/, "$1")
      return sum + Math.max(1, trimmed.match(/[aeiouy]+/g)?.length ?? 0)
    }, 0)
}

// A reply's markdown cut into the paragraphs the mod colours itself and the
// rest, which the engine's own renderer keeps. The mod reads only what it is
// sure of: a paragraph holding anything else stays the engine's.

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'em'; children: Inline[] }

export type Block =
  | { kind: 'markdown'; text: string }
  | { kind: 'paragraph'; inlines: Inline[] }

const FENCE = /^ {0,3}(`{3,}|~{3,})/

// A line that opens or belongs to a block other than a paragraph: indented
// text (code, or a list item's continuation), a heading, a quote, a list, a
// table row, a rule or a table's delimiter row, a fence, HTML.
const NOT_PARAGRAPH =
  /^(\s|#{1,6}(\s|$)|>|[-*+]\s|\d+[.)]\s|\||[-=:| ]*[-=]{2,}[-=:| ]*$|`{3,}|~{3,}|<)/

const INLINE =
  /`([^`\n]+)`|\*\*(?=\S)([^\n]+?)(?<=\S)\*\*|\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*/g

// What the mod does not read: a link or an image, a bare address, an escape,
// an entity, a strikethrough, an HTML tag, a table's cell, a stray asterisk
// or backtick, an underscore that could open an emphasis.
const UNREAD =
  /\]\(|\]\[|https?:\/\/|www\.|\\|&#?\w+;|~~|<[a-zA-Z/!]|\||[*`]|(^|[^\p{L}\p{N}])_+\S/u

// `text` as inline runs, or null where it holds something the mod does not
// read. A strong run may hold emphasis and code; emphasis holds code alone.
const inline = (text: string, depth: number): Inline[] | null => {
  const out: Inline[] = []
  let at = 0

  const plain = (piece: string): boolean => {
    if (UNREAD.test(piece)) {
      return false
    }

    if (piece !== '') {
      out.push({ kind: 'text', text: piece })
    }

    return true
  }

  for (const match of text.matchAll(INLINE)) {
    if (!plain(text.slice(at, match.index))) {
      return null
    }

    const [whole, code, strong, em] = match

    if (code !== undefined) {
      out.push({ kind: 'code', text: code })
    } else {
      if (depth >= 2) {
        return null
      }

      const children = inline(strong ?? em ?? '', strong === undefined ? 2 : depth + 1)

      if (children === null) {
        return null
      }

      out.push({ kind: strong === undefined ? 'em' : 'strong', children })
    }

    at = match.index + whole.length
  }

  return plain(text.slice(at)) ? out : null
}

// The blank-line separated blocks of `text`, a fence kept whole.
const chunks = (text: string): string[] => {
  const out: string[] = []
  let lines: string[] = []
  let fence: string | null = null

  const close = () => {
    if (lines.length > 0) {
      out.push(lines.join('\n'))
      lines = []
    }
  }

  for (const line of text.split('\n')) {
    if (fence !== null) {
      lines.push(line)

      if (line.trim().startsWith(fence) && /^[`~]+$/.test(line.trim())) {
        fence = null
      }

      continue
    }

    const opened = FENCE.exec(line)?.[1]

    if (opened !== undefined) {
      fence = opened
      lines.push(line)
    } else if (line.trim() === '') {
      close()
    } else {
      lines.push(line)
    }
  }

  close()

  return out
}

const paragraph = (chunk: string): Inline[] | null => {
  const lines = chunk.split('\n')

  if (lines.some(line => NOT_PARAGRAPH.test(line))) {
    return null
  }

  // A hard break's two trailing spaces draw as the newline already there.
  const inlines = inline(lines.map(line => line.trimEnd()).join('\n'), 0)

  return inlines?.some(run => run.kind !== 'text') ? inlines : null
}

// The reply as blocks to draw in order, or null where no paragraph of it has
// anything to colour and the engine's row stands as it is. Neighbouring
// blocks the engine keeps stay one markdown, so a list spread over blank
// lines is still one list.
export const blocks = (text: string): Block[] | null => {
  const out: Block[] = []
  let isColoured = false

  for (const chunk of chunks(text)) {
    const inlines = paragraph(chunk)
    const last = out.at(-1)

    if (inlines !== null) {
      isColoured = true
      out.push({ kind: 'paragraph', inlines })
    } else if (last?.kind === 'markdown') {
      last.text = `${last.text}\n\n${chunk}`
    } else {
      out.push({ kind: 'markdown', text: chunk })
    }
  }

  return isColoured ? out : null
}

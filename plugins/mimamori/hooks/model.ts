// What the pane computes, apart from the engine: no `$` here, so every
// function is tested as plain data in, plain data out.
import type { AgentRow, AgentState, FeedItem } from '../types'

export const KEPT_AGENTS = 50
export const KEPT_ITEMS = 200
// Auto-follow leaves the selected agent only once it has been silent this long.
export const QUIET_MS = 3_000

const DESCRIPTION_CHARS = 80
const HEADLINE_CHARS = 200
const SAY_CHARS = 4_000
const SUBJECT_CHARS = 48
const ERROR_CHARS = 160
// The most rows the history takes: the pane shows the latest, not all of it.
export const DETAIL_ROWS = 14
const TASK_LINES = 3
const THINK_LINES = 6

// Every key the mod takes. The hooks, the pane's hint line and
// `/mimamori keys` are all made from this list: change a key here alone.
export const BINDINGS = [
  {
    act: 'next',
    site: 'prompt',
    key: 'down',
    meta: true,
    label: 'Option+↓',
    does: '次のエージェントを選ぶ',
    hint: '',
  },
  {
    act: 'previous',
    site: 'prompt',
    key: 'up',
    meta: true,
    label: 'Option+↑',
    does: '前のエージェントを選ぶ',
    hint: '',
  },
  {
    act: 'previous',
    site: 'pane',
    key: 'up',
    meta: false,
    label: '↑',
    does: '前のエージェントを選ぶ',
    hint: '',
  },
  {
    act: 'next',
    site: 'pane',
    key: 'down',
    meta: false,
    label: '↓',
    does: '次のエージェントを選ぶ',
    hint: '↑↓ 切替',
  },
  {
    act: 'older',
    site: 'pane',
    key: 'pageup',
    meta: false,
    label: 'PgUp',
    does: '詳細を古いほうへスクロールする',
    hint: '',
  },
  {
    act: 'newer',
    site: 'pane',
    key: 'pagedown',
    meta: false,
    label: 'PgDn',
    does: '詳細を新しいほうへスクロールする',
    hint: 'PgUp/PgDn スクロール',
  },
  {
    act: 'follow',
    site: 'pane',
    key: 'f',
    meta: false,
    label: 'f',
    does: '自動追従に戻す',
    hint: 'f 追従',
  },
] as const

export type Binding = (typeof BINDINGS)[number]
export type Act = Binding['act']

// What `/mimamori <word>` does besides opening and closing: each key's act
// by name, for a terminal that keeps a key to itself.
export const COMMAND_ACTS: Readonly<Record<string, Act>> = {
  next: 'next',
  prev: 'previous',
  older: 'older',
  newer: 'newer',
  follow: 'follow',
}

const COMMANDS = [
  ['/mimamori', 'ペインを開く・閉じる'],
  ['/mimamori focus', 'ペインにキー操作を渡す（Esc でプロンプトへ戻る）'],
  ['/mimamori keys', 'この一覧を表示する'],
  ['/mimamori next', '次のエージェントを選ぶ（prev で前へ）'],
  ['/mimamori older', '詳細を古いほうへスクロールする（newer で新しいほうへ）'],
  ['/mimamori follow', '自動追従に戻す'],
] as const

export const COMMAND_WORDS = ['keys', 'focus', ...Object.keys(COMMAND_ACTS)]

// What `/mimamori keys` prints.
export const keysHelp = (): string => {
  const rows = (site: Binding['site']): string[] =>
    BINDINGS.filter(one => one.site === site).map(
      one => `  ${one.label.padEnd(10)}${one.does}`,
    )

  return [
    'mimamori のキー操作',
    '',
    'プロンプトにいるとき',
    ...rows('prompt'),
    '',
    'ペインにフォーカスがあるとき',
    ...rows('pane'),
    `  ${'Esc'.padEnd(10)}プロンプトへ戻る`,
    '',
    'コマンド',
    ...COMMANDS.map(([name, does]) => `  ${name.padEnd(17)}${does}`),
  ].join('\n')
}

// The pane's last row: the keys that work where the keyboard is now.
export const hintLine = (isFocused: boolean): string => {
  if (isFocused) {
    const hints = BINDINGS.filter(
      one => one.site === 'pane' && one.hint !== '',
    ).map(one => one.hint)

    return [...hints, 'Esc 戻る'].join(' · ')
  }

  const [next, previous] = [
    BINDINGS.find(one => one.site === 'prompt' && one.act === 'next'),
    BINDINGS.find(one => one.site === 'prompt' && one.act === 'previous'),
  ]

  return `${previous?.label ?? ''} ${next?.label ?? ''} 切替 · /mimamori keys で一覧`
}

// ---------------------------------------------------------------- text

// A wide character (CJK, emoji) takes two terminal cells.
const cellsOf = (char: string): number =>
  (char.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1

export const widthOf = (text: string): number => {
  let used = 0

  for (const char of text) {
    used += cellsOf(char)
  }

  return used
}

// Cuts `text` to what fits in `cells` terminal cells.
export const fit = (text: string, cells: number): string => {
  if (widthOf(text) <= cells) {
    return text
  }

  let used = 0
  let out = ''

  for (const char of text) {
    used += cellsOf(char)

    if (used > cells - 1) {
      break
    }

    out += char
  }

  return `${out}…`
}

// Breaks `text` into rows of at most `cells` cells, keeping its own breaks.
export const wrap = (text: string, cells: number): string[] => {
  const room = Math.max(4, cells)
  const rows: string[] = []

  for (const source of text.split('\n')) {
    const line = source.replace(/\s+$/, '')

    if (line === '') {
      // One blank row at most between paragraphs, none at the start.
      if (rows.length > 0 && rows[rows.length - 1] !== '') {
        rows.push('')
      }

      continue
    }

    let used = 0
    let row = ''

    for (const char of line) {
      const width = cellsOf(char)

      if (used + width > room) {
        rows.push(row)
        row = ''
        used = 0
      }

      row += char
      used += width
    }

    rows.push(row)
  }

  while (rows.length > 0 && rows[rows.length - 1] === '') {
    rows.pop()
  }

  return rows
}

export const oneLine = (text: string, limit: number): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, limit)

export const firstLine = (text: string, limit: number): string => {
  const line = text.split('\n').find(one => one.trim() !== '') ?? ''

  return oneLine(line, limit)
}

export const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1_000))

  if (seconds < 60) {
    return `${seconds}s`
  }

  const minutes = Math.floor(seconds / 60)

  if (minutes < 60) {
    return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
  }

  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

// -------------------------------------------------------------- roster

// One agent as `$.agent.list()` gives it: the fields the roster reads.
export type AgentSnapshot = {
  id: string
  parentId?: string
  type: string
  description: string
  status: string
  label: string
  startTime: number
}

export const stateOf = (status: string): AgentState => {
  if (status === 'completed') {
    return 'done'
  }

  if (status === 'failed' || status === 'killed') {
    return 'failed'
  }

  return status === 'waiting' || status === 'idle' ? 'waiting' : 'running'
}

export const isLive = (row: AgentRow): boolean =>
  row.state === 'running' || row.state === 'waiting'

// The rows after a reading of the engine's list. An agent the engine has
// dropped keeps its row, as ended; the oldest ended rows go past the bound.
export const mergeRoster = (
  previous: readonly AgentRow[],
  snapshots: readonly AgentSnapshot[],
  at: number,
): AgentRow[] => {
  const known = new Map(previous.map(row => [row.id, row]))
  const seen = new Set<string>()
  const rows: AgentRow[] = []

  for (const one of snapshots) {
    if (seen.has(one.id)) {
      continue
    }

    seen.add(one.id)
    const old = known.get(one.id)
    const state = stateOf(one.status)
    const isEnded = state === 'done' || state === 'failed'
    const description = oneLine(one.description, DESCRIPTION_CHARS)
    const label = firstLine(one.label, HEADLINE_CHARS)

    rows.push({
      id: one.id,
      parentId: one.parentId ?? null,
      type: one.type,
      description,
      state,
      // Without a summary of its own the engine's label is the description.
      progress: label === description ? '' : label,
      headline: old?.headline ?? '',
      startedAt: one.startTime,
      endedAt: isEnded ? (old?.endedAt ?? at) : null,
      lastActiveAt: old?.lastActiveAt ?? one.startTime,
      hasUnread: old?.hasUnread ?? false,
    })
  }

  for (const old of previous) {
    if (!seen.has(old.id)) {
      rows.push({
        ...old,
        state: old.state === 'failed' ? 'failed' : 'done',
        endedAt: old.endedAt ?? at,
      })
    }
  }

  if (rows.length <= KEPT_AGENTS) {
    return rows
  }

  const dropped = new Set(
    rows
      .filter(row => !isLive(row))
      .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
      .slice(0, rows.length - KEPT_AGENTS)
      .map(row => row.id),
  )

  return rows.filter(row => !dropped.has(row.id))
}

export type Entry = { row: AgentRow; depth: number }

// The display order: each tree depth-first, the trees with a live agent
// first (oldest on top), then the ended ones, the latest to end first.
export const ordered = (rows: readonly AgentRow[]): Entry[] => {
  const ids = new Set(rows.map(row => row.id))
  const children = new Map<string, AgentRow[]>()
  const roots: AgentRow[] = []

  for (const row of rows) {
    if (row.parentId !== null && row.parentId !== row.id && ids.has(row.parentId)) {
      children.set(row.parentId, [...(children.get(row.parentId) ?? []), row])
    } else {
      roots.push(row)
    }
  }

  const byStart = (a: AgentRow, b: AgentRow): number => a.startedAt - b.startedAt
  const entries: Entry[] = []
  const visited = new Set<string>()

  const walk = (row: AgentRow, depth: number): void => {
    if (visited.has(row.id)) {
      return
    }

    visited.add(row.id)
    entries.push({ row, depth })

    for (const child of [...(children.get(row.id) ?? [])].sort(byStart)) {
      walk(child, depth + 1)
    }
  }

  const hasLive = (row: AgentRow, trail: Set<string>): boolean => {
    if (trail.has(row.id)) {
      return false
    }

    trail.add(row.id)

    return (
      isLive(row) ||
      (children.get(row.id) ?? []).some(child => hasLive(child, trail))
    )
  }

  const live = roots.filter(row => hasLive(row, new Set()))
  const ended = roots.filter(row => !live.includes(row))

  for (const row of live.sort(byStart)) {
    walk(row, 0)
  }

  for (const row of ended.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))) {
    walk(row, 0)
  }

  // A cycle of parents has no root: list what it left out, flat.
  for (const row of rows) {
    walk(row, 0)
  }

  return entries
}

export type Folded = { shown: Entry[]; hiddenEnded: number; hiddenLive: number }

// Fits the list into `room` rows, one of them the count of what is left out:
// ended agents go first, from the bottom, and the selected one never goes.
export const fold = (
  entries: readonly Entry[],
  room: number,
  selectedId: string | null,
): Folded => {
  if (entries.length <= room) {
    return { shown: [...entries], hiddenEnded: 0, hiddenLive: 0 }
  }

  const budget = Math.max(1, room - 1)
  const kept = entries.map(() => true)
  let count = entries.length

  for (const mayDropLive of [false, true]) {
    for (let index = entries.length - 1; index >= 0 && count > budget; index -= 1) {
      const entry = entries[index]

      if (
        entry !== undefined &&
        kept[index] === true &&
        entry.row.id !== selectedId &&
        (mayDropLive || !isLive(entry.row))
      ) {
        kept[index] = false
        count -= 1
      }
    }
  }

  const hidden = entries.filter((_, index) => kept[index] !== true)

  return {
    shown: entries.filter((_, index) => kept[index] === true),
    hiddenEnded: hidden.filter(entry => !isLive(entry.row)).length,
    hiddenLive: hidden.filter(entry => isLive(entry.row)).length,
  }
}

// `… 3 件完了`, or with live agents left out `… 2 件稼働中 · 3 件完了`.
export const foldedLine = (folded: Folded): string => {
  const parts: string[] = []

  if (folded.hiddenLive > 0) {
    parts.push(`${folded.hiddenLive} 件稼働中`)
  }

  if (folded.hiddenEnded > 0) {
    parts.push(`${folded.hiddenEnded} 件完了`)
  }

  return parts.length === 0 ? '' : `… ${parts.join(' · ')}`
}

// What a row says of its agent: the engine's summary, else what it last
// said, else the task it was given.
export const rowText = (row: AgentRow): string =>
  row.progress || row.headline || row.description

// ----------------------------------------------------------- selection

// Whom auto-follow shows: the live agent that spoke last. It leaves the
// current one only when that one has ended or been silent for QUIET_MS.
export const followTarget = (
  rows: readonly AgentRow[],
  currentId: string | null,
  at: number,
): string | null => {
  const live = rows.filter(isLive)
  const pool = live.length > 0 ? live : rows
  const [first, ...rest] = pool

  if (first === undefined) {
    return null
  }

  const latest = rest.reduce(
    (best, row) =>
      row.lastActiveAt > best.lastActiveAt ||
      (row.lastActiveAt === best.lastActiveAt && row.startedAt > best.startedAt)
        ? row
        : best,
    first,
  )
  const current = rows.find(row => row.id === currentId)

  if (current === undefined || latest.id === current.id) {
    return latest.id
  }

  if (isLive(current)) {
    const isQuiet = at - current.lastActiveAt >= QUIET_MS

    return isQuiet && latest.lastActiveAt > current.lastActiveAt
      ? latest.id
      : current.id
  }

  // The current one has ended: any live agent takes its place.
  return isLive(latest) || latest.lastActiveAt > current.lastActiveAt
    ? latest.id
    : current.id
}

// The agent `delta` rows from the current one in display order, wrapping.
export const stepSelection = (
  entries: readonly Entry[],
  currentId: string | null,
  delta: number,
): string | null => {
  if (entries.length === 0) {
    return null
  }

  const index = entries.findIndex(entry => entry.row.id === currentId)
  const from = index === -1 ? (delta > 0 ? -1 : 0) : index
  const to = (((from + delta) % entries.length) + entries.length) % entries.length

  return entries[to]?.row.id ?? null
}

// ---------------------------------------------------------------- feed

// The input fields that say what a tool call is about, most telling first.
const SUBJECTS = [
  'file_path',
  'notebook_path',
  'command',
  'pattern',
  'description',
  'url',
  'query',
  'skill',
  'prompt',
] as const

// What a call is about, short: a path's last two parts, a command without
// the `cd` that leads it, anything else cut to a few words.
export const subjectOf = (input: unknown): string => {
  if (typeof input !== 'object' || input === null) {
    return ''
  }

  const fields = input as Record<string, unknown>

  for (const key of SUBJECTS) {
    const value = fields[key]

    if (typeof value !== 'string' || value.trim() === '') {
      continue
    }

    const text = oneLine(value, 400)

    if (key === 'file_path' || key === 'notebook_path') {
      return text.split('/').filter(part => part !== '').slice(-2).join('/')
    }

    const bare = key === 'command' ? text.replace(/^cd\s+\S+\s*(&&|;)\s*/, '') : text

    return bare.length > SUBJECT_CHARS ? `${bare.slice(0, SUBJECT_CHARS - 1)}…` : bare
  }

  return ''
}

type Block = { type: string; [field: string]: unknown }

const textOf = (content: unknown): string => {
  if (typeof content === 'string') {
    return content
  }

  if (!Array.isArray(content)) {
    return ''
  }

  return content
    .map(block =>
      typeof block === 'object' &&
      block !== null &&
      (block as Block).type === 'text' &&
      typeof (block as Block).text === 'string'
        ? ((block as Block).text as string)
        : '',
    )
    .filter(text => text !== '')
    .join('\n')
}

// Marks the call answered; of its result only an error's first line is kept.
const answer = (
  items: FeedItem[],
  id: string,
  text: string,
  isError: boolean,
): FeedItem[] =>
  items.map(item =>
    item.kind === 'tool' && item.id === id
      ? {
          ...item,
          isDone: true,
          error: isError ? firstLine(text, ERROR_CHARS) || 'error' : null,
        }
      : item,
  )

// The history after one row appended to the agent's conversation, as
// `session.append` hands it: its text, thinking, tool calls and results.
export const applyBlocks = (
  items: readonly FeedItem[],
  type: string,
  blocks: readonly Block[],
  isMeta: boolean,
): FeedItem[] => {
  let next = [...items]

  for (const block of blocks) {
    if (type === 'assistant') {
      if (block.type === 'text' && typeof block.text === 'string') {
        const text = block.text.trim().slice(0, SAY_CHARS)

        if (text !== '') {
          next.push({ kind: 'say', text })
        }
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        const text = block.thinking.trim().slice(0, SAY_CHARS)

        if (text !== '') {
          next.push({ kind: 'think', text })
        }
      } else if (block.type === 'tool_use' && typeof block.id === 'string') {
        next.push({
          kind: 'tool',
          id: block.id,
          tool: String(block.name ?? 'tool'),
          subject: subjectOf(block.input),
          isDone: false,
          error: null,
        })
      }
    } else if (type === 'user') {
      if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        next = answer(
          next,
          block.tool_use_id,
          textOf(block.content),
          block.is_error === true,
        )
      } else if (block.type === 'text' && typeof block.text === 'string' && !isMeta) {
        const text = block.text.trim().slice(0, SAY_CHARS)

        if (text !== '') {
          next.push({ kind: 'task', text })
        }
      }
    }
  }

  return next.slice(-KEPT_ITEMS)
}

// What an assistant row gives the list as the agent's latest words: its
// text, or its thinking when the row holds no text.
export const headlineOf = (blocks: readonly Block[]): string => {
  for (const field of ['text', 'thinking'] as const) {
    for (const block of blocks) {
      const value = block.type === field ? block[field] : undefined

      if (typeof value === 'string') {
        const line = firstLine(value, HEADLINE_CHARS)

        if (line !== '') {
          return line
        }
      }
    }
  }

  return ''
}

// One message as `$.session.messages({ agentId })` returns it: what is read.
export type SavedMessage = {
  role: 'user' | 'assistant'
  text: string
  toolUses: readonly {
    tool_use_id: string
    tool: string
    input: Record<string, unknown>
    text?: string
    isError?: true
  }[]
  toolResults?: readonly { tool_use_id: string; text: string; isError?: boolean }[]
}

// The history of an agent read back from what the session saved for it.
export const itemsOf = (messages: readonly SavedMessage[]): FeedItem[] => {
  let items: FeedItem[] = []

  for (const message of messages) {
    const text = message.text.trim().slice(0, SAY_CHARS)
    const results = message.toolResults ?? []

    if (message.role === 'assistant') {
      if (text !== '') {
        items.push({ kind: 'say', text })
      }

      for (const use of message.toolUses) {
        items.push({
          kind: 'tool',
          id: use.tool_use_id,
          tool: use.tool,
          subject: subjectOf(use.input),
          isDone: use.text !== undefined,
          error:
            use.isError === true
              ? firstLine(use.text ?? '', ERROR_CHARS) || 'error'
              : null,
        })
      }
    } else {
      for (const result of results) {
        items = answer(items, result.tool_use_id, result.text, result.isError === true)
      }

      if (text !== '' && results.length === 0) {
        items.push({ kind: 'task', text })
      }
    }
  }

  return items.slice(-KEPT_ITEMS)
}

export type Tone = 'say' | 'think' | 'task' | 'tool' | 'error'
export type Line = { text: string; tone: Tone }

const capped = (rows: string[], limit: number): string[] =>
  rows.length <= limit ? rows : [...rows.slice(0, limit - 1), '…']

type ToolItem = Extract<FeedItem, { kind: 'tool' }>

// A run of calls as one row: `▸ Read finish/SKILL.md · Bash ×2`. A tool
// called once shows what it was about, one called more its count.
const callsLine = (calls: readonly ToolItem[]): string => {
  const names: string[] = []

  for (const call of calls) {
    if (!names.includes(call.tool)) {
      names.push(call.tool)
    }
  }

  return `  ▸ ${names
    .map(name => {
      const same = calls.filter(call => call.tool === name)
      const [only] = same

      if (same.length > 1 || only === undefined) {
        return `${name} ×${same.length}`
      }

      return only.subject === '' ? name : `${name} ${only.subject}`
    })
    .join(' · ')}`
}

// The history as rows of the detail section, `columns` cells wide: the
// agent's words whole, each run of tool calls between them as one row, and
// of a call's result only an error.
export const linesOf = (items: readonly FeedItem[], columns: number): Line[] => {
  const lines: Line[] = []
  let run: ToolItem[] = []

  const flush = (): void => {
    if (run.length === 0) {
      return
    }

    lines.push({ text: fit(callsLine(run), columns), tone: 'tool' })

    for (const call of run) {
      if (call.error !== null) {
        lines.push({
          text: fit(`  ✗ ${call.tool}: ${call.error}`, columns),
          tone: 'error',
        })
      }
    }

    run = []
  }

  for (const item of items) {
    if (item.kind === 'tool') {
      run.push(item)

      continue
    }

    flush()

    if (item.kind === 'say') {
      for (const text of wrap(item.text, columns)) {
        lines.push({ text, tone: 'say' })
      }
    } else if (item.kind === 'think') {
      for (const text of capped(wrap(item.text, columns - 2), THINK_LINES)) {
        lines.push({ text: `∴ ${text}`, tone: 'think' })
      }
    } else {
      const rows = capped(wrap(`依頼: ${item.text}`, columns), TASK_LINES)

      for (const text of rows) {
        lines.push({ text, tone: 'task' })
      }
    }
  }

  flush()

  return lines
}

// Which rows of `count` a window of `room` shows: from `top`, or the newest
// when `top` is null; `maxTop` is the last place a window may start.
export const windowOf = (
  count: number,
  room: number,
  top: number | null,
): { start: number; maxTop: number } => {
  const maxTop = Math.max(0, count - Math.max(1, room))

  return { start: top === null ? maxTop : Math.min(Math.max(0, top), maxTop), maxTop }
}

// Where the window starts after a page key; null once it reaches the newest.
export const scrolled = (
  top: number | null,
  maxTop: number,
  by: number,
): number | null => {
  const next = (top ?? maxTop) + by

  return next >= maxTop ? null : Math.max(0, next)
}

// What the pane computes, apart from the engine: no `$` here, so every
// function is tested as plain data in, plain data out.
import type { AgentRow, AgentState, FeedItem } from '../types'

export const KEPT_AGENTS = 50
export const KEPT_ITEMS = 200
// The colors a heading is drawn in, one an agent: told apart at a glance on a
// dark and on a light terminal, and none the red or green a state is drawn in.
export const HUES = [
  '#3fb8d0',
  '#d18adf',
  '#d9a441',
  '#6c9bf5',
  '#e8825a',
  '#4fbf9f',
] as const

// The fewest rows a section of the pane takes: its heading, the row that says
// what it waits on, and three of history.
export const SECTION_MIN = 5

const DESCRIPTION_CHARS = 80
const HEADLINE_CHARS = 200
const SAY_CHARS = 4_000
// A call has a row to itself, cut to the pane's width where it is drawn.
const SUBJECT_CHARS = 160
const ERROR_CHARS = 160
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
    hint: 'Option+↑↓ 切替',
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
  // The page keys alone are the transcript's at the prompt: with Option
  // they scroll the selected section.
  {
    act: 'older',
    site: 'prompt',
    key: 'pageup',
    meta: true,
    label: 'Option+PgUp',
    does: '選択中の履歴を古いほうへスクロールする',
    hint: '',
  },
  {
    act: 'newer',
    site: 'prompt',
    key: 'pagedown',
    meta: true,
    label: 'Option+PgDn',
    does: '選択中の履歴を新しいほうへスクロールする',
    hint: 'Option+PgUp/PgDn スクロール',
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
    does: '選択中の履歴を古いほうへスクロールする',
    hint: '',
  },
  {
    act: 'newer',
    site: 'pane',
    key: 'pagedown',
    meta: false,
    label: 'PgDn',
    does: '選択中の履歴を新しいほうへスクロールする',
    hint: 'PgUp/PgDn スクロール',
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
}

const COMMANDS = [
  ['/mimamori', 'ペインを開く・閉じる'],
  ['/mimamori focus', 'ペインにキー操作を渡す（Esc でプロンプトへ戻る）'],
  ['/mimamori keys', 'この一覧を表示する'],
  ['/mimamori next', '次のエージェントを選ぶ（prev で前へ）'],
  ['/mimamori older', '選択中の履歴を古いほうへスクロールする（newer で新しいほうへ）'],
] as const

export const COMMAND_WORDS = ['keys', 'focus', ...Object.keys(COMMAND_ACTS)]

// What `/mimamori keys` prints.
export const keysHelp = (): string => {
  const rows = (site: Binding['site']): string[] =>
    BINDINGS.filter(one => one.site === site).map(
      one => `  ${one.label.padEnd(13)}${one.does}`,
    )

  return [
    'mimamori のキー操作',
    '',
    'プロンプトにいるとき',
    ...rows('prompt'),
    '',
    'ペインにフォーカスがあるとき',
    ...rows('pane'),
    `  ${'Esc'.padEnd(13)}プロンプトへ戻る`,
    '',
    'コマンド',
    ...COMMANDS.map(([name, does]) => `  ${name.padEnd(17)}${does}`),
  ].join('\n')
}

// The pane's last row: the keys that work where the keyboard is now.
export const hintLine = (isFocused: boolean): string => {
  const hints = BINDINGS.filter(
    one => one.site === (isFocused ? 'pane' : 'prompt') && one.hint !== '',
  ).map(one => one.hint)

  return [...hints, isFocused ? 'Esc 戻る' : '/mimamori keys'].join(' · ')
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
  model?: string
  effort?: string | number
}

// A model id as the heading shows it: `claude-opus-5-5-20260101` is `opus-5-5`.
export const modelName = (id: string | undefined): string =>
  (id ?? '')
    .replace(/^.*\//, '')
    .replace(/^([a-z]+\.)*claude-/, '')
    .replace(/-\d{8}.*$/, '')
    .replace(/\[.*\]$/, '')

// `opus-5-5 · high`: what the heading says after the task; '' with neither.
export const engineOf = (row: Pick<AgentRow, 'model' | 'effort'>): string =>
  [row.model, row.effort].filter(part => part !== '').join(' · ')

export const stateOf = (status: string): AgentState => {
  if (status === 'completed') {
    return 'done'
  }

  if (status === 'failed' || status === 'killed') {
    return 'failed'
  }

  return status === 'waiting' || status === 'idle' ? 'waiting' : 'running'
}

export const isLive = (row: Pick<AgentRow, 'state'>): boolean =>
  row.state === 'running' || row.state === 'waiting'

// The rows after a reading of the engine's list. An agent the engine has
// dropped keeps its row, as ended; the oldest ended rows go past the bound.
export const mergeRoster = (
  previous: readonly AgentRow[],
  snapshots: readonly AgentSnapshot[],
  at: number,
): AgentRow[] => {
  const known = new Map(previous.map(row => [row.id, row]))
  // The colors the live agents wear: a new one takes one that is free.
  const worn = new Set(
    snapshots.flatMap(one => {
      const old = known.get(one.id)
      const isLiveNow = isLive({ state: stateOf(one.status) })

      return old !== undefined && isLiveNow ? [old.hue] : []
    }),
  )
  let given = previous.length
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
    let hue = old?.hue

    if (hue === undefined) {
      const free = HUES.findIndex((_, index) => !worn.has(index))
      // With every color worn, they go round again.
      hue = free === -1 ? given % HUES.length : free
      worn.add(hue)
      given += 1
    }
    const description = oneLine(one.description, DESCRIPTION_CHARS)
    const label = firstLine(one.label, HEADLINE_CHARS)

    rows.push({
      id: one.id,
      parentId: one.parentId ?? null,
      type: one.type,
      description,
      model: modelName(one.model),
      effort: one.effort === undefined ? '' : String(one.effort),
      state,
      // Without a summary of its own the engine's label is the description.
      progress: label === description ? '' : label,
      headline: old?.headline ?? '',
      startedAt: one.startTime,
      hue,
      endedAt: isEnded ? (old?.endedAt ?? at) : null,
      lastActiveAt: old?.lastActiveAt ?? one.startTime,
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

export type Section = { entry: Entry; room: number }
export type Sections = { shown: Section[]; hiddenLive: number }

// Splits `rows` rows evenly among the live agents, a section each: a heading
// and `room` rows of history. When they are too many for SECTION_MIN rows
// each, the first ones show, one row counts the rest, and the selected one
// is never among the rest.
export const sectionsOf = (
  live: readonly Entry[],
  rows: number,
  selectedId: string | null,
): Sections => {
  if (live.length === 0) {
    return { shown: [], hiddenLive: 0 }
  }

  let kept = [...live]
  const fits = Math.max(1, Math.floor(rows / SECTION_MIN))

  if (live.length > fits) {
    // One row goes to the count of those left out.
    const count = Math.max(1, Math.floor((rows - 1) / SECTION_MIN))
    const ids = new Set(live.slice(0, count).map(entry => entry.row.id))

    if (selectedId !== null && !ids.has(selectedId)) {
      const last = live[count - 1]

      if (last !== undefined && live.some(entry => entry.row.id === selectedId)) {
        ids.delete(last.row.id)
        ids.add(selectedId)
      }
    }

    kept = live.filter(entry => ids.has(entry.row.id))
  }

  const hiddenLive = live.length - kept.length
  const available = rows - (hiddenLive > 0 ? 1 : 0)
  const share = Math.floor(available / kept.length)
  const spare = available - share * kept.length

  return {
    shown: kept.map((entry, index) => ({
      entry,
      room: Math.max(1, share - 1 + (index < spare ? 1 : 0)),
    })),
    hiddenLive,
  }
}

// `完了 3 · 失敗 1`: the agents that ended, which the pane no longer shows.
export const endedLine = (rows: readonly AgentRow[]): string => {
  const done = rows.filter(row => row.state === 'done').length
  const failed = rows.filter(row => row.state === 'failed').length

  return [done > 0 ? `完了 ${done}` : '', failed > 0 ? `失敗 ${failed}` : '']
    .filter(part => part !== '')
    .join(' · ')
}

// What a row says of its agent: the engine's summary, else what it last
// said, else the task it was given.
export const rowText = (row: AgentRow): string =>
  row.progress || row.headline || row.description

// ----------------------------------------------------------- selection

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
      } else if (
        block.type === 'tool_use' &&
        typeof block.id === 'string' &&
        !next.some(one => one.kind === 'tool' && one.id === block.id)
      ) {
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

        // A history read back from the saved transcript may hold the task
        // already, when the row that gave it arrives after the reading.
        if (text !== '' && !next.some(one => one.kind === 'task' && one.text === text)) {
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

// The tools that only look: a run of calls to one of them is one row. Any
// other tool, one the mod does not know among them, has a row a call.
const FOLDED: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'WebFetch',
  'WebSearch',
])
const IN_FLIGHT = ' …実行中'

// Calls to one tool as one row: `▸ Read loader/kind.go, loader/loader.go, +4`.
// As many of their subjects as the row holds, then the count of the rest; a
// call still in flight marks the row's end.
const callsLine = (calls: readonly ToolItem[], columns: number): string => {
  const tail = calls.some(call => !call.isDone) ? IN_FLIGHT : ''
  let text = `  ▸ ${calls[0]?.tool ?? 'tool'}`
  let shown = 0

  for (const call of calls) {
    if (call.subject === '') {
      continue
    }

    const next = `${text}${shown === 0 ? ' ' : ', '}${call.subject}`
    const rest = calls.length - shown - 1
    const more = rest > 0 ? `, +${rest}` : ''

    // The first subject always shows, cut to the row if it must be.
    if (shown > 0 && widthOf(`${next}${more}${tail}`) > columns) {
      break
    }

    text = next
    shown += 1
  }

  const left = calls.length - shown

  if (shown === 0 && calls.length > 1) {
    text += ` ×${calls.length}`
  } else if (shown > 0 && left > 0) {
    text += `, +${left}`
  }

  return `${fit(text, columns - widthOf(tail))}${tail}`
}

// The calls no words have followed and no result has answered: what the
// agent waits on now.
const pendingOf = (items: readonly FeedItem[]): ToolItem[] => {
  const pending: ToolItem[] = []

  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]

    if (item === undefined || item.kind !== 'tool') {
      break
    }

    if (!item.isDone) {
      pending.unshift(item)
    }
  }

  return pending
}

export type Status = { text: string; failures: number }

// The row under a heading: what the agent waits on and for how long (a call
// in flight, or the model's next words), and how many calls in a row have
// failed up to now. The time is since a row last reached its conversation.
export const statusOf = (
  items: readonly FeedItem[],
  row: Pick<AgentRow, 'state' | 'lastActiveAt'>,
  at: number,
): Status => {
  let failures = 0

  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]

    if (item === undefined || item.kind !== 'tool' || !item.isDone) {
      continue
    }

    if (item.error === null) {
      break
    }

    failures += 1
  }

  // One that waits for a message stands still as it should: no time to tell.
  if (row.state === 'waiting') {
    return { text: '待機中', failures }
  }

  const since = elapsed(Math.max(0, at - row.lastActiveAt))
  const pending = pendingOf(items)
  const [first] = pending

  if (first === undefined) {
    return { text: `応答待ち ${since}`, failures }
  }

  const others = pending.length > 1 ? ` ほか ${pending.length - 1} 件` : ''

  return { text: `${first.tool}${others} 実行中 ${since}`, failures }
}

// The history as rows of the detail section, `columns` cells wide: the
// agent's words whole, a row for each tool call between them (a run of calls
// to one tool that only looks is one row), and of a call's result only an
// error, under the row of its call.
export const linesOf = (items: readonly FeedItem[], columns: number): Line[] => {
  const lines: Line[] = []
  let run: ToolItem[] = []

  const flush = (): void => {
    if (run.length === 0) {
      return
    }

    lines.push({ text: callsLine(run, columns), tone: 'tool' })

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
      const [head] = run

      if (head !== undefined && (head.tool !== item.tool || !FOLDED.has(item.tool))) {
        flush()
      }

      run.push(item)

      continue
    }

    flush()

    // A step is the agent's words and the calls that follow them: an empty
    // row parts it from the step before.
    const last = lines.at(-1)

    if (last !== undefined && (last.tone === 'tool' || last.tone === 'error')) {
      lines.push({ text: '', tone: 'say' })
    }

    if (item.kind === 'say') {
      for (const text of wrap(item.text, columns)) {
        lines.push({ text, tone: 'say' })
      }
    } else if (item.kind === 'think') {
      // The mark leads the thought once; the rows it runs on to stand under it.
      const rows = capped(wrap(item.text, columns - 2), THINK_LINES)

      rows.forEach((text, index) => {
        lines.push({ text: `${index === 0 ? '∴' : ' '} ${text}`, tone: 'think' })
      })
    } else {
      // The heading names the task already: of its text one row is enough.
      lines.push({ text: fit(oneLine(`依頼: ${item.text}`, 400), columns), tone: 'task' })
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

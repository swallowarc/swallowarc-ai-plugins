import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, AgentState, Feeds } from '../types'
import {
  BINDINGS,
  HUES,
  COMMAND_ACTS,
  COMMAND_WORDS,
  applyBlocks,
  elapsed,
  endedLine,
  engineOf,
  headlineOf,
  hintLine,
  isLive,
  itemsOf,
  keysHelp,
  linesOf,
  mergeRoster,
  ordered,
  rowText,
  scrolled,
  sectionsOf,
  statusOf,
  stepSelection,
  windowOf,
} from './model'
import type { Act, Binding, Entry, Tone } from './model'

const PANE = 'mimamori'
const TITLE = 'mimamori'
// How many saved messages a first look at an agent reads back.
const READ_LAST = 30
// The most rows the pane takes when it sits inline above the prompt.
const INLINE_ROWS = 18
const BAND_ROWS = 4

const NO_FEEDS: Feeds = {}

// Change a tag when the value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const agents = atom({ plugin: 'mimamori', key: 'agents' } as const, [], {
  shape: 'agents-4',
})
// The history of every live agent, built from the rows appended to its
// conversation. An agent that ends leaves it: the pane shows the live ones.
const feeds = atom({ plugin: 'mimamori', key: 'feeds' } as const, NO_FEEDS, {
  shape: 'feeds-1',
})
const selection = atom(
  { plugin: 'mimamori', key: 'selection' } as const,
  { agentId: null, top: null },
  { shape: 'selection-2' },
)
// The clock the pane draws elapsed times from, ticked while an agent runs.
const now = atom({ plugin: 'mimamori', key: 'now' } as const, 0)

const MARKS: Record<AgentState, { glyph: string; color: string }> = {
  running: { glyph: '●', color: 'success' },
  waiting: { glyph: '◐', color: 'warning' },
  done: { glyph: '✓', color: 'inactive' },
  failed: { glyph: '✗', color: 'error' },
}

const TONES: Record<Tone, { color?: string; dimColor?: boolean }> = {
  say: {},
  // An agent's thinking is most of what it says while it works: drawn as
  // its words are, so the dim rows of calls set the steps apart.
  think: {},
  task: { dimColor: true },
  tool: { dimColor: true },
  error: { color: 'error' },
}

// What the key hooks need at once, kept from the last drawing: a key waits
// 50 ms for its answer, too short to read the state first.
const drawn = { agents: 0, page: 10, maxTop: 0 }

let ticker: { cancel: () => void } | null = null
// True once the person closed the pane by hand: it stays shut until asked for.
let isDismissed = false
// True while the pane is open only because an agent started: it closes again
// once none is live. One the person asked for stays.
let isOpenedUnasked = false
let chain: Promise<void> = Promise.resolve()

// Runs the pane's own work one piece after another, apart from the hook that
// started it: the session never waits on the pane, and a failure stays here.
const later = (
  $: EngineInterface,
  label: string,
  work: () => Promise<void>,
): Promise<void> => {
  chain = chain.then(work).catch((error: unknown) => {
    try {
      $.ui.log(`${label}: ${String(error)}`, { to: 'debug' })
    } catch {
      // Nothing more to tell.
    }
  })

  return chain
}

const liveOf = (rows: readonly AgentRow[]): Entry[] =>
  ordered(rows).filter(entry => isLive(entry.row))

const isPlaced = async ($: EngineInterface): Promise<boolean> =>
  (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)

// Keeps the selection on a live agent: the first one when the selected one
// has ended, none when none is live.
const settle = async (
  $: EngineInterface,
  rows: readonly AgentRow[],
): Promise<void> => {
  const live = liveOf(rows)
  const current = await read($, selection)

  if (live.some(entry => entry.row.id === current.agentId)) {
    return
  }

  const first = live[0]?.row.id ?? null

  if (first !== current.agentId) {
    await update($, selection, () => ({ agentId: first, top: null }))
  }
}

// Holds a history for each live agent and for no other. One the mod has not
// watched from its start (a reload, an install mid-session) is read back
// from what the session saved; one that cannot be read starts empty.
const gather = async (
  $: EngineInterface,
  rows: readonly AgentRow[],
): Promise<void> => {
  const live = new Set(rows.filter(isLive).map(row => row.id))
  const held = await read($, feeds)
  const missing = [...live].filter(id => held[id] === undefined)

  if (missing.length === 0 && Object.keys(held).every(id => live.has(id))) {
    return
  }

  const readBack: Feeds = {}

  for (const id of missing) {
    const found = await $.session.messages({ agentId: id, last: READ_LAST })
    readBack[id] = 'deny' in found ? [] : itemsOf(found)
  }

  await update($, feeds, current => {
    const next: Feeds = {}

    for (const id of live) {
      // A row may have been appended while the read was under way.
      next[id] = current[id] ?? readBack[id] ?? []
    }

    return next
  })
}

// Closes a pane that only an agent's start opened, once no agent is live.
const rest = async ($: EngineInterface): Promise<void> => {
  if (!isOpenedUnasked || (await read($, agents)).some(isLive)) {
    return
  }

  isOpenedUnasked = false

  if (await isPlaced($)) {
    await $.ui.close({ id: PANE })
  }
}

const tick = ($: EngineInterface): void => {
  if (ticker !== null) {
    return
  }

  ticker = $.clock.every(1_000, () => {
    void later($, 'tick', async () => {
      const rows = await read($, agents)

      if (rows.some(row => row.state === 'running')) {
        await sync($)
      } else {
        ticker?.cancel()
        ticker = null
        await rest($)
      }
    })
  })
}

// Reads the engine's list of agents into the rows.
const sync = async ($: EngineInterface): Promise<AgentRow[]> => {
  const listed = await $.agent.list()
  const at = await $.clock.now()
  const rows = mergeRoster(await read($, agents), listed, at)

  await update($, agents, () => rows)
  await update($, now, () => at)
  await gather($, rows)
  await settle($, rows)

  if (rows.some(row => row.state === 'running')) {
    tick($)
  }

  return rows
}

type Appended = {
  agentId: string
  type: string
  isMeta: boolean
  content: readonly { type: string; [field: string]: unknown }[]
}

// One row appended to an agent's conversation: its history grows and its
// row says what it last said.
const record = async ($: EngineInterface, row: Appended): Promise<void> => {
  const id = row.agentId
  let rows = await read($, agents)

  if (!rows.some(one => one.id === id)) {
    rows = await sync($)
  }

  const at = await $.clock.now()
  const headline = row.type === 'assistant' ? headlineOf(row.content) : ''

  await update($, agents, list =>
    list.map(one =>
      one.id === id
        ? {
            ...one,
            lastActiveAt: at,
            headline: headline === '' ? one.headline : headline,
          }
        : one,
    ),
  )

  // An agent that has ended, or that the engine does not list, has no section.
  if (rows.some(one => one.id === id && isLive(one))) {
    await update($, feeds, all => ({
      ...all,
      [id]: applyBlocks(all[id] ?? [], row.type, row.content, row.isMeta),
    }))
  }
}

const act = async ($: EngineInterface, what: Act): Promise<void> => {
  if (what === 'older' || what === 'newer') {
    const by = what === 'older' ? -drawn.page : drawn.page

    await update($, selection, current => ({
      ...current,
      top: scrolled(current.top, drawn.maxTop, by),
    }))

    return
  }

  const current = await read($, selection)
  const target = stepSelection(
    liveOf(await read($, agents)),
    current.agentId,
    what === 'next' ? 1 : -1,
  )

  if (target !== null && target !== current.agentId) {
    await update($, selection, () => ({ agentId: target, top: null }))
  }
}

// Whether the mod takes the key: it does when the key is bound there and an
// agent is listed. Otherwise the key is the engine's, as it always was.
const press = (
  $: EngineInterface,
  site: Binding['site'],
  key: string,
  isMeta: boolean,
): boolean => {
  const binding = BINDINGS.find(
    one => one.site === site && one.key === key && one.meta === isMeta,
  )

  if (binding === undefined || drawn.agents === 0) {
    return false
  }

  void later($, 'key', () => act($, binding.act))

  return true
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'mimamori',
      description:
        'サブエージェントの見守りペインを開閉する（keys でキー操作の一覧）',
      argumentHint: `[${COMMAND_WORDS.join('|')}]`,
      // The pane is for watching a turn under way: the command runs in one.
      immediate: true,
    })

    return next(e)
  })

  on('command.run', { command: 'mimamori' }, async ($, e) => {
    const argument = e.args.trim()

    if (argument === 'keys') {
      return { text: keysHelp() }
    }

    if (argument !== '' && !COMMAND_WORDS.includes(argument)) {
      return {
        text: `mimamori: 「${argument}」は使えません。使える引数は ${COMMAND_WORDS.join('、')} です。`,
      }
    }

    const asked = COMMAND_ACTS[argument]

    if (asked !== undefined) {
      await later($, 'command', async () => {
        await sync($)
        await act($, asked)
      })
      const chosen = await read($, selection)
      const row = (await read($, agents)).find(one => one.id === chosen.agentId)

      if (row === undefined) {
        return { text: 'mimamori: 稼働中のサブエージェントはいません。' }
      }

      return { text: `mimamori: ${row.type} ${row.description}` }
    }

    await later($, 'command', async () => {
      await sync($)
    })

    isOpenedUnasked = false

    if (argument === 'focus') {
      isDismissed = false
      await $.ui.open({ id: PANE, title: TITLE, focus: true })

      return { text: 'ペインにキー操作を渡しました。Esc でプロンプトに戻ります。' }
    }

    if (await isPlaced($)) {
      isDismissed = true
      await $.ui.close({ id: PANE })

      return { text: '見守りペインを閉じました。' }
    }

    isDismissed = false
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: '見守りペインを開きました。キー操作は /mimamori keys で確認できます。' }
  })

  on('ui.close', ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') {
      isDismissed = true
    }

    return next(e)
  })

  // Each hook below passes the event on untouched and answers what the engine
  // answered: the pane only watches, and its own work runs apart (`later`).

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)

    if (spawned.deny === undefined) {
      void later($, 'spawn', async () => {
        await sync($)
      })

      if (!isDismissed) {
        // Unasked, the engine places it only where it is a sidebar: from 144
        // columns. Narrower, the band above the prompt stands in. A headless
        // run has no surface to draw on, and nothing is opened there.
        void (async () => {
          if ((await $.session.surfaces()).length === 0) {
            return
          }

          if (!(await isPlaced($))) {
            isOpenedUnasked = true
          }

          await $.ui.open({ id: PANE, title: TITLE })
        })().catch(() => {})
      }
    }

    return spawned
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId !== undefined) {
      void later($, 'turn.start', async () => {
        await sync($)
      })
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)

    if (e.agentId !== undefined) {
      void later($, 'turn.complete', async () => {
        await sync($)
        await rest($)
      })
    }

    return ended
  })

  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    const { agentId, message } = e

    if (
      agentId !== undefined &&
      (message.type === 'user' || message.type === 'assistant')
    ) {
      const row: Appended = {
        agentId,
        type: message.type,
        isMeta: message.isMeta === true,
        content: message.content,
      }

      void later($, 'append', () => record($, row))
    }

    return stored
  })

  // `/clear`, `/resume` and a rewind swap the conversation: its agents go.
  on('session.load', async ($, e, next) => {
    const loaded = await next(e)

    if ('skip' in loaded) {
      return loaded
    }

    void later($, 'load', async () => {
      await update($, agents, () => [])
      await update($, selection, () => ({ agentId: null, top: null }))
      await update($, feeds, () => NO_FEEDS)
    })

    return loaded
  })

  // One hook a key, its matcher spelled out so the engine can read which keys
  // the mod takes. The keys are BINDINGS' own: a key added there needs its
  // hook added here by hand, and no test holds the two together.
  on('ui.key', { component: 'Prompt', key: 'down' }, ($, e, next) =>
    press($, 'prompt', 'down', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Prompt', key: 'up' }, ($, e, next) =>
    press($, 'prompt', 'up', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Prompt', key: 'pageup' }, ($, e, next) =>
    press($, 'prompt', 'pageup', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Prompt', key: 'pagedown' }, ($, e, next) =>
    press($, 'prompt', 'pagedown', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Pane', requestId: 'mimamori', key: 'down' }, ($, e, next) =>
    press($, 'pane', 'down', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Pane', requestId: 'mimamori', key: 'up' }, ($, e, next) =>
    press($, 'pane', 'up', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Pane', requestId: 'mimamori', key: 'pageup' }, ($, e, next) =>
    press($, 'pane', 'pageup', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Pane', requestId: 'mimamori', key: 'pagedown' }, ($, e, next) =>
    press($, 'pane', 'pagedown', e.meta === true) ? {} : next(e),
  )

  // The pane: the live agents at once, the rows split evenly among them.
  // Each has a heading, a row that says what it waits on and, beneath, the
  // latest of what it said and did.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const rows = await read($, agents)
    const chosen = await read($, selection)
    const histories = await read($, feeds)
    const at = await read($, now)
    const columns = Math.max(20, e.props.bodyColumns)
    const hint = hintLine(e.props.isFocused)
    const live = liveOf(rows)
    const ended = endedLine(rows)
    drawn.agents = live.length

    if (live.length === 0) {
      return (
        <Box flexDirection="column">
          <Text dimColor>
            {rows.length === 0
              ? 'サブエージェントはまだいません。'
              : '稼働中のサブエージェントはいません。'}
          </Text>
          {ended !== '' && <Text dimColor>{ended}</Text>}
          <Text dimColor wrap="truncate-end">
            {hint}
          </Text>
        </Box>
      )
    }

    const total = Math.max(
      8,
      e.props.placement === 'inline'
        ? Math.min(e.props.scroll.bodyRows, INLINE_ROWS)
        : e.props.scroll.bodyRows,
    )
    // The hint takes a row, and the count of the ended ones another.
    const { shown, hiddenLive } = sectionsOf(
      live,
      total - 1 - (ended === '' ? 0 : 1),
      chosen.agentId,
    )
    const tail = [hiddenLive > 0 ? `ほか ${hiddenLive} 件稼働中` : '', ended]
      .filter(part => part !== '')
      .join(' · ')

    return (
      <Box flexDirection="column">
        {shown.map(({ entry, room: share }, index) => {
          const { row, depth } = entry
          // A rule parts it from the section above, out of its own rows, and
          // the row under the heading says what it waits on.
          const hasRule = index > 0
          const room = Math.max(1, share - 1 - (hasRule ? 1 : 0))
          const engine = engineOf(row)
          const hue = HUES[row.hue % HUES.length]
          const mark = MARKS[row.state]
          const isSelected = row.id === chosen.agentId
          const history = histories[row.id] ?? []
          const status = statusOf(history, row, at)
          const lines = linesOf(history, columns)
          const { start, maxTop } = windowOf(
            lines.length,
            room,
            isSelected ? chosen.top : null,
          )
          const body = lines.slice(start, start + room)
          const behind = maxTop - start

          if (isSelected) {
            drawn.page = Math.max(1, room - 1)
            drawn.maxTop = maxTop
          }

          return (
            <Box flexDirection="column">
              {hasRule && <Text dimColor>{'─'.repeat(columns)}</Text>}
              <Text wrap="truncate-end">
                <Text color="claude">{isSelected ? '▸' : ' '}</Text>
                {'  '.repeat(depth)}
                <Text color={mark.color}>{mark.glyph}</Text>{' '}
                {isSelected ? (
                  <Text weight="bold" backgroundColor={hue} color="#101010">
                    {row.type}
                  </Text>
                ) : (
                  <Text weight="bold" color={hue}>
                    {row.type}
                  </Text>
                )}
                {row.state === 'waiting' ? ' 待機' : ''}{' '}
                <Text dimColor>
                  {elapsed(Math.max(at, row.startedAt) - row.startedAt)}
                </Text>{' '}
                <Text color={hue}>{row.description}</Text>
                {engine !== '' && <Text dimColor> · {engine}</Text>}
                {behind > 0 ? ` ↓あと ${behind} 行` : ''}
              </Text>
              <Text wrap="truncate-end">
                <Text dimColor>
                  {'   '}
                  {'  '.repeat(depth)}
                  {status.text}
                </Text>
                {status.failures > 0 && (
                  <Text color="error"> · ✗×{status.failures}</Text>
                )}
              </Text>
              {body.length === 0 && <Text dimColor>（まだ発言はありません）</Text>}
              {body.map(line => (
                <Text wrap="truncate-end" {...TONES[line.tone]}>
                  {line.text === '' ? ' ' : line.text}
                </Text>
              ))}
              {/* Each section keeps its rows, so the ones below do not move. */}
              {Array.from(
                { length: room - Math.max(1, body.length) },
                () => (
                  <Text> </Text>
                ),
              )}
            </Box>
          )
        })}
        {tail !== '' && (
          <Text dimColor wrap="truncate-end">
            {tail}
          </Text>
        )}
        <Text dimColor wrap="truncate-end">
          {hint}
        </Text>
      </Box>
    )
  })

  // The band above the prompt: the live agents, a row each, while no pane
  // shows them (a terminal too narrow for the pane to open by itself).
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const rows = await read($, agents)
    const live = liveOf(rows)
    drawn.agents = live.length

    if (e.props.hasSurvey || live.length === 0 || (await isPlaced($))) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)
    const at = await read($, now)
    const shown = live.slice(0, BAND_ROWS)
    const ended = endedLine(rows)
    const tail = [
      live.length > shown.length ? `ほか ${live.length - shown.length} 件稼働中` : '',
      ended,
      '/mimamori で詳細',
      '/mimamori keys',
    ]
      .filter(part => part !== '')
      .join(' · ')

    return (
      <Box flexDirection="column">
        {shown.map(({ row }) => {
          const mark = MARKS[row.state]

          return (
            <Text wrap="truncate-end">
              <Text color={mark.color}>{mark.glyph}</Text>{' '}
              <Text weight="bold" color={HUES[row.hue % HUES.length]}>
                {row.type}
              </Text>
              {row.state === 'waiting' ? ' 待機' : ''}{' '}
              <Text dimColor>{elapsed(Math.max(at, row.startedAt) - row.startedAt)}</Text>{' '}
              {rowText(row)}
            </Text>
          )
        })}
        <Text dimColor wrap="truncate-end">
          {tail}
        </Text>
      </Box>
    )
  })
}

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, AgentState, Feed, FeedItem } from '../types'
import {
  BINDINGS,
  DETAIL_ROWS,
  COMMAND_ACTS,
  COMMAND_WORDS,
  applyBlocks,
  elapsed,
  fold,
  foldedLine,
  followTarget,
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
  stepSelection,
  windowOf,
} from './model'
import type { Act, Binding, Tone } from './model'

const PANE = 'mimamori'
const TITLE = 'mimamori'
// How many saved messages a first look at an agent reads back.
const READ_LAST = 30
// The most rows the pane takes when it sits inline above the prompt.
const INLINE_ROWS = 18
const BAND_ROWS = 4

const NO_FEED: Feed = { agentId: null, items: [], note: null }

// Change a tag when the value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const agents = atom({ plugin: 'mimamori', key: 'agents' } as const, [], {
  shape: 'agents-1',
})
const feed = atom({ plugin: 'mimamori', key: 'feed' } as const, NO_FEED, {
  shape: 'feed-2',
})
const selection = atom(
  { plugin: 'mimamori', key: 'selection' } as const,
  { agentId: null, isFollowing: true, top: null },
  { shape: 'selection-1' },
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
  think: { dimColor: true },
  task: { dimColor: true },
  tool: { dimColor: true },
  error: { color: 'error' },
}

// Every agent's history, built from the rows appended to its conversation.
// The module's own: a reload empties it, and a look at an agent it no longer
// holds reads the saved transcript back.
const feeds = new Map<string, FeedItem[]>()

// What the key hooks need at once, kept from the last drawing: a key waits
// 50 ms for its answer, too short to read the state first.
const drawn = { agents: 0, page: 10, maxTop: 0 }

let ticker: { cancel: () => void } | null = null
// True once the person closed the pane by hand: it stays shut until asked for.
let isDismissed = false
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

// Shows `id` in the detail section, reading its history back when the module
// holds none.
const choose = async (
  $: EngineInterface,
  id: string | null,
  isFollowing: boolean,
): Promise<void> => {
  await update($, selection, () => ({ agentId: id, isFollowing, top: null }))

  if (id === null) {
    await update($, feed, () => NO_FEED)

    return
  }

  await update($, agents, list =>
    list.map(row => (row.id === id ? { ...row, hasUnread: false } : row)),
  )

  const held = feeds.get(id)

  if (held !== undefined) {
    await update($, feed, () => ({ agentId: id, items: held, note: null }))

    return
  }

  const found = await $.session.messages({ agentId: id, last: READ_LAST })

  if ('deny' in found) {
    // One still at work has only said nothing yet; one that ended is beyond
    // reading. Not kept: the next look tries again, and a row appended starts it.
    const row = (await read($, agents)).find(one => one.id === id)
    const note =
      row !== undefined && isLive(row)
        ? null
        : '履歴を読めません（このセッションから会話を読めないエージェントです）。'
    await update($, feed, () => ({ agentId: id, items: [], note }))

    return
  }

  // A row may have been appended while the read was under way.
  const items = feeds.get(id) ?? itemsOf(found)
  feeds.set(id, items)
  await update($, feed, () => ({ agentId: id, items, note: null }))
}

// Moves the selection where auto-follow wants it, or off an agent that is
// no longer listed.
const settle = async (
  $: EngineInterface,
  rows: readonly AgentRow[],
  at: number,
): Promise<void> => {
  const current = await read($, selection)
  const isListed = rows.some(row => row.id === current.agentId)

  if (!current.isFollowing && isListed) {
    return
  }

  const target = followTarget(rows, isListed ? current.agentId : null, at)

  if (target !== current.agentId || !current.isFollowing) {
    await choose($, target, true)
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
      }
    })
  })
}

// Reads the engine's list of agents into the rows.
const sync = async ($: EngineInterface): Promise<AgentRow[]> => {
  const listed = await $.agent.list()
  const at = await $.clock.now()
  const rows = mergeRoster(await read($, agents), listed, at)
  const ids = new Set(rows.map(row => row.id))

  for (const id of feeds.keys()) {
    if (!ids.has(id)) {
      feeds.delete(id)
    }
  }

  await update($, agents, () => rows)
  await update($, now, () => at)
  await settle($, rows, at)

  if (rows.some(row => row.state === 'running')) {
    tick($)
  }

  return read($, agents)
}

type Appended = {
  agentId: string
  type: string
  isMeta: boolean
  content: readonly { type: string; [field: string]: unknown }[]
}

// One row appended to an agent's conversation: its history grows, its row
// says what it last said, and auto-follow may move to it.
const record = async ($: EngineInterface, row: Appended): Promise<void> => {
  const id = row.agentId
  const items = applyBlocks(feeds.get(id) ?? [], row.type, row.content, row.isMeta)
  feeds.set(id, items)

  let rows = await read($, agents)

  if (!rows.some(one => one.id === id)) {
    rows = await sync($)
  }

  const at = await $.clock.now()
  const selected = (await read($, selection)).agentId
  const headline = row.type === 'assistant' ? headlineOf(row.content) : ''
  const next = rows.map(one =>
    one.id === id
      ? {
          ...one,
          lastActiveAt: at,
          headline: headline === '' ? one.headline : headline,
          hasUnread: one.hasUnread || selected !== id,
        }
      : one,
  )

  await update($, agents, () => next)
  await settle($, next, at)

  if ((await read($, selection)).agentId === id) {
    await update($, feed, () => ({ agentId: id, items, note: null }))
    await update($, agents, list =>
      list.map(one => (one.id === id ? { ...one, hasUnread: false } : one)),
    )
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

  const rows = await read($, agents)

  if (what === 'follow') {
    await update($, selection, current => ({ ...current, isFollowing: true }))
    const current = await read($, selection)
    const target = followTarget(rows, current.agentId, await $.clock.now())

    if (target === current.agentId) {
      await update($, selection, one => ({ ...one, top: null }))
    } else {
      await choose($, target, true)
    }

    return
  }

  const current = await read($, selection)
  const target = stepSelection(
    ordered(rows),
    current.agentId,
    what === 'next' ? 1 : -1,
  )

  // A choice made by hand holds: auto-follow stops until asked back.
  if (target !== null) {
    await choose($, target, false)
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

const isPlaced = async ($: EngineInterface): Promise<boolean> =>
  (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)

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
        return { text: 'mimamori: サブエージェントはまだいません。' }
      }

      return {
        text: `mimamori: ${row.type} ${row.description} [${chosen.isFollowing ? '追従' : '固定'}]`,
      }
    }

    await later($, 'command', async () => {
      await sync($)
    })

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
          if ((await $.session.surfaces()).length > 0) {
            await $.ui.open({ id: PANE, title: TITLE })
          }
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
      feeds.clear()
      await update($, agents, () => [])
      await update($, selection, () => ({
        agentId: null,
        isFollowing: true,
        top: null,
      }))
      await update($, feed, () => NO_FEED)
    })

    return loaded
  })

  // One hook a key, its matcher spelled out so the engine can read which keys
  // the mod takes. The keys are BINDINGS' own: a test holds the two together.
  on('ui.key', { component: 'Prompt', key: 'down' }, ($, e, next) =>
    press($, 'prompt', 'down', e.meta === true) ? {} : next(e),
  )
  on('ui.key', { component: 'Prompt', key: 'up' }, ($, e, next) =>
    press($, 'prompt', 'up', e.meta === true) ? {} : next(e),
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
  on('ui.key', { component: 'Pane', requestId: 'mimamori', key: 'f' }, ($, e, next) =>
    press($, 'pane', 'f', e.meta === true) ? {} : next(e),
  )

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const rows = await read($, agents)
    const chosen = await read($, selection)
    const history = await read($, feed)
    const at = await read($, now)
    const columns = Math.max(20, e.props.bodyColumns)
    const hint = hintLine(e.props.isFocused)
    const entries = ordered(rows)
    drawn.agents = entries.length

    if (entries.length === 0) {
      return (
        <Box flexDirection="column">
          <Text dimColor>サブエージェントはまだいません。</Text>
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
    const folded = fold(
      entries,
      Math.max(3, Math.floor(total * 0.4)),
      chosen.agentId,
    )
    const more = foldedLine(folded)
    const listRows = folded.shown.length + (more === '' ? 0 : 1)
    // The rule between the sections and the hint take a row each. The
    // history keeps to its latest rows: the pane is not filled with it.
    const room = Math.min(DETAIL_ROWS, Math.max(1, total - listRows - 2))
    const selected = rows.find(row => row.id === chosen.agentId)
    const items = history.agentId === chosen.agentId ? history.items : []
    const lines = linesOf(items, columns)
    const { start, maxTop } = windowOf(lines.length, room, chosen.top)
    drawn.page = Math.max(1, room - 1)
    drawn.maxTop = maxTop

    const state = chosen.isFollowing ? '追従' : '固定'
    const behind = maxTop - start
    const rule =
      selected === undefined
        ? '── 未選択 '
        : `── ${selected.type} ${selected.description} [${state}]${
            behind > 0 ? ` ↓あと ${behind} 行` : ''
          } `

    return (
      <Box flexDirection="column">
        {folded.shown.map(({ row, depth }) => {
          const mark = MARKS[row.state]
          const isSelected = row.id === chosen.agentId
          const span = (row.endedAt ?? Math.max(at, row.startedAt)) - row.startedAt

          return (
            <Text wrap="truncate-end">
              <Text color="claude">
                {isSelected ? '▸' : row.hasUnread ? '•' : ' '}
              </Text>
              {'  '.repeat(depth)}
              <Text color={mark.color}>{mark.glyph}</Text>{' '}
              <Text weight="bold">{row.type}</Text>
              {row.state === 'waiting' ? ' 待機' : ''}{' '}
              <Text dimColor>{elapsed(span)}</Text> {rowText(row)}
            </Text>
          )
        })}
        {more !== '' && <Text dimColor>{more}</Text>}
        <Text dimColor wrap="truncate-end">
          {rule}
        </Text>
        {lines.length === 0 && (
          <Text dimColor wrap="wrap">
            {history.agentId === chosen.agentId && history.note !== null
              ? history.note
              : '（まだ発言はありません）'}
          </Text>
        )}
        {lines.slice(start, start + room).map(line => (
          <Text wrap="truncate-end" {...TONES[line.tone]}>
            {line.text === '' ? ' ' : line.text}
          </Text>
        ))}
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
    const entries = ordered(rows)
    drawn.agents = entries.length
    const live = entries.filter(entry => isLive(entry.row))

    if (e.props.hasSurvey || live.length === 0 || (await isPlaced($))) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)
    const at = await read($, now)
    const chosen = await read($, selection)
    const shown = live.slice(0, BAND_ROWS)
    const ended = entries.length - live.length
    const tail = [
      live.length > shown.length ? `ほか ${live.length - shown.length} 件稼働中` : '',
      ended > 0 ? `${ended} 件完了` : '',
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
              <Text color="claude">{row.id === chosen.agentId ? '▸' : ' '}</Text>
              <Text color={mark.color}>{mark.glyph}</Text>{' '}
              <Text weight="bold">{row.type}</Text>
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

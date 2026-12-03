import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  BINDINGS,
  COMMAND_ACTS,
  QUIET_MS,
  applyBlocks,
  fit,
  fold,
  foldedLine,
  followTarget,
  hintLine,
  itemsOf,
  keysHelp,
  linesOf,
  subjectOf,
  mergeRoster,
  ordered,
  scrolled,
  stepSelection,
  widthOf,
  windowOf,
  wrap,
} from '../hooks/model'
import type { AgentSnapshot } from '../hooks/model'
import type { AgentRow } from '../types'

// ------------------------------------------------------------ plain data

const T0 = 1_000_000

const snapshot = (id: string, over: Partial<AgentSnapshot> = {}): AgentSnapshot => {
  const description = over.description ?? `task ${id}`

  return {
    id,
    type: 'general-purpose',
    description,
    status: 'running',
    // Without a summary of its own the engine's label is the description.
    label: description,
    startTime: T0,
    ...over,
  }
}

const row = (id: string, over: Partial<AgentRow> = {}): AgentRow => ({
  id,
  parentId: null,
  type: 'general-purpose',
  description: `task ${id}`,
  state: 'running',
  progress: '',
  headline: '',
  startedAt: T0,
  endedAt: null,
  lastActiveAt: T0,
  hasUnread: false,
  ...over,
})

const idsOf = (entries: readonly { row: AgentRow }[]): string[] =>
  entries.map(entry => entry.row.id)

test('the roster tells waiting from running and keeps a dropped agent as ended', async () => {
  const first = mergeRoster(
    [],
    [
      snapshot('a'),
      snapshot('b', { status: 'idle' }),
      snapshot('c', { status: 'waiting', label: 'reading the middleware\nmore' }),
      snapshot('d', { status: 'killed' }),
      snapshot('e', { status: 'completed' }),
    ],
    T0 + 5,
  )

  expect(first.map(one => one.state)).toEqual([
    'running',
    'waiting',
    'waiting',
    'failed',
    'done',
  ])
  // A label that only repeats the description is no progress of its own.
  expect(first[0]?.progress).toBe('')
  expect(first[2]?.progress).toBe('reading the middleware')
  expect(first[4]?.endedAt).toBe(T0 + 5)

  const second = mergeRoster(first, [snapshot('a', { status: 'completed' })], T0 + 9)

  expect(second.find(one => one.id === 'a')?.endedAt).toBe(T0 + 9)
  expect(second.find(one => one.id === 'b')?.state).toBe('done')
  expect(second.find(one => one.id === 'd')?.state).toBe('failed')
  // An end already recorded keeps its time.
  expect(second.find(one => one.id === 'e')?.endedAt).toBe(T0 + 5)
})

test('the roster drops the oldest ended agents past its bound, never a live one', async () => {
  const many = Array.from({ length: 60 }, (_, index) =>
    snapshot(`n${index}`, { status: index < 5 ? 'running' : 'completed' }),
  )
  const kept = mergeRoster([], many, T0)

  expect(kept.length).toBe(50)
  expect(kept.filter(one => one.state === 'running').length).toBe(5)
})

test('the list is a tree: live trees first, then the latest to end', async () => {
  const entries = ordered([
    row('old', { state: 'done', endedAt: T0 + 1 }),
    row('new', { state: 'done', endedAt: T0 + 9 }),
    row('lead', { startedAt: T0 + 2 }),
    row('kid2', { parentId: 'lead', startedAt: T0 + 4 }),
    row('kid1', { parentId: 'lead', startedAt: T0 + 3, state: 'done', endedAt: T0 + 5 }),
    row('grand', { parentId: 'kid1', startedAt: T0 + 4 }),
    // Its parent ended, and it still runs: the tree counts as live.
    row('parent', { state: 'done', endedAt: T0 + 2, startedAt: T0 + 1 }),
    row('child', { parentId: 'parent', startedAt: T0 + 2 }),
    row('orphan', { parentId: 'gone', startedAt: T0 + 8 }),
  ])

  expect(idsOf(entries)).toEqual([
    'parent',
    'child',
    'lead',
    'kid1',
    'grand',
    'kid2',
    'orphan',
    'new',
    'old',
  ])
  expect(entries.map(entry => entry.depth)).toEqual([0, 1, 0, 1, 2, 1, 0, 0, 0])
})

test('a list too long folds its ended agents first and keeps the selected one', async () => {
  const entries = ordered([
    row('a'),
    row('b', { startedAt: T0 + 1 }),
    row('x', { state: 'done', endedAt: T0 + 3 }),
    row('y', { state: 'done', endedAt: T0 + 2 }),
    row('z', { state: 'done', endedAt: T0 + 1 }),
  ])

  expect(fold(entries, 5, null).shown.length).toBe(5)

  const folded = fold(entries, 4, 'z')

  expect(idsOf(folded.shown)).toEqual(['a', 'b', 'z'])
  expect(foldedLine(folded)).toBe('… 2 件完了')

  const tight = fold(entries, 2, null)

  expect(idsOf(tight.shown)).toEqual(['a'])
  expect(foldedLine(tight)).toBe('… 1 件稼働中 · 3 件完了')
})

test('auto-follow leaves the current agent only once it is quiet or ended', async () => {
  const at = T0 + 10_000
  const busy = row('busy', { lastActiveAt: at - 500 })
  const quiet = row('quiet', { lastActiveAt: at - QUIET_MS })
  const fresh = row('fresh', { lastActiveAt: at - 100 })

  expect(followTarget([], null, at)).toBe(null)
  expect(followTarget([busy, fresh], null, at)).toBe('fresh')
  // Two speaking at once: the one on screen stays.
  expect(followTarget([busy, fresh], 'busy', at)).toBe('busy')
  expect(followTarget([quiet, fresh], 'quiet', at)).toBe('fresh')

  const ended = row('ended', { state: 'done', endedAt: at, lastActiveAt: at })

  expect(followTarget([ended, quiet], 'ended', at)).toBe('quiet')
  // With none live, the last to speak.
  expect(followTarget([ended, row('older', { state: 'done' })], null, at)).toBe('ended')
})

test('stepping the selection wraps in display order', async () => {
  const entries = ordered([row('a'), row('b', { startedAt: T0 + 1 }), row('c', { startedAt: T0 + 2 })])

  expect(stepSelection(entries, 'a', 1)).toBe('b')
  expect(stepSelection(entries, 'c', 1)).toBe('a')
  expect(stepSelection(entries, 'a', -1)).toBe('c')
  expect(stepSelection(entries, null, 1)).toBe('a')
  expect(stepSelection([], null, 1)).toBe(null)
})

test('appended rows become the history: words, thinking, calls and their results', async () => {
  let items = applyBlocks([], 'user', [{ type: 'text', text: 'Fix the failing test' }], false)
  items = applyBlocks(items, 'user', [{ type: 'text', text: 'a reminder' }], true)
  items = applyBlocks(
    items,
    'assistant',
    [{ type: 'thinking', thinking: 'The fixture looks stale.' }],
    false,
  )
  items = applyBlocks(
    items,
    'assistant',
    [
      { type: 'text', text: 'I will regenerate the fixture.' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm run gen' } },
      { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/a.ts' } },
    ],
    false,
  )

  expect(items.map(item => item.kind)).toEqual(['task', 'think', 'say', 'tool', 'tool'])
  expect(items[3]).toEqual({
    kind: 'tool',
    id: 't1',
    tool: 'Bash',
    subject: 'npm run gen',
    isDone: false,
    error: null,
  })

  items = applyBlocks(
    items,
    'user',
    [
      { type: 'tool_result', tool_use_id: 't1', content: 'done\n\nwrote 3 files\nextra' },
      {
        type: 'tool_result',
        tool_use_id: 't2',
        content: [{ type: 'text', text: 'ENOENT' }],
        is_error: true,
      },
    ],
    false,
  )

  expect(items[3]).toEqual({
    kind: 'tool',
    id: 't1',
    tool: 'Bash',
    subject: 'npm run gen',
    isDone: true,
    error: null,
  })
  expect(items[4]).toEqual({
    kind: 'tool',
    id: 't2',
    tool: 'Read',
    subject: 'a.ts',
    isDone: true,
    error: 'ENOENT',
  })
})

test('a saved transcript reads back as the same history', async () => {
  const items = itemsOf([
    { role: 'user', text: 'Fix the failing test', toolUses: [] },
    {
      role: 'assistant',
      text: 'Running it.',
      toolUses: [
        { tool_use_id: 't1', tool: 'Bash', input: { command: 'npm test' } },
      ],
    },
    {
      role: 'user',
      text: '',
      toolUses: [],
      toolResults: [{ tool_use_id: 't1', text: '1 failed', isError: true }],
    },
  ])

  expect(items).toEqual([
    { kind: 'task', text: 'Fix the failing test' },
    { kind: 'say', text: 'Running it.' },
    {
      kind: 'tool',
      id: 't1',
      tool: 'Bash',
      subject: 'npm test',
      isDone: true,
      error: '1 failed',
    },
  ])
})

test('rows are cut and wrapped by terminal cells, wide characters counting two', async () => {
  expect(widthOf('abc')).toBe(3)
  expect(widthOf('日本語')).toBe(6)
  expect(fit('abcdef', 6)).toBe('abcdef')
  expect(fit('abcdefg', 6)).toBe('abcde…')
  expect(widthOf(fit('日本語の文章', 7)) <= 7).toBe(true)
  expect(wrap('日本語の文章', 6)).toEqual(['日本語', 'の文章'])
  expect(wrap('one\n\n\ntwo\n', 20)).toEqual(['one', '', 'two'])

  const lines = linesOf(
    [
      { kind: 'say', text: 'hello' },
      { kind: 'tool', id: 't', tool: 'Bash', subject: 'ls', isDone: true, error: 'boom' },
      { kind: 'think', text: 'hm' },
    ],
    40,
  )

  expect(lines).toEqual([
    { text: 'hello', tone: 'say' },
    { text: '  ▸ Bash ls', tone: 'tool' },
    { text: '  ✗ Bash: boom', tone: 'error' },
    { text: '∴ hm', tone: 'think' },
  ])
})

test('a run of tool calls is one row, and a call says only what it is about', async () => {
  expect(subjectOf({ file_path: '/Users/me/repo/plugins/kata/skills/finish/SKILL.md' })).toBe(
    'finish/SKILL.md',
  )
  expect(subjectOf({ command: 'cd /Users/me/repo && grep -n kata: SKILL.md' })).toBe(
    'grep -n kata: SKILL.md',
  )
  expect(subjectOf({ command: 'x'.repeat(80) }).length).toBe(48)
  expect(subjectOf({})).toBe('')

  const call = (id: string, tool: string, subject: string) =>
    ({ kind: 'tool', id, tool, subject, isDone: true, error: null }) as const

  const lines = linesOf(
    [
      { kind: 'say', text: 'first' },
      call('a', 'Read', 'finish/SKILL.md'),
      call('b', 'Bash', 'grep one'),
      call('c', 'Bash', 'grep two'),
      { kind: 'say', text: 'second' },
      call('d', 'SubagentHandback', ''),
    ],
    60,
  )

  // The results of the calls are nowhere: only an error would show.
  expect(lines.map(line => line.text)).toEqual([
    'first',
    '  ▸ Read finish/SKILL.md · Bash ×2',
    'second',
    '  ▸ SubagentHandback',
  ])
})

test('the detail window keeps to the newest until scrolled, and returns there', async () => {
  expect(windowOf(30, 10, null)).toEqual({ start: 20, maxTop: 20 })
  expect(windowOf(5, 10, null)).toEqual({ start: 0, maxTop: 0 })
  expect(windowOf(30, 10, 99)).toEqual({ start: 20, maxTop: 20 })
  expect(scrolled(null, 20, -9)).toBe(11)
  expect(scrolled(11, 20, -99)).toBe(0)
  expect(scrolled(11, 20, 9)).toBe(null)
})

test('the key list and the hint line are made from the bindings', async () => {
  const help = keysHelp()

  for (const binding of BINDINGS) {
    expect(help).toContain(binding.label)
    expect(help).toContain(binding.does)
  }

  expect(help).toContain('/mimamori keys')
  expect(hintLine(false)).toContain('Option+↓')
  expect(hintLine(false)).toContain('/mimamori keys')
  expect(hintLine(true)).toContain('PgUp/PgDn')
  expect(hintLine(true)).toContain('Esc')
})

// ------------------------------------------------------------- the mod

const PANE = {
  plugin: 'mimamori',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'mimamori',
  props: {
    title: 'mimamori',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'mimamori',
  surface: 'terminal',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: true,
    maxRows: 8,
    bodyColumns: 60,
    scroll: { offset: 0, bodyRows: 8 },
    view: {},
  },
} as const

type World = {
  listed: AgentSnapshot[]
  isPanePlaced: boolean
  saved: Record<string, unknown>
  isListBroken: boolean
  surfaces: string[]
  clock: ReturnType<typeof mock.clock>
}

// Stands for the engine beneath the mod: each hook answers as it would.
const world = (on: On): World => {
  const w: World = {
    listed: [],
    isPanePlaced: false,
    saved: {},
    isListBroken: false,
    surfaces: ['terminal'],
    clock: mock.clock(on, { now: T0 + 60_000 }),
  }

  on('agent.list', () => {
    if (w.isListBroken) {
      throw new Error('no list')
    }

    return { value: w.listed as never }
  })
  on('command.register', () => ({ value: { command: 'mimamori' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => {
    w.isPanePlaced = true

    return { value: { isPlaced: true } }
  })
  on('ui.close', () => {
    w.isPanePlaced = false

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: w.isPanePlaced
      ? [{ id: 'mimamori', title: 'mimamori', isShown: true, isFocused: false, isPlaced: true }]
      : [],
  }))
  on('session.messages', (_, e) => ({
    value: (w.saved[(e as { agentId?: string }).agentId ?? ''] ?? {
      deny: 'not kept',
    }) as never,
  }))
  on('ui.log', () => ({ value: undefined }))
  on('session.surfaces', () => ({ value: w.surfaces as never }))

  return w
}

let rowCount = 0

// Raises one row appended to an agent's conversation, as the engine does.
const append = async (
  $: Engine,
  w: World,
  agentId: string,
  type: 'user' | 'assistant',
  content: readonly Record<string, unknown>[],
): Promise<unknown> => {
  rowCount += 1
  const stored = await $.session.append({
    message: { type, role: type, content },
    door: 'turn',
    origin: { kind: type === 'assistant' ? 'model' : 'tool' },
    uuid: `row-${rowCount}`,
    agentId,
  } as never)
  await w.clock.settle()

  return stored
}

const say = (text: string): readonly Record<string, unknown>[] => [{ type: 'text', text }]

const textsOf = async (
  $: Engine,
  target: typeof PANE | typeof BAND = PANE,
  props: Record<string, unknown> = {},
): Promise<string[]> => {
  const ui = await $.ui.mount({
    ...target,
    props: { ...target.props, ...props },
  } as never)
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return found.map(one => one.text ?? '')
}

// Runs `/mimamori <word>`: what a bound key does, asked by name.
const ask = async (
  $: Engine,
  w: World,
  word: string,
): Promise<string> => {
  const ran = await $.command.run({ command: 'mimamori', args: word } as never)
  await w.clock.settle()

  return ran.text ?? ''
}

test('an agent that speaks is listed, and its words show beneath', async ($, on) => {
  const w = world(on)

  expect((await textsOf($)).join('\n')).toContain('サブエージェントはまだいません。')

  w.listed = [
    snapshot('lead', { type: 'Explore', description: 'survey auth' }),
    snapshot('kid', { parentId: 'lead', description: 'read middleware', startTime: T0 + 1 }),
  ]
  await append($, w, 'lead', 'user', say('Survey the auth code'))
  await append($, w, 'lead', 'assistant', [
    { type: 'thinking', thinking: 'Start with the middleware.' },
  ])
  await append($, w, 'lead', 'assistant', [
    { type: 'text', text: 'session.ts validates twice.\nNext the callers.' },
    { type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'validate(' } },
  ])
  await append($, w, 'lead', 'user', [
    { type: 'tool_result', tool_use_id: 't1', content: '4 matches' },
  ])

  const texts = await textsOf($)
  const all = texts.join('\n')

  // The list: the lead selected, its latest words as its progress; the
  // child a level in.
  expect(texts.some(text => /^▸● Explore [\dms]+ session\.ts validates twice\./.test(text))).toBe(true)
  expect(texts.some(text => /^ {3}● general-purpose [\dms]+ read middleware/.test(text))).toBe(true)
  // The detail: the task, the thinking, the words and the call, not its result.
  expect(all).toContain('── Explore survey auth [追従]')
  expect(all).toContain('依頼: Survey the auth code')
  expect(all).toContain('∴ Start with the middleware.')
  expect(all).toContain('Next the callers.')
  expect(all).toContain('  ▸ Grep validate(')
  expect(all).not.toContain('4 matches')
  expect(all).toContain('Option+↑ Option+↓ 切替 · /mimamori keys で一覧')
})

test('an agent waiting is told from one running', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a', { type: 'Plan', status: 'waiting' })]
  await append($, w, 'a', 'assistant', say('Three options compared.'))

  expect((await textsOf($)).some(text => /◐ Plan 待機/.test(text))).toBe(true)
})

test('a key picks another agent and holds it until follow is asked back', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a'), snapshot('b', { startTime: T0 + 1 })]
  await append($, w, 'a', 'assistant', say('alpha speaks'))

  expect(await ask($, w, 'next')).toBe('mimamori: general-purpose task b [固定]')

  let all = (await textsOf($)).join('\n')

  expect(all).toContain('── general-purpose task b [固定]')
  // It still runs and has said nothing.
  expect(all).toContain('（まだ発言はありません）')

  // The other one speaks long after: the choice made by hand holds, and the
  // row is marked unread.
  await w.clock.advance(QUIET_MS * 2)
  await append($, w, 'a', 'assistant', say('alpha again'))

  const texts = await textsOf($)

  expect(texts.join('\n')).toContain('── general-purpose task b [固定]')
  expect(texts.some(text => text.startsWith('•● general-purpose'))).toBe(true)

  await ask($, w, 'follow')
  all = (await textsOf($)).join('\n')

  expect(all).toContain('── general-purpose task a [追従]')
  expect(all).toContain('alpha again')

  await ask($, w, 'prev')

  expect((await textsOf($)).join('\n')).toContain('── general-purpose task b [固定]')
})

test('auto-follow moves to the agent that speaks once the shown one is quiet', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a'), snapshot('b', { startTime: T0 + 1 })]
  await append($, w, 'a', 'assistant', say('alpha speaks'))
  await append($, w, 'b', 'assistant', say('beta interrupts'))

  expect((await textsOf($)).join('\n')).toContain('── general-purpose task a [追従]')

  await w.clock.advance(QUIET_MS)
  await append($, w, 'b', 'assistant', say('beta goes on'))

  const all = (await textsOf($)).join('\n')

  expect(all).toContain('── general-purpose task b [追従]')
  expect(all).toContain('beta interrupts')
  expect(all).toContain('beta goes on')
})

test('every act a key is bound to can be asked by name', async ($, on) => {
  const w = world(on)

  expect(await ask($, w, 'next')).toBe('mimamori: サブエージェントはまだいません。')

  w.listed = [snapshot('a')]
  await append($, w, 'a', 'assistant', say('hello'))

  const words = new Set(Object.values(COMMAND_ACTS))

  for (const binding of BINDINGS) {
    expect(words.has(binding.act)).toBe(true)
  }

  for (const word of Object.keys(COMMAND_ACTS)) {
    expect(await ask($, w, word)).toContain('mimamori: general-purpose task a')
    expect(keysHelp()).toContain(word)
  }
})

test('page keys scroll the history back and forth', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a')]

  for (let index = 1; index <= 40; index += 1) {
    await append($, w, 'a', 'assistant', say(`line ${index}`))
  }

  let texts = await textsOf($)

  expect(texts).toContain('line 40')
  expect(texts).not.toContain('line 20')

  await ask($, w, 'older')
  texts = await textsOf($, PANE, { isFocused: true })

  expect(texts).not.toContain('line 40')
  expect(texts).toContain('line 20')
  expect(texts.join('\n')).toContain('↓あと')
  expect(texts).toContain('↑↓ 切替 · PgUp/PgDn スクロール · f 追従 · Esc 戻る')

  // A row appended while scrolled back does not move the window.
  await append($, w, 'a', 'assistant', say('line 41'))

  expect(await textsOf($)).not.toContain('line 41')

  await ask($, w, 'newer')
  await ask($, w, 'newer')

  expect(await textsOf($)).toContain('line 41')
})

test('the band lists the live agents while no pane shows them', async ($, on) => {
  const w = world(on)
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine band</Text>
  })

  expect(await textsOf($, BAND)).toEqual(['engine band'])

  w.listed = [
    snapshot('a', { type: 'Explore' }),
    snapshot('z', { status: 'completed', startTime: T0 - 5 }),
  ]
  await append($, w, 'a', 'assistant', say('reading the middleware'))

  const texts = await textsOf($, BAND)

  expect(texts.some(text => /● Explore [\dms]+ reading the middleware/.test(text))).toBe(true)
  expect(texts.join('\n')).toContain('1 件完了 · /mimamori で詳細 · /mimamori keys')

  // Once the pane is placed the band is the engine's again.
  w.isPanePlaced = true

  expect(await textsOf($, BAND)).toEqual(['engine band'])
})

test('the command opens and closes the pane, and prints the keys', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const run = async (args: string): Promise<string> =>
    (await $.command.run({ command: 'mimamori', args } as never)).text ?? ''

  expect(await run('keys')).toBe(keysHelp())
  expect(w.isPanePlaced).toBe(false)
  expect(await run('nope')).toContain('使えません')
  expect(await run('')).toContain('開きました')
  expect(w.isPanePlaced).toBe(true)
  expect(await run('')).toContain('閉じました')
  expect(w.isPanePlaced).toBe(false)
  expect(await run('focus')).toContain('Esc')
  expect(w.isPanePlaced).toBe(true)
})

test('an agent whose history cannot be read says so, and still lists', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a', { type: 'Explore', status: 'completed' })]
  await $.command.run({ command: 'mimamori', args: '' } as never)
  await w.clock.settle()

  const all = (await textsOf($)).join('\n')

  expect(all).toContain('✓ Explore')
  expect(all).toContain('履歴を読めません')
})

test('a history the session saved is read back for an agent first looked at', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a')]
  w.saved.a = [{ role: 'assistant', text: 'from the saved transcript', toolUses: [] }]
  await $.command.run({ command: 'mimamori', args: '' } as never)
  await w.clock.settle()

  expect((await textsOf($)).join('\n')).toContain('from the saved transcript')
})

test('the events pass through unchanged, even when the pane cannot keep up', async ($, on) => {
  const w = world(on)
  w.isListBroken = true
  on('agent.spawn', () => ({ model: 'm', agentId: 'a1' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  const spawned = await $.agent.spawn({
    prompt: 'p',
    description: 'd',
    subagentType: 'general-purpose',
  } as never)
  await w.clock.settle()

  expect(spawned).toEqual({ model: 'm', agentId: 'a1' })
  // A spawn opens the pane by itself where there is a surface to draw on.
  expect(w.isPanePlaced).toBe(true)

  w.isPanePlaced = false
  w.surfaces = []
  await $.agent.spawn({
    prompt: 'p',
    description: 'd',
    subagentType: 'general-purpose',
  } as never)
  await w.clock.settle()

  expect(w.isPanePlaced).toBe(false)

  const stored = await append($, w, 'a1', 'assistant', say('hi'))

  expect(stored).toBeDefined()
  expect('deny' in (stored as object)).toBe(false)

  const ended = await $.turn.complete({
    answer: 'done',
    durationMs: 1,
    isAborted: false,
    turnId: 't',
    agentId: 'a1',
    reason: 'answer',
  } as never)
  await w.clock.settle()

  expect(ended.text).toBe('done')
  // Nothing was listed, so the pane is empty and nothing else broke.
  expect((await textsOf($)).join('\n')).toContain('サブエージェントはまだいません。')
})

test('a value an earlier version stored is declined', async ($, on) => {
  world(on)
  on('state.get', () => ({ value: { value: [{ tool: 'Bash' }], version: 1 } }))

  expect((await textsOf($)).join('\n')).toContain('サブエージェントはまだいません。')
})

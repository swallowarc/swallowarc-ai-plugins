import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  BINDINGS,
  HUES,
  COMMAND_ACTS,
  applyBlocks,
  fit,
  hintLine,
  itemsOf,
  keysHelp,
  endedLine,
  linesOf,
  modelName,
  sectionsOf,
  statusOf,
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
  model: '',
  effort: '',
  hue: 0,
  state: 'running',
  progress: '',
  headline: '',
  startedAt: T0,
  endedAt: null,
  lastActiveAt: T0,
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

test('the rows are split evenly among the live agents, the selected one always shown', async () => {
  const live = ordered([
    row('a'),
    row('b', { startedAt: T0 + 1 }),
    row('c', { startedAt: T0 + 2 }),
  ])

  expect(sectionsOf([], 20, null)).toEqual({ shown: [], hiddenLive: 0 })

  // A heading each, and the rows left over go to the first ones.
  const even = sectionsOf(live, 20, 'a')

  expect(idsOf(even.shown.map(one => one.entry))).toEqual(['a', 'b', 'c'])
  expect(even.shown.map(one => one.room)).toEqual([6, 6, 5])
  expect(even.hiddenLive).toBe(0)

  // Too many for five rows each: one row counts the rest.
  const tight = sectionsOf(live, 11, 'c')

  expect(idsOf(tight.shown.map(one => one.entry))).toEqual(['a', 'c'])
  expect(tight.shown.map(one => one.room)).toEqual([4, 4])
  expect(tight.hiddenLive).toBe(1)

  expect(endedLine([row('a'), row('x', { state: 'done' }), row('y', { state: 'failed' })])).toBe(
    '完了 1 · 失敗 1',
  )
  expect(endedLine([row('a')])).toBe('')
})

test('each live agent wears a color of its own, and keeps it', async () => {
  const first = mergeRoster([], [snapshot('a'), snapshot('b'), snapshot('c')], T0)

  expect(first.map(one => one.hue)).toEqual([0, 1, 2])

  // One ends: its color is free for the next, and the others keep theirs.
  const next = mergeRoster(
    first,
    [snapshot('a', { status: 'completed' }), snapshot('b'), snapshot('c'), snapshot('d')],
    T0 + 1,
  )

  expect(next.map(one => one.hue)).toEqual([0, 1, 2, 0])

  // More agents than colors: they go round again.
  const many = mergeRoster(
    [],
    Array.from({ length: HUES.length + 1 }, (_, index) => snapshot(`n${index}`)),
    T0,
  )

  expect(new Set(many.slice(0, HUES.length).map(one => one.hue)).size).toBe(HUES.length)
  expect(many[HUES.length]?.hue).toBe(0)
})

test('a model id is shortened for the heading', async () => {
  expect(modelName('claude-opus-5-5-20260101')).toBe('opus-5-5')
  expect(modelName('us.anthropic.claude-sonnet-5-5')).toBe('sonnet-5-5')
  expect(modelName('claude-fable-5-2[1m]')).toBe('fable-5-2')
  expect(modelName('haiku')).toBe('haiku')
  expect(modelName(undefined)).toBe('')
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

test('a row that repeats what was read back adds nothing', async () => {
  const held = itemsOf([
    { role: 'user', text: 'Fix it', toolUses: [] },
    {
      role: 'assistant',
      text: '',
      toolUses: [{ tool_use_id: 't1', tool: 'Bash', input: { command: 'ls' } }],
    },
  ])
  let items = applyBlocks(held, 'user', [{ type: 'text', text: 'Fix it' }], false)
  items = applyBlocks(
    items,
    'assistant',
    [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }],
    false,
  )

  expect(items.map(item => item.kind)).toEqual(['task', 'tool'])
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
    { text: '', tone: 'say' },
    { text: '∴ hm', tone: 'think' },
  ])
})

test('a call has a row of its own, and a run of looks is one row', async () => {
  expect(subjectOf({ file_path: '/Users/me/repo/plugins/kata/skills/finish/SKILL.md' })).toBe(
    'finish/SKILL.md',
  )
  expect(subjectOf({ command: 'cd /Users/me/repo && grep -n kata: SKILL.md' })).toBe(
    'grep -n kata: SKILL.md',
  )
  expect(subjectOf({ command: 'x'.repeat(400) }).length).toBe(160)
  expect(subjectOf({})).toBe('')

  const call = (
    id: string,
    tool: string,
    subject: string,
    over: { isDone?: boolean; error?: string } = {},
  ) =>
    ({
      kind: 'tool',
      id,
      tool,
      subject,
      isDone: over.isDone ?? true,
      error: over.error ?? null,
    }) as const

  const lines = linesOf(
    [
      { kind: 'task', text: 'one\ntwo\nthree' },
      { kind: 'say', text: 'first' },
      call('a', 'Read', 'loader/kind.go'),
      call('b', 'Read', 'loader/loader.go'),
      call('c', 'Bash', 'go vet ./loader/...'),
      call('d', 'Bash', 'go test ./loader/', { error: 'FAIL loader' }),
      call('e', 'Read', 'loader/kind_test.go'),
      { kind: 'say', text: 'second' },
      call('f', 'SubagentHandback', ''),
      call('g', 'Bash', 'go test ./...', { isDone: false }),
    ],
    60,
  )

  // The task is one row. The results of the calls are nowhere: only an
  // error shows, under its own call.
  expect(lines.map(line => line.text)).toEqual([
    '依頼: one two three',
    'first',
    '  ▸ Read loader/kind.go, loader/loader.go',
    '  ▸ Bash go vet ./loader/...',
    '  ▸ Bash go test ./loader/',
    '  ✗ Bash: FAIL loader',
    '  ▸ Read loader/kind_test.go',
    '',
    'second',
    '  ▸ SubagentHandback',
    '  ▸ Bash go test ./... …実行中',
  ])

  // A run too long for the row counts what it leaves out, and a call is cut
  // to the row with its mark kept.
  const reads = ['a', 'b', 'c', 'd', 'e'].map(id => call(id, 'Read', `dir/${id}.go`))

  expect(linesOf(reads, 32).map(line => line.text)).toEqual(['  ▸ Read dir/a.go, dir/b.go, +3'])
  expect(
    linesOf([call('x', 'Bash', 'y'.repeat(80), { isDone: false })], 30).map(line => line.text),
  ).toEqual([`  ▸ Bash ${'y'.repeat(12)}… …実行中`])
  expect(linesOf([call('p', 'Glob', ''), call('q', 'Glob', '')], 30)[0]?.text).toBe('  ▸ Glob ×2')
})

test('the row under a heading says what the agent waits on, and its failures', async () => {
  const call = (id: string, tool: string, isDone: boolean, error: string | null = null) =>
    ({ kind: 'tool', id, tool, subject: '', isDone, error }) as const
  const running = { state: 'running', lastActiveAt: T0 } as const

  expect(statusOf([], running, T0 + 12_000)).toEqual({ text: '応答待ち 12s', failures: 0 })
  expect(statusOf([call('a', 'Bash', false)], running, T0 + 80_000)).toEqual({
    text: 'Bash 実行中 1m20s',
    failures: 0,
  })
  expect(
    statusOf(
      [call('a', 'Bash', false), call('b', 'Read', true), call('c', 'Grep', false)],
      running,
      T0 + 5_000,
    ).text,
  ).toBe('Bash ほか 1 件 実行中 5s')
  // A call that words have followed is not waited on, answered or not.
  expect(
    statusOf([call('a', 'Bash', false), { kind: 'say', text: 'on' }], running, T0 + 1_000).text,
  ).toBe('応答待ち 1s')
  // The failures are the ones in a row up to now: a success ends the count.
  expect(
    statusOf(
      [
        call('a', 'Bash', true, 'x'),
        call('b', 'Bash', true),
        call('c', 'Bash', true, 'y'),
        { kind: 'say', text: 'again' },
        call('d', 'Bash', true, 'z'),
        call('e', 'Bash', false),
      ],
      running,
      T0,
    ).failures,
  ).toBe(2)
  expect(statusOf([], { state: 'waiting', lastActiveAt: T0 }, T0 + 9_000).text).toBe('待機中')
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
  expect(hintLine(false)).toContain('Option+↑↓ 切替')
  expect(hintLine(false)).toContain('Option+PgUp/PgDn')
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

test('the live agents show at once, each with its words beneath', async ($, on) => {
  const w = world(on)

  expect((await textsOf($)).join('\n')).toContain('サブエージェントはまだいません。')

  w.listed = [
    snapshot('lead', {
      type: 'Explore',
      description: 'survey auth',
      model: 'claude-haiku-5-5-20260101',
      effort: 'low',
    }),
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
  await append($, w, 'kid', 'assistant', say('middleware read.'))

  const texts = await textsOf($)
  const all = texts.join('\n')

  // A heading each: the first one selected, and only it; the child a level in.
  expect(texts.some(text => /^▸● Explore [\dms]+ survey auth/.test(text))).toBe(true)
  expect(texts.some(text => /^ {3}● general-purpose [\dms]+ read middleware/.test(text))).toBe(true)
  // (The mark is a Text of its own inside the heading: count the headings.)
  expect(texts.filter(text => /^▸./.test(text)).length).toBe(1)
  // The heading names the model and the effort where the engine does, and a
  // rule parts the second section from the first.
  expect(texts.some(text => /^▸● Explore .* survey auth · haiku-5-5 · low$/.test(text))).toBe(true)
  expect(texts.some(text => /read middleware$/.test(text))).toBe(true)
  expect(texts.filter(text => /^─+$/.test(text)).length).toBe(1)
  // Under each, its own history: the words and the call, not the result.
  expect(all).toContain('依頼: Survey the auth code')
  expect(all).toContain('∴ Start with the middleware.')
  expect(all).toContain('Next the callers.')
  expect(all).toContain('  ▸ Grep validate(')
  expect(all).not.toContain('4 matches')
  // Under each heading, what it waits on: the child a level in.
  expect(texts.some(text => /^ {3}応答待ち [\dms]+$/.test(text))).toBe(true)
  expect(texts.some(text => /^ {5}応答待ち [\dms]+$/.test(text))).toBe(true)
  expect(all).toContain('middleware read.')
  expect(all).toContain('Option+↑↓ 切替 · Option+PgUp/PgDn スクロール · /mimamori keys')
})

test('an agent that ends leaves the pane, and is only counted', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a'), snapshot('b', { startTime: T0 + 1 })]
  await append($, w, 'a', 'assistant', say('alpha speaks'))
  await append($, w, 'b', 'assistant', say('beta speaks'))

  w.listed = [snapshot('a', { status: 'completed' }), snapshot('b', { startTime: T0 + 1 })]
  await ask($, w, 'next')

  let all = (await textsOf($)).join('\n')

  expect(all).not.toContain('alpha speaks')
  expect(all).toContain('beta speaks')
  expect(all).toContain('完了 1')
  // The selection moved to one still live.
  expect(all).toContain('▸● general-purpose')

  w.listed = [
    snapshot('a', { status: 'completed' }),
    snapshot('b', { status: 'failed', startTime: T0 + 1 }),
  ]
  await ask($, w, 'next')
  all = (await textsOf($)).join('\n')

  expect(all).toContain('稼働中のサブエージェントはいません。')
  expect(all).toContain('完了 1 · 失敗 1')
  expect(all).not.toContain('beta speaks')
})

test('an agent waiting is told from one running', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a', { type: 'Plan', status: 'waiting' })]
  await append($, w, 'a', 'assistant', say('Three options compared.'))

  expect((await textsOf($)).some(text => /◐ Plan 待機/.test(text))).toBe(true)
})

test('a key moves the selection among the live agents', async ($, on) => {
  const w = world(on)
  w.listed = [snapshot('a'), snapshot('b', { startTime: T0 + 1 })]
  await append($, w, 'a', 'assistant', say('alpha speaks'))

  const selected = async (): Promise<string[]> =>
    (await textsOf($)).filter(text => /^▸./.test(text))

  expect((await selected()).join()).toContain('task a')
  expect(await ask($, w, 'next')).toBe('mimamori: general-purpose task b')
  expect((await selected()).join()).toContain('task b')
  // It still runs and has said nothing.
  expect((await textsOf($)).join('\n')).toContain('（まだ発言はありません）')

  // The other one speaking does not move the selection.
  await append($, w, 'a', 'assistant', say('alpha again'))

  expect((await selected()).length).toBe(1)
  expect((await selected()).join()).toContain('task b')
  expect(await ask($, w, 'prev')).toBe('mimamori: general-purpose task a')
})

test('every act a key is bound to can be asked by name', async ($, on) => {
  const w = world(on)

  expect(await ask($, w, 'next')).toBe('mimamori: 稼働中のサブエージェントはいません。')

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
  expect(texts).toContain('↑↓ 切替 · PgUp/PgDn スクロール · Esc 戻る')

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
  expect(texts.join('\n')).toContain('完了 1 · /mimamori で詳細 · /mimamori keys')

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

test('a pane only a spawn opened closes once no agent is live; one asked for stays', async ($, on) => {
  const w = world(on)
  on('agent.spawn', () => ({ model: 'm', agentId: 'a' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  const spawn = async (): Promise<void> => {
    await $.agent.spawn({ prompt: 'p', description: 'd', subagentType: 'general-purpose' } as never)
    await w.clock.settle()
  }
  const complete = async (): Promise<void> => {
    await $.turn.complete({
      answer: 'done',
      durationMs: 1,
      isAborted: false,
      turnId: 't',
      agentId: 'a',
      reason: 'answer',
    } as never)
    await w.clock.settle()
  }

  w.listed = [snapshot('a')]
  await spawn()

  expect(w.isPanePlaced).toBe(true)

  // A turn of its own ending while it still runs closes nothing.
  await complete()

  expect(w.isPanePlaced).toBe(true)

  w.listed = [snapshot('a', { status: 'completed' })]
  await complete()

  expect(w.isPanePlaced).toBe(false)

  // Opened by the command, it outlives the agents.
  await $.command.run({ command: 'mimamori', args: '' } as never)
  w.listed = [snapshot('a', { status: 'completed' }), snapshot('b')]
  await spawn()
  w.listed = [snapshot('a', { status: 'completed' }), snapshot('b', { status: 'completed' })]
  await complete()

  expect(w.isPanePlaced).toBe(true)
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

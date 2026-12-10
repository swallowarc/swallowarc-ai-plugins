import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const row = { plugin: 'yosooi', surface: 'terminal', requestId: 'r1' } as const

// Stands for the engine beneath the mod: its own row is the word `engine`.
const engine = (on: On) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
}

test('a prompt and a reply get a heading over the engine row', async ($, on) => {
  engine(on)

  const user = await $.ui.mount({
    ...row,
    component: 'UserMessage',
    viewport: { columns: 60, rows: 24 },
    props: { text: 'hi', origin: { kind: 'composer' }, isExpanded: false },
  })
  expect((await user.find({ type: 'Text', text: /YOU/ }))?.text).toContain('━')
  expect(await user.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  await user.unmount()

  const reply = await $.ui.mount({
    ...row,
    component: 'AssistantMessage',
    props: { text: 'hello', isFirstOfReply: true },
  })
  expect(await reply.find({ type: 'Text', text: /CLAUDE/ })).toBeDefined()
  await reply.unmount()

  const later = await $.ui.mount({
    ...row,
    component: 'AssistantMessage',
    props: { text: 'more', isFirstOfReply: false },
  })
  expect(await later.find({ type: 'Text', text: /CLAUDE/ })).toBeUndefined()
  await later.unmount()
})

test('a known tool draws a chip, any other keeps the engine row', async ($, on) => {
  engine(on)

  const call = {
    tool_use_id: 'r1',
    isRunning: false,
    isErrored: false,
    isInterrupted: false,
  }
  const bash = await $.ui.mount({
    ...row,
    component: 'ToolUse',
    props: { ...call, tool: 'Bash', input: { command: 'ls\n  -la' } },
  })
  expect(await bash.find({ type: 'Text', text: / BASH / })).toBeDefined()
  expect(await bash.find({ type: 'Text', text: /ls -la/ })).toBeDefined()
  expect(await bash.find({ type: 'Text', text: /^engine$/ })).toBeUndefined()
  await bash.unmount()

  const agent = await $.ui.mount({
    ...row,
    component: 'ToolUse',
    props: { ...call, tool: 'Agent', input: { prompt: 'x' } },
  })
  expect(await agent.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  await agent.unmount()

  const group = await $.ui.mount({
    ...row,
    component: 'ToolGroup',
    props: {
      isActive: false,
      isExpanded: false,
      isCallsOnly: true,
      calls: [
        { ...call, tool: 'Read', input: { file_path: '/a/b/c/d.ts' } },
        { ...call, tool: 'Read', input: { file_path: '/a/e.ts' } },
      ],
    },
  })
  expect(await group.find({ type: 'Text', text: /READ ×2/ })).toBeDefined()
  await group.unmount()
})

test('the spinner and the closing line draw', async ($, on) => {
  engine(on)
  on('clock.every', () => ({ value: undefined }))

  const spinner = await $.ui.mount({
    ...row,
    component: 'Spinner',
    props: { word: 'Baking', message: null, suffix: '…', mode: 'thinking' },
  })
  expect(await spinner.find({ type: 'Text', text: /━/ })).toBeDefined()
  expect(await spinner.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  await spinner.unmount()

  const closing = { word: 'Baked', durationMs: 64_000 }
  const done = await $.ui.mount({
    ...row,
    component: 'TurnDuration',
    viewport: { columns: 60, rows: 24 },
    props: closing,
  })
  expect((await done.find({ type: 'Text', text: /Baked/ }))?.text).toContain(
    'Baked for 1m 4s',
  )
  await done.unmount()

})

test('/yosooi off hands every row back to the engine', async ($, on) => {
  engine(on)
  on('store.set', () => ({ value: undefined }))

  await $.command.run({
    command: 'yosooi',
    args: 'off',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })
  const off = await $.ui.mount({
    ...row,
    component: 'TurnDuration',
    props: { word: 'Baked', durationMs: 64_000 },
  })
  expect((await off.find({ type: 'Text' }))?.text).toBe('engine')
  await off.unmount()
})

const reply = (text: string, isFirstOfReply = true) =>
  ({
    ...row,
    component: 'AssistantMessage',
    props: { text, isFirstOfReply },
  }) as const

const run = (args: string) => ({
  command: 'yosooi',
  args,
  origin: { kind: 'composer' } as const,
  presentation: { isFullscreen: false, columns: 80 },
})

test('a reply keeps the engine row until highlight is on', async ($, on) => {
  engine(on)
  on('store.set', () => ({ value: undefined }))

  const before = await $.ui.mount(reply('これは **重要** です。'))
  expect(await before.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  expect(await before.find({ type: 'Text', text: /^重要$/ })).toBeUndefined()
  await before.unmount()

  expect((await $.command.run(run('highlight on')))?.text).toBe(
    '本文の色付け: on',
  )
  expect((await $.command.run(run('')))?.text).toContain('本文の色付け: on')
  expect((await $.command.run(run('highlight maybe')))?.text).toContain(
    '受け付けない',
  )

  const after = await $.ui.mount(
    reply('これは **重要で `code` 入り** の *話* です。\n\n| a | b |\n|---|---|\n| 1 | 2 |'),
  )
  const strong = await after.find({ type: 'Text', text: /^重要で code 入り$/ })
  expect(strong?.props).toMatchObject({ color: '#ff7a90', weight: 'bold' })
  expect((await after.find({ type: 'Text', text: /^code$/ }))?.props).toMatchObject(
    { color: '#7dff9b' },
  )
  expect((await after.find({ type: 'Text', text: /^話$/ }))?.props).toMatchObject(
    { color: '#ffb454', italic: true },
  )
  expect((await after.find({ type: 'Markdown' }))?.props).toMatchObject({
    text: '| a | b |\n|---|---|\n| 1 | 2 |',
  })
  expect(await after.find({ type: 'Text', text: /^⏺$/ })).toBeDefined()
  expect(await after.find({ type: 'Text', text: /CLAUDE/ })).toBeDefined()
  expect(await after.find({ type: 'Text', text: /^engine$/ })).toBeUndefined()
  await after.unmount()

  await $.command.run(run('highlight off'))
  const off = await $.ui.mount(reply('これは **重要** です。'))
  expect(await off.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  await off.unmount()
})

test('a reply the mod cannot read stays the engine row', async ($, on) => {
  engine(on)
  on('store.set', () => ({ value: undefined }))
  await $.command.run(run('highlight on'))

  for (const text of [
    '強調のない段落。',
    '- **リスト** の中',
    '**強調** と [リンク](https://example.com)',
    '閉じていない **強調',
    '**強調** と _下線の強調_',
    '```\n**コード**\n\n**の中**\n```',
  ]) {
    const kept = await $.ui.mount(reply(text, false))
    expect(await kept.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
    await kept.unmount()
  }

  const loose = await $.ui.mount(
    reply('- 一つ目\n\n- 二つ目\n\n**結論** です。', false),
  )
  expect((await loose.find({ type: 'Markdown' }))?.props).toMatchObject({
    text: '- 一つ目\n\n- 二つ目',
  })
  expect(await loose.find({ type: 'Text', text: /^結論$/ })).toBeDefined()
  expect(await loose.find({ type: 'Text', text: /^⏺$/ })).toBeUndefined()
  await loose.unmount()
})

test('reading, searching and the web get a chip colour each', async ($, on) => {
  engine(on)

  const colours = new Set<unknown>()

  for (const [tool, input] of [
    ['Read', { file_path: '/a.ts' }],
    ['Grep', { pattern: 'x' }],
    ['WebSearch', { query: 'x' }],
    ['Bash', { command: 'ls' }],
    ['Edit', { file_path: '/a.ts' }],
    ['Skill', { skill: 'x' }],
  ] as const) {
    const call = await $.ui.mount({
      ...row,
      component: 'ToolUse',
      props: {
        tool_use_id: 'r1',
        isRunning: false,
        isErrored: false,
        isInterrupted: false,
        tool,
        input,
      },
    })
    const chip = await call.find({
      type: 'Text',
      text: new RegExp(`^ ${tool.toUpperCase()} $`),
    })
    expect(chip?.props.backgroundColor).toBeDefined()
    colours.add(chip?.props.backgroundColor)
    await call.unmount()
  }

  expect(colours.size).toBe(6)
})

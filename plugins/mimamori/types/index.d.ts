export type AgentState = 'running' | 'waiting' | 'done' | 'failed'

export type AgentRow = {
  id: string
  // The agent whose loop spawned it; null when the main loop did.
  parentId: string | null
  type: string
  description: string
  // The model it runs on, shortened, and the effort set for it; '' where the
  // engine names none (an agent that takes the session's effort names none).
  model: string
  effort: string
  state: AgentState
  // The engine's progress summary, one line; '' while it has none of its own.
  progress: string
  // The first line of what the agent last said; '' before it says anything.
  headline: string
  // Which of the heading colors it wears, kept for as long as it is listed.
  hue: number
  startedAt: number
  endedAt: number | null
  // When a row was last appended to its conversation.
  lastActiveAt: number
}

export type FeedItem =
  | { kind: 'task'; text: string }
  | { kind: 'say'; text: string }
  | { kind: 'think'; text: string }
  | {
      kind: 'tool'
      id: string
      tool: string
      // What the call is about, short: a file's name, a command's head.
      subject: string
      // False while the call is in flight.
      isDone: boolean
      // The first line of the error, when the call failed.
      error: string | null
    }

// Every live agent's history, by agent id.
export type Feeds = Record<string, FeedItem[]>

export type Selection = {
  // The section the keys scroll; null while no agent is live.
  agentId: string | null
  // The first line its section shows; null keeps to the newest.
  top: number | null
}

declare module 'claude-code' {
  interface PluginState {
    mimamori: {
      agents: Shaped<AgentRow[]>
      feeds: Shaped<Feeds>
      selection: Shaped<Selection>
      // The clock elapsed times are drawn from, ticked while an agent runs.
      now: number
    }
  }
}

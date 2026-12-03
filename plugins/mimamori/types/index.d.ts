export type AgentState = 'running' | 'waiting' | 'done' | 'failed'

export type AgentRow = {
  id: string
  // The agent whose loop spawned it; null when the main loop did.
  parentId: string | null
  type: string
  description: string
  state: AgentState
  // The engine's progress summary, one line; '' while it has none of its own.
  progress: string
  // The first line of what the agent last said; '' before it says anything.
  headline: string
  startedAt: number
  endedAt: number | null
  // When a row was last appended to its conversation.
  lastActiveAt: number
  // True when it said something while another agent was selected.
  hasUnread: boolean
}

export type FeedItem =
  | { kind: 'task'; text: string }
  | { kind: 'say'; text: string }
  | { kind: 'think'; text: string }
  | {
      kind: 'tool'
      id: string
      call: string
      // The head of the result; null while the call is in flight.
      result: string | null
      isError: boolean
    }

// What the detail section shows: the selected agent's history.
export type Feed = {
  agentId: string | null
  items: FeedItem[]
  // Why the history could not be read, when it could not.
  note: string | null
}

export type Selection = {
  agentId: string | null
  // True while the selection moves by itself to the agent that spoke last.
  isFollowing: boolean
  // The first line the detail section shows; null keeps to the newest.
  top: number | null
}

declare module 'claude-code' {
  interface PluginState {
    mimamori: {
      agents: Shaped<AgentRow[]>
      feed: Shaped<Feed>
      selection: Shaped<Selection>
      // The clock elapsed times are drawn from, ticked while an agent runs.
      now: number
    }
  }
}

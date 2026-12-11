/**
 * Strategy contract.
 *
 * A strategy is a small, self-contained unit that decides whether it applies to
 * the current request and, if so, returns a transformed message list. Strategies
 * are pure functions of (messages, context): they must not mutate the input
 * array — return a new array (or the same reference untouched) instead.
 */
import type { SessionRequestMessage } from "@opencode/plugin/promise/session"

/**
 * One model message as the V2 `context` session hook sees it: `{ id?, role,
 * content }`, where role is "system" | "user" | "assistant" | "tool". A tool
 * call lives in an assistant message (`tool-call` part) and its result in the
 * following `tool` message (`tool-result` part).
 */
export type ChatMessage = SessionRequestMessage

/** Read-only view of the current request the strategy is acting on. */
export interface StrategyContext {
  sessionID: string
  agent?: string
  providerID?: string
  modelID?: string
}

export interface Strategy {
  /** Stable identifier, used for logging/ordering. */
  readonly name: string

  /**
   * Whether this strategy should run for the current request. This is the
   * "condition" — e.g. only for a given model, above a token threshold, etc.
   */
  enabled(ctx: StrategyContext): boolean

  /**
   * Transform the messages. Must not mutate the `messages` array or its entries;
   * return the desired list instead (returning `messages` unchanged is a valid
   * no-op). A strategy MAY keep internal cross-request state (e.g. a pinned trim
   * boundary) — that state should be keyed by `ctx.sessionID`.
   */
  apply(messages: ChatMessage[], ctx: StrategyContext): ChatMessage[]
}

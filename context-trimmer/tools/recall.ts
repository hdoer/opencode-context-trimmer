/**
 * Tool: context_recall — retrieve conversation history that the trimmer removed.
 *
 * The turn-window strategy drops / condenses older turns from the *upstream*
 * message list to save tokens and protect the prompt cache, but opencode keeps
 * the session history on disk. This tool lets the model fetch that original
 * content back on demand via the plugin context API (no SQL, no file paths).
 *
 * Where to search — a single overloaded `scope` arg, either a keyword or a
 * concrete session id (cheapest first):
 *   - "session" (default): only the running session. Fast and most relevant.
 *     The tool receives the live session id from its execute context, so
 *     subagents automatically search their OWN (child) session.
 *   - "project": every session in the running session's project. Covers
 *     sibling conversations and subagent child sessions of this project.
 *   - "all": every session across EVERY project on this machine. This can be
 *     expensive (it may scan the entire history when nothing matches), so it is
 *     reserved for when the user explicitly asks to search across projects —
 *     e.g. "we discussed X in some other repo, find it". Never pick "all" on
 *     your own just because a narrower scope came up empty.
 *   - a session id (e.g. "ses_..."): search exactly that one session — the most
 *     precise lookup. Any value other than the three keywords is treated as a
 *     session id.
 *
 * How each resolves onto the V2 plugin context:
 *   - session / session id: session.context({ sessionID }) for one id. This
 *     returns the session's messages since its last compaction.
 *   - project: session.get() -> projectID, then session.list({ project }) pages.
 *   - all:     session.list() pages with no project filter.
 */
import type { Plugin } from "@opencode/plugin"

type Context = Parameters<Plugin.Plugin["setup"]>[0]
type SessionApi = Pick<Context["session"], "context" | "list" | "get">

/** How many characters of context to show around each match. */
const SNIPPET_RADIUS = 240
/** Cap total matches returned (newest kept) so a broad query cannot flood the context. */
const MAX_MATCHES = 40
/** Page size when walking session lists. */
const LIST_PAGE = 200

interface SearchHit {
  sessionID: string
  messageID: string
  role: string
  kind: string // "text" | "tool:<name>" | "shell" | "compaction"
  text: string
  /** Message creation time (epoch ms); used only to order results. */
  createdAt: number
}

interface Searchable {
  kind: string
  text: string
}

type SessionMessage = Awaited<ReturnType<SessionApi["context"]>>[number]

function str(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined || value === null) return ""
  return JSON.stringify(value)
}

/** Text from a tool's content list (`[{ type: "text", text }, ...]`). */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content
    .map((c) => (c && typeof c === "object" && (c as { type?: string }).type === "text" ? str((c as { text?: unknown }).text) : ""))
    .filter(Boolean)
    .join("\n")
}

/**
 * Searchable chunks of one stored V2 session message, in display order. Returns
 * [] for control messages (agent/model switches, idle markers, ...).
 */
function messageChunks(message: SessionMessage): { role: string; chunks: Searchable[] } {
  const m = message as unknown as Record<string, unknown> & { type: string }
  switch (m.type) {
    case "user":
    case "synthetic":
    case "system":
      return { role: m.type, chunks: [{ kind: "text", text: str(m.text) }] }
    case "shell": {
      const output = (m.output as { output?: unknown } | undefined)?.output
      return { role: "user", chunks: [{ kind: "shell", text: [str(m.command), str(output)].filter(Boolean).join("\n") }] }
    }
    case "compaction":
      return { role: "assistant", chunks: [{ kind: "compaction", text: str(m.summary) }] }
    case "assistant": {
      const parts = Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : []
      const chunks: Searchable[] = []
      for (const part of parts) {
        if (part?.type === "text") chunks.push({ kind: "text", text: str(part.text) })
        else if (part?.type === "tool") {
          const state = (part.state ?? {}) as Record<string, unknown>
          const text = [str(state.input), contentText(state.content)].filter(Boolean).join("\n")
          chunks.push({ kind: `tool:${str(part.name) || "?"}`, text })
        }
      }
      return { role: "assistant", chunks }
    }
    default:
      return { role: m.type, chunks: [] }
  }
}

/** Case-insensitive AND match: every whitespace-separated term must appear. */
function matches(haystack: string, terms: string[]): boolean {
  const lower = haystack.toLowerCase()
  return terms.every((t) => lower.includes(t))
}

/** Extract a readable snippet centered on the first matched term. */
function snippet(text: string, terms: string[]): string {
  const lower = text.toLowerCase()
  let at = -1
  for (const t of terms) {
    const i = lower.indexOf(t)
    if (i >= 0 && (at < 0 || i < at)) at = i
  }
  if (at < 0) at = 0
  const start = Math.max(0, at - SNIPPET_RADIUS)
  const end = Math.min(text.length, at + SNIPPET_RADIUS)
  const core = text.slice(start, end).trim()
  return (start > 0 ? "…" : "") + core + (end < text.length ? "…" : "")
}

/**
 * Search one session's stored history, NEWEST-FIRST, returning at most `limit`
 * hits. Traversing messages (and parts) back-to-front means that when a session
 * has more matches than we can keep, we retain the most recent ones and stop
 * early. The caller re-sorts the final set chronologically. A session that
 * cannot be read (deleted, bad id) yields no hits instead of failing the call.
 */
async function searchSession(session: SessionApi, sessionID: string, terms: string[], limit: number): Promise<SearchHit[]> {
  if (limit <= 0) return []
  let messages: readonly SessionMessage[]
  try {
    messages = await session.context({ sessionID })
  } catch {
    return []
  }
  const hits: SearchHit[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    const { role, chunks } = messageChunks(message)
    const createdAt = typeof message?.time?.created === "number" ? message.time.created : 0
    for (let p = chunks.length - 1; p >= 0; p--) {
      const { kind, text } = chunks[p]
      if (!text || !matches(text, terms)) continue
      hits.push({ sessionID, messageID: str(message?.id), role, kind, text: snippet(text, terms), createdAt })
      if (hits.length >= limit) return hits
    }
  }
  return hits
}

/** Every session id matching the list filter, following cursor pages. */
async function listSessions(session: SessionApi, project?: string): Promise<string[]> {
  const ids: string[] = []
  const seen = new Set<string>()
  let page = await session.list({ limit: LIST_PAGE, ...(project ? { project } : {}) })
  while (true) {
    for (const s of page.data) {
      if (s?.id && !seen.has(s.id)) {
        seen.add(s.id)
        ids.push(s.id)
      }
    }
    const next = page.cursor?.next
    if (!next || page.data.length === 0) return ids
    page = await session.list({ cursor: next, limit: LIST_PAGE })
  }
}

/** Every session in the same project as `sessionID`. */
async function listProjectSessions(session: SessionApi, sessionID: string): Promise<string[]> {
  const info = await session.get({ sessionID })
  return listSessions(session, info.projectID)
}

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Keyword(s) to search for. Space-separated words must all appear.",
    },
    scope: {
      type: "string",
      description:
        "Where to search. Either one of the keywords or a specific session id:\n" +
        '  - "session" (default): this session only — fastest, most relevant.\n' +
        '  - "project": every session in the current project (sibling + subagent child sessions).\n' +
        '  - "all": every session across ALL projects on this machine — potentially expensive, ' +
        "so use it ONLY when the user explicitly asks to search across projects.\n" +
        '  - a session id (e.g. "ses_..."): search exactly ' +
        "that one session — the most precise lookup when you already know where the content is.\n" +
        "Do not escalate to a wider scope on your own just because a narrower one found nothing.",
    },
  },
  required: ["query"],
  additionalProperties: false,
} as const

export interface RecallInput {
  query: string
  scope?: string
}

/** Core search; returns the text shown to the model. Exported for tests. */
export async function recall(session: SessionApi, input: RecallInput, currentSessionID: string): Promise<string> {
  const query = typeof input?.query === "string" ? input.query : ""
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) {
    return "Empty query — provide at least one keyword."
  }

  // `scope` is overloaded: the three keywords, or a concrete session id. Any
  // value other than a known keyword is treated as a session id.
  const raw = (typeof input.scope === "string" ? input.scope.trim() : "") || "session"
  const isKeyword = raw === "session" || raw === "project" || raw === "all"
  const targetID = isKeyword ? "" : raw
  const scope = isKeyword ? raw : "session"
  let hits: SearchHit[] = []

  if (targetID) {
    hits = await searchSession(session, targetID, terms, MAX_MATCHES)
  } else if (scope === "session") {
    hits = await searchSession(session, currentSessionID, terms, MAX_MATCHES)
  } else {
    const ids = scope === "all" ? await listSessions(session) : await listProjectSessions(session, currentSessionID)
    for (const id of ids) {
      hits.push(...(await searchSession(session, id, terms, MAX_MATCHES - hits.length)))
      if (hits.length >= MAX_MATCHES) break
    }
  }

  if (hits.length === 0) {
    const hint = targetID
      ? ` No matches in session ${targetID}.`
      : scope === "session"
        ? ' No matches in this session. Retry with scope:"project" to search the whole project.'
        : scope === "project"
          ? " No matches in this project."
          : " No matches in any project."
    return `No results for "${query}".${hint}`
  }

  // Collected newest-first (and capped at MAX_MATCHES); present them oldest-
  // first so the agent reads the trail in chronological order.
  const ordered = hits.slice(0, MAX_MATCHES).sort((a, b) => a.createdAt - b.createdAt)
  return ordered
    .map((h, i) => `#${i + 1} [${h.role}/${h.kind}] session=${h.sessionID} msg=${h.messageID}\n${h.text}`)
    .join("\n\n")
}

/** Register the context_recall tool on the plugin context. */
export async function registerRecallTool(ctx: Context): Promise<void> {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "context_recall",
      description:
        "Retrieve earlier conversation history that context-trimmer removed from the current request. " +
        "opencode keeps the session history on disk; this returns the original text by keyword. " +
        "Use it whenever you need details from before the trimmed boundary. " +
        "Multiple space-separated words are AND-matched (case-insensitive).",
      input: INPUT_SCHEMA,
      execute: async (input, context) => ({
        content: await recall(ctx.session, input as RecallInput, context.sessionID),
      }),
    })
  })
}

/**
 * Tests for the context_recall tool. Uses a fake V2 session API so we can
 * exercise search/snippet/scope logic without a running server.
 *
 * Run: bun run context-trimmer/tools/recall.test.ts
 */
import { recall } from "./recall"

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error("FAIL: " + msg)
}

// Stored V2 session messages (what session.context() returns).
function userMsg(id: string, text: string, created = 0) {
  return { id, type: "user", text, time: { created } }
}
function assistantMsg(id: string, content: any[], created = 0) {
  return { id, type: "assistant", agent: "build", model: { id: "m", providerID: "p" }, content, time: { created } }
}
function text(t: string) {
  return { type: "text", text: t }
}
function tool(name: string, input: unknown, output: string) {
  return { type: "tool", id: "call_" + name, name, state: { status: "completed", input, content: [{ type: "text", text: output }] }, time: { created: 0 } }
}

// Fake session API modelling three data tiers:
//   - ses_main / ses_child / ses_time live in project pa. ses_child is a
//     subagent child — reachable via scope:project, not session.
//   - ses_other lives in project pb — reachable only via scope:all.
function fakeSession() {
  const sessions: Record<string, any[]> = {
    ses_main: [
      userMsg("m1", "Please refactor the AuthController login flow", 1000),
      assistantMsg("m2", [tool("edit", { file: "auth.ts" }, "patched AuthController"), text("Done, the login flow now validates tokens")], 2000),
      { id: "m3", type: "agent-switched", agent: "plan", time: { created: 2500 } },
      { id: "m4", type: "shell", command: "grep -r PaymentGateway src", output: { output: "src/pay.ts: class X", cursor: 0 }, time: { created: 2600 } },
    ],
    ses_child: [
      userMsg("c1", "subagent: analyze the payment webhook", 1000),
      assistantMsg("c2", [text("the webhook retries on 500")], 2000),
    ],
    ses_other: [
      userMsg("o1", "line MySQL version is 8.4 in production", 1000),
      assistantMsg("o2", [text("noted, MySQL 8.4 supports MEMBER OF")], 2000),
    ],
    // Four timestamped matches (out of insertion order) to exercise: keep the
    // most recent MAX, then present them oldest-first.
    ses_time: [
      userMsg("t2", "ordering marker beta", 200),
      userMsg("t4", "ordering marker delta", 400),
      userMsg("t1", "ordering marker alpha", 100),
      userMsg("t3", "ordering marker gamma", 300),
    ],
  }
  const projectOf: Record<string, string> = { ses_main: "pa", ses_child: "pa", ses_time: "pa", ses_other: "pb" }
  const all = Object.keys(sessions)
  const calls = { list: [] as any[] }
  return {
    calls,
    async context({ sessionID }: { sessionID: string }) {
      if (!(sessionID in sessions)) throw new Error("not found")
      return sessions[sessionID]
    },
    async get({ sessionID }: { sessionID: string }) {
      return { id: sessionID, projectID: projectOf[sessionID] }
    },
    // Pages of 2 to exercise cursor following. The cursor encodes the filter
    // and the offset, like the real API.
    async list(input: any = {}) {
      calls.list.push(input)
      const state = input.cursor ? JSON.parse(input.cursor) : { project: input.project, offset: 0 }
      const ids = state.project ? all.filter((id) => projectOf[id] === state.project) : all
      const pageIds = ids.slice(state.offset, state.offset + 2)
      const nextOffset = state.offset + 2
      return {
        data: pageIds.map((id) => ({ id })),
        cursor: { next: nextOffset < ids.length ? JSON.stringify({ ...state, offset: nextOffset }) : null },
      }
    },
  } as any
}

async function run() {
  const session = fakeSession()
  const go = (input: any) => recall(session, input, "ses_main")

  // 1) session scope (default) finds text + tool parts, case-insensitive.
  {
    const out = await go({ query: "authcontroller" })
    assert(out.includes("session=ses_main"), "should hit main session")
    assert(out.includes("[assistant/tool:edit]"), "should match the tool part (input + output)")
    assert(out.includes("[user/text]"), "should match the user message")
    assert(!out.includes("ses_child"), "session scope must not leak child session")
  }

  // 2) AND-match: all terms must appear (in the same part).
  {
    const hit = await go({ query: "login flow" })
    assert(hit.includes("session=ses_main"), "multi-term AND should still match one part")
    const miss = await go({ query: "login payment" })
    assert(miss.startsWith("No results"), "terms spread across parts must NOT match")
  }

  // 3) session scope cannot see the child (subagent) session.
  {
    const out = await go({ query: "webhook" })
    assert(out.startsWith("No results"), "webhook only exists in child session")
    assert(out.includes('scope:"project"'), "miss hint should suggest scope:project")
  }

  // 4) project scope reaches the subagent child session (same project), and
  //    follows list cursors.
  {
    const out = await go({ query: "webhook", scope: "project" })
    assert(out.includes("session=ses_child"), "scope:project should find child session")
    assert(session.calls.list.some((c: any) => c.project === "pa"), "project scope filters by the session's projectID")
  }

  // 5) project scope must NOT reach another project's session.
  {
    const out = await go({ query: "mysql", scope: "project" })
    assert(out.startsWith("No results"), "scope:project must not see other projects")
  }

  // 6) all scope reaches a session in another project (on a later list page).
  {
    const out = await go({ query: "mysql", scope: "all" })
    assert(out.includes("session=ses_other"), "scope:all should find other-project session")
  }

  // 7) scope can be a concrete session id — targets exactly that session.
  {
    const out = await go({ query: "mysql", scope: "ses_other" })
    assert(out.includes("session=ses_other"), "session-id scope should hit that session directly")
    const miss = await go({ query: "webhook", scope: "ses_other" })
    assert(miss.startsWith("No results"), "session-id scope limits search to that one session")
    assert(miss.includes("ses_other"), "miss hint should name the targeted session")
    const unknown = await go({ query: "x", scope: "ses_missing" })
    assert(unknown.startsWith("No results"), "unreadable session id yields no results instead of throwing")
  }

  // 8) empty query is rejected.
  {
    const out = await go({ query: "   " })
    assert(out.includes("Empty query"), "blank query rejected")
  }

  // 9) results are presented oldest-first by message time, regardless of the
  //    order they were stored/traversed in.
  {
    const out = await go({ query: "ordering marker", scope: "ses_time" })
    const order = ["alpha", "beta", "gamma", "delta"].map((w) => out.indexOf(w))
    assert(order.every((i) => i >= 0), "all four ordering matches should appear")
    for (let i = 1; i < order.length; i++) {
      assert(order[i - 1] < order[i], "matches must be ordered oldest-first by time")
    }
  }

  // 10) shell messages are searchable; control messages are skipped.
  {
    const out = await go({ query: "paymentgateway" })
    assert(out.includes("[user/shell]"), "shell command/output should be searchable")
    const none = await go({ query: "plan" })
    assert(!none.includes("msg=m3"), "agent-switched control messages are not searched")
  }

  console.log("OK: context_recall tool behaves as specified")
}

run().catch((e) => {
  console.error(e)
  process.exit(1)
})

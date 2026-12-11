/**
 * context-trimmer — opencode plugin (OpenCode V2 plugin API)
 *
 * Trims / rewrites the messages that are about to be sent upstream, driven by a
 * set of pluggable strategies. Each strategy decides (a) whether it applies to
 * the current request and (b) how to transform the message list.
 *
 * Hook: `ctx.session.hook("context", ...)` runs right before every agent-loop
 * model request (including tool-driven continuations). Its event carries the
 * session id, agent, model and the outgoing `messages`; whatever we assign to
 * `event.messages` is what gets sent upstream. It only affects the outgoing
 * request, never the persisted history.
 *
 * Compaction, title and transient `generate` requests use their own hooks and
 * are deliberately left untouched: compaction must summarize the full history.
 *
 * Extending: add a file under ./context-trimmer/strategies/ and register it in
 * ./context-trimmer/strategies/index.ts. Nothing here needs to change.
 */
import { Plugin } from "@opencode/plugin"
import { runStrategies } from "./context-trimmer/pipeline"
import { strategies } from "./context-trimmer/strategies"
import type { ChatMessage, StrategyContext } from "./context-trimmer/strategies/types"
import { registerRecallTool } from "./context-trimmer/tools/recall"
import { loadConfig } from "./context-trimmer/config"
import { createLogger } from "./context-trimmer/logger"

/**
 * Plugin version, surfaced in the `plugin loaded` log line so a restart makes it
 * obvious WHICH build is actually running. Keep in sync with package.json
 * "version"; hardcoded because a local-file install may not ship package.json.
 */
const VERSION = "0.3.0"

export default Plugin.define({
  id: "context-trimmer",
  async setup(ctx) {
    const log = createLogger()

    // One line at load so you can confirm the plugin is active, see its version
    // and config:  grep context-trimmer ~/.local/share/opencode/log/context-trimmer.log
    const cfg = loadConfig()
    log.info("plugin loaded", {
      version: VERSION,
      opencode: ctx.app.version,
      enabled: cfg.enabled,
      threshold: cfg.threshold,
      recentFullTurns: cfg.recentFullTurns,
      priorTrimmedTurns: cfg.priorTrimmedTurns,
      cacheAwareMinutes: cfg.cacheAwareMinutes,
      hardTriggerTurns: cfg.hardTriggerTurns,
      breadcrumbUserMessages: cfg.breadcrumbUserMessages,
      breadcrumbMaxTokens: cfg.breadcrumbMaxTokens,
    })

    // Custom tool so the model can pull back history we trimmed.
    await registerRecallTool(ctx)

    await ctx.session.hook("context", (event) => {
      // Master switch: when the user disables trimming, leave the request as-is.
      if (!loadConfig().enabled) return

      const sc: StrategyContext = {
        sessionID: event.sessionID,
        agent: event.agent,
        providerID: event.model.providerID,
        modelID: event.model.id,
      }
      const original = event.messages as ChatMessage[]
      const before = original.length
      const after = runStrategies(original.slice(), sc, strategies)
      if (after.length === before && after.every((m, i) => m === original[i])) {
        log.debug("no-op (below threshold or cache hot)", { sessionID: sc.sessionID, messages: before })
        return
      }

      event.messages = after
      log.info("trimmed", { sessionID: sc.sessionID, modelID: sc.modelID, before, after: after.length })
    })
  },
})

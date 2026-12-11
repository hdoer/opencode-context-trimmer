/**
 * Thin, fail-safe file logger.
 *
 * The V2 plugin context has no structured-log API, and a plugin's console
 * output does not reach opencode's log file. So we append our own lines to:
 *
 *   $XDG_DATA_HOME/opencode/log/context-trimmer.log
 *   ~/.local/share/opencode/log/context-trimmer.log   (default)
 *
 * Logging must never break a request, so every call swallows its own errors.
 */
import { appendFileSync, mkdirSync } from "node:fs"

type Level = "debug" | "info" | "warn" | "error"

const SERVICE = "context-trimmer"
const LOG_DIR = (process.env.XDG_DATA_HOME || `${process.env.HOME ?? "~"}/.local/share`) + "/opencode/log"
export const LOG_PATH = `${LOG_DIR}/${SERVICE}.log`

export interface Logger {
  debug(message: string, extra?: Record<string, unknown>): void
  info(message: string, extra?: Record<string, unknown>): void
  warn(message: string, extra?: Record<string, unknown>): void
  error(message: string, extra?: Record<string, unknown>): void
}

function format(value: unknown): string {
  const s = typeof value === "string" ? value : JSON.stringify(value)
  return s !== undefined && /\s/.test(s) ? JSON.stringify(s) : String(s)
}

export function createLogger(path: string = LOG_PATH): Logger {
  let ready = false
  const send = (level: Level, message: string, extra?: Record<string, unknown>): void => {
    try {
      if (!ready) {
        mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true })
        ready = true
      }
      const fields = Object.entries(extra ?? {})
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${format(v)}`)
      const line = [`timestamp=${new Date().toISOString()}`, `level=${level.toUpperCase()}`, `[${SERVICE}] ${message}`, ...fields]
      appendFileSync(path, line.join(" ") + "\n")
    } catch {
      // Never let logging affect the request path.
    }
  }
  return {
    debug: (m, e) => send("debug", m, e),
    info: (m, e) => send("info", m, e),
    warn: (m, e) => send("warn", m, e),
    error: (m, e) => send("error", m, e),
  }
}

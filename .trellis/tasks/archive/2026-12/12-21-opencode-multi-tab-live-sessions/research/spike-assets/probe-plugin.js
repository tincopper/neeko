// Spike 探针插件：只写本地 JSONL 日志，不依赖 Neeko。
// 用于验证：
// - Q1: `opencode --standalone` 的 server/插件进程能否读到 PTY 注入的 NEEKO_* env；
// - Q2/Q3: session.viewed / session.renamed 等事件是否触发、载荷形状。
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const LOG =
  process.env.NEEKO_SPIKE_LOG || "/tmp/neeko-spike-probe.log";

function log(obj) {
  try {
    mkdirSync(dirname(LOG), { recursive: true });
    appendFileSync(
      LOG,
      JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ppid: process.ppid, ...obj }) + "\n",
    );
  } catch {
    // fail-open
  }
}

function safeJson(value, max = 4000) {
  try {
    const text = JSON.stringify(value);
    return text && text.length > max ? text.slice(0, max) + "…<truncated>" : text;
  } catch {
    return String(value);
  }
}

export default {
  id: "neeko-spike-probe",
  setup: async (ctx) => {
    log({
      kind: "setup",
      cwd: process.cwd(),
      argv: process.argv,
      env: {
        NEEKO_SESSION_ID: process.env.NEEKO_SESSION_ID ?? null,
        NEEKO_PROJECT_ID: process.env.NEEKO_PROJECT_ID ?? null,
        NEEKO_TEAM_ID: process.env.NEEKO_TEAM_ID ?? null,
        OPENCODE_SESSION_ID: process.env.OPENCODE_SESSION_ID ?? null,
        OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR ?? null,
        HOME: process.env.HOME ?? null,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? null,
        XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? null,
        XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? null,
      },
      ctx_keys: ctx && typeof ctx === "object" ? Object.keys(ctx) : [],
      has_session_get: typeof ctx?.session?.get === "function",
    });

    const controller = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          try {
            log({
              kind: "event",
              type: event?.type ?? null,
              data: event?.data ?? event?.properties ?? null,
              durable: event?.durable ?? null,
              raw: safeJson(event),
            });
          } catch {
            // fail-open
          }
        }
      } catch (error) {
        log({ kind: "subscribe_end", error: String(error) });
      }
    })();

    return () => controller.abort();
  },
};

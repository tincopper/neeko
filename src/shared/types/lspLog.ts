/**
 * LSP 服务器日志条目的**跨层契约**。
 *
 * ## 为什么放在 `shared/`
 *
 * 它是 Rust → 前端的 IPC 载荷（`lsp_get_server_logs` 的返回项），消费方跨两个层：
 * 日志控制台（`shared/store/taskStore`）与 LSP 域。放在 `features/lsp/` 会让
 * `shared/` 反向依赖 `features/`（导入防火墙禁止的方向），而它本身不含任何 LSP
 * 领域行为 —— 只是三字段的数据形状。
 *
 * `features/lsp/types.ts` 继续 re-export 本文件的符号，既有导入路径不受影响。
 */

/**
 * 日志来源域（与 Rust `LogSource` 的 kebab-case 线上词表一一对应）。
 *
 * **与 `level` 正交**：`level` 是服务器自评严重度，`source` 是「这行是谁说的」。
 */
export type LspLogSource = 'lifecycle' | 'protocol' | 'server-internal';

/** 缺省域（与 Rust `LogSource::default()` 同值：既有写入点大多属协议层）。 */
export const LSP_LOG_DEFAULT_SOURCE: LspLogSource = 'protocol';

/** One stderr / log line from an LSP server process. camelCase from Rust. */
export interface LspServerLogEntry {
  timestamp: string;
  level: 'debug' | 'info' | 'warn' | 'error' | string;
  message: string;
  /**
   * 证据来源域。旧载荷缺该字段 ⇒ Rust 侧回落 `protocol`，故此处可选
   * （`undefined` 等同 `protocol`）。
   */
  source?: LspLogSource;
}

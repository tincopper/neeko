export interface LspSessionInfo {
  language_id: string;
  project_path: string;
  server_name: string;
  status: string;
  status_message?: string;
  progress_pct?: number;
}

/** One start-attempt outcome for a (project, language) pair. camelCase from Rust. */
export interface LspAttemptOutcome {
  /** 与 `LspSessionInfo.status` 同词表：`ready` | `error`。 */
  status: 'ready' | 'error' | string;
  /** 失败原因（后端已内联 stderr 尾部 / 安装提示）。 */
  message?: string;
  /** 终态时刻（与日志条目同一时间源）。 */
  finishedAt: string;
}

/** Runtime metadata for a language server (submenu footer). camelCase from Rust. */
export interface LspServerInfo {
  version: string;
  commit: string;
  buildDate: string;
  memoryMb: number;
  /** 最近一次启动尝试的终态（缺失 = 从未尝试，向后兼容 `#[serde(default)]`）。 */
  outcome?: LspAttemptOutcome;
}

// 日志条目的线上契约定义在 `shared/types/lspLog`（消费方跨 `shared` 与 `features` 两层，
// 放这里会让 `shared/` 反向依赖 `features/`）。此处 re-export，既有导入路径不变。
export type { LspLogSource, LspServerLogEntry } from '@/shared/types/lspLog';
export { LSP_LOG_DEFAULT_SOURCE } from '@/shared/types/lspLog';

/** Root-marker detection result (no server spawn). camelCase from Rust serde. */
export interface DetectedLanguage {
  languageId: string;
  serverName: string;
  markers: string[];
}

export interface ProjectLanguageProfile {
  projectPath: string;
  primary: DetectedLanguage | null;
  candidates: DetectedLanguage[];
}

export interface LspSessionStatusEvent {
  languageId: string;
  status: string;
  message?: string;
  progressPct?: number;
}

export interface LspDiagnostic {
  range: LspRange;
  severity: number | null;
  message: string;
  source: string | null;
  /** LSP Diagnostic.code（number|string，如 "UndeclaredName" / 2339）；多数服务器缺省。 */
  code?: string | number;
  /** LSP Diagnostic.codeDescription——target 为诊断文档外链（VS Code 中 code 渲染为可点链接）。 */
  codeDescription?: { href: string };
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

/**
 * 接口 ↔ 实现的语义方向。
 *
 * `forward` = 接口/抽象方法 → 实现（`textDocument/implementation`）；
 * `reverse` = 实现 → 接口/trait 声明（策略见 `LspPlugin.implementation_reverse`，红线 15）。
 */
export type HierarchyDirection = 'forward' | 'reverse';

/** 当前符号在关系中的角色（由**查询方向**决定，不由语法猜测）。 */
export type HierarchyRole = 'interface' | 'implementation';

/** 一个层级目标（已归一、已去重、已过滤自身）。 */
export interface HierarchyTarget {
  uri: string;
  /** 0-based（与 LSP 对齐）。 */
  line: number;
  character: number;
  /** 目标行文本；只从已打开的编辑器文档取，取不到为空串（不为列表去读盘）。 */
  preview: string;
}

/** 语义层结果：呈现层（键位分流 / 候选列表 / 状态栏）只消费这份纯数据。 */
export interface HierarchyResult {
  role: HierarchyRole;
  targets: HierarchyTarget[];
  /** 超过展示上限（`MAX_HIERARCHY_TARGETS`）时 targets 已被截断。 */
  truncated: boolean;
  /**
   * 后端随响应预读的**首个**目标文件内容（definition / implementation 命令共用同一条
   * 「归一 → preauth 记账 → 首目标预读」路径）。单目标直跳直接复用，避免二次读盘；
   * 多目标候选列表里只有第 1 项有它，其余走 preauth 通道按需读取。
   */
  preloadedContent?: string | null;
}

export interface LspHoverResult {
  contents: LspMarkupContent[];
  range: LspRange | null;
}

export type LspMarkupContent = string | { kind: string; value: string };

export interface LspCompletionItem {
  label: string;
  kind: number | null;
  detail: string | null;
  insert_text: string | null;
}

export interface LspDiagnosticsEvent {
  /**
   * 身份字段（camelCase，与同一载荷里的 `languageId` 一致）：事件名是协议常量，
   * 跨项目路由由 `lspEventStream` 按它过滤 —— 路径不进事件名（红线 5）。
   */
  projectPath: string;
  uri: string;
  diagnostics: LspDiagnostic[];
  /** 后端序列化的文档版本（lsp-client 版本门用；可缺失 / 显式 null）。 */
  version?: number | null;
}

/**
 * LSP 日志的来源域分层（纯函数层）。
 *
 * 高内聚：只做「哪些行进顶层 / 哪些折叠 / 折叠段标题怎么写」的判定，不碰 IO、store、视图。
 * 语言无关：只认 `source` 字段，不读 `languageId`（红线 15）。
 *
 * **为什么需要分层**（2026-12-08 事故）：jdtls 把 Eclipse/m2e 的内部异常
 * （`Cannot nest … generated-sources/annotations`，Java Model code 964）经
 * `window/logMessage` 以 `MessageType.Error` 发出。`level` 是服务器**自评**严重度，
 * 它与「服务器起不来」在面板里长得一模一样，但用户既无法处理它，也不指示任何功能缺失。
 *
 * 分层只改**展示**，不改数据：`server-internal` 的行一条不少，`level` 也不降级
 * （降级会让证据在按 level 过滤时消失）。
 */
import type { LspLogSource, LspServerLogEntry } from '@/shared/types/lspLog';
import { LSP_LOG_DEFAULT_SOURCE } from '@/shared/types/lspLog';

/** 缺省折叠的域：服务器自身内部诊断。 */
export const COLLAPSED_SOURCES: readonly LspLogSource[] = ['server-internal'];

/** 一条日志在分层视图中的归属。 */
export interface LspLogPartition {
  /** 顶层（默认展开）的条目，保持原始相对顺序。 */
  visible: LspServerLogEntry[];
  /** 折叠段的条目，保持原始相对顺序。 */
  collapsed: LspServerLogEntry[];
}

/** 取生效域：缺字段 ⇒ 与 Rust 侧同值的缺省域。 */
export function logSourceOf(entry: LspServerLogEntry): LspLogSource {
  return entry.source ?? LSP_LOG_DEFAULT_SOURCE;
}

/** 该条目是否默认折叠。 */
export function isCollapsedSource(entry: LspServerLogEntry): boolean {
  return COLLAPSED_SOURCES.includes(logSourceOf(entry));
}

/**
 * 按「是否默认折叠」把条目分成两段。
 *
 * 两段内部都**保持原始顺序**：折叠是分组，不是重排序 —— 时间线可读性靠顺序维持，
 * 一旦按域重排，跨域的因果链（探针失败 → 服务器内部报错 → 终态）就断了。
 */
export function partitionLspLogs(entries: LspServerLogEntry[]): LspLogPartition {
  const visible: LspServerLogEntry[] = [];
  const collapsed: LspServerLogEntry[] = [];
  for (const entry of entries) {
    (isCollapsedSource(entry) ? collapsed : visible).push(entry);
  }
  return { visible, collapsed };
}

/**
 * 折叠段的标题。条数是**证据下界**的一部分：不能只说「有内部日志」，
 * 用户要能看出量级（20 条与 1 条是完全不同的故事）。
 */
export function collapsedSectionLabel(count: number): string {
  if (count <= 0) return '';
  return `另有 ${count} 条服务器内部日志（Eclipse / m2e / 反编译引擎；通常不影响编辑与调试）`;
}

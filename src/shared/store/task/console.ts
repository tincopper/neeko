/* eslint-disable import/no-restricted-paths -- taskStore depends on task/lsp feature APIs (inherent dependency) */
import type { LspServerLogEntry } from '@/features/lsp/types';
/* eslint-enable import/no-restricted-paths */
import { formatKnownNoiseNote, matchKnownNoise } from '@/shared/utils/lspKnownNoise';
import { collapsedSectionLabel, partitionLspLogs } from '@/shared/utils/lspLogPartition';

/** Stable console session id for an LSP server log tab. */
export function lspConsoleSessionId(projectPath: string, languageId: string): string {
  return `lsp:${projectPath}:${languageId}`;
}

/** Stable console session id for a repo's git output tab (one tab per repo). */
export function gitConsoleSessionId(projectPath: string): string {
  return `git:${projectPath}`;
}

/** Tab label for the git console: last path segment of the repo path. */
export function repoDisplayName(projectPath: string): string {
  const trimmed = projectPath.replace(/[/\\]+$/, '');
  return trimmed.split(/[/\\]/).filter(Boolean).pop() ?? 'repo';
}

/**
 * 把 LSP 日志条目渲染成 ANSI 文本（xterm 消费）。
 *
 * 分层（2026-12-08）：`server-internal` 段折到末尾并附条数标题 —— 服务器内部诊断
 * （Eclipse/m2e 异常、反编译引擎噪音）与「服务器起不来」在面板里长得一样，但它既不指示
 * 功能缺失也不可操作。**折叠不删行**：条目一条不少，`level` 也不降级（按 level 过滤时
 * 证据不消失），只是不抢占顶层注意力。
 *
 * 解释层：命中 `KNOWN_NOISE_PATTERNS` 的行**原文照旧展示**，解释作为后续灰行追加
 * （不改原文、不隐藏、不替用户改文件）。未命中的行与改动前逐字节一致。
 */
export function formatLspLogs(serverName: string, entries: LspServerLogEntry[]): string {
  const header = `\x1b[90m[LSP logs · ${serverName}]\x1b[0m\r\n`;
  if (entries.length === 0) {
    return `${header}\x1b[90m(no log output yet)\x1b[0m\r\n`;
  }
  const render = (e: LspServerLogEntry): string[] => {
    const levelColor =
      e.level === 'error' ? '31' : e.level === 'warn' ? '33' : e.level === 'info' ? '36' : '90';
    const head = `\x1b[90m${e.timestamp}\x1b[0m \x1b[${levelColor}m${e.level}\x1b[0m ${e.message}`;
    const match = matchKnownNoise(e.message);
    if (!match) return [head];
    // 解释是**追加**：原文行在前，解释每行前置缩进标记，不合并、不改写。
    const note = formatKnownNoiseNote(match)
      .split('\n')
      .map((line) => `\x1b[90m    ↳ ${line}\x1b[0m`);
    return [head, ...note];
  };

  const { visible, collapsed } = partitionLspLogs(entries);
  const lines = visible.flatMap(render);
  if (collapsed.length > 0) {
    lines.push(`\x1b[90m── ${collapsedSectionLabel(collapsed.length)} ──\x1b[0m`);
    lines.push(...collapsed.flatMap(render));
  }
  return `${header}${lines.join('\r\n')}\r\n`;
}

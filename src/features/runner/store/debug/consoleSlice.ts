import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { ConsoleLine } from '../../types';

import { nextConsoleSeq } from './shared';
import type { DebugConsoleSlice, DebugSliceCreator } from './types';

/** 每个项目各自保留的 console 行数上限（项目间互不挤占）。 */
export const MAX_CONSOLE_LINES_PER_PROJECT = 200;

/**
 * 按项目分别裁剪尾部：每个 `projectId` 各留最近 200 行，其它项目不受影响。
 * 保留原始先后顺序（倒序计数后反转），空 `Map` 键 `null` 也各算一桶。
 */
function capPerProject(lines: readonly ConsoleLine[]): ConsoleLine[] {
  const seen = new Map<ProjectId | null, number>();
  const kept: ConsoleLine[] = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    const count = seen.get(line.projectId) ?? 0;
    if (count >= MAX_CONSOLE_LINES_PER_PROJECT) continue;
    seen.set(line.projectId, count + 1);
    kept.push(line);
  }
  return kept.reverse();
}

/**
 * 控制台行缓冲。
 *
 * 不变式：
 * - 只丢弃**相邻重复的系统行**（我们自己的 Starting/Started/status 会因重渲染重复触发）；
 *   程序输出（`out`/`err`）必须逐字保留 —— 循环打印相同内容（如两次 `println("0:2")`）是合法行为，
 *   去重会掩盖真实输出。
 * - 每行在**写入时**盖 `consoleProjectId`（唯一写入渠道 `pushConsole` 保证），读时按项目过滤。
 *   换项目不清空任何行：一次失败往往要对照着修代码，切走再切回证据必须还在。
 * - 每个项目各自保留尾部 200 行，长期使用不会无界增长。
 */
export const createConsoleSlice: DebugSliceCreator<DebugConsoleSlice> = (set, get) => ({
  consoleLines: [],
  consoleProjectId: null,

  claimConsole: (projectId) => set({ consoleProjectId: projectId }),

  pushConsole: (kind, text) => {
    const { consoleLines, consoleProjectId } = get();
    const last = consoleLines[consoleLines.length - 1];
    if (
      kind === 'sys' &&
      last &&
      last.kind === 'sys' &&
      last.text === text &&
      last.projectId === consoleProjectId
    ) {
      return;
    }
    const line: ConsoleLine = {
      id: nextConsoleSeq(),
      kind,
      text,
      projectId: consoleProjectId,
    };
    set({ consoleLines: capPerProject([...consoleLines, line]) });
  },
});

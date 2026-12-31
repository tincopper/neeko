import { create } from 'zustand';

import { createConfigSlice } from './task/configSlice';
import { createConsoleSlice } from './task/consoleSlice';
import { createGitConsoleSlice } from './task/gitConsoleSlice';
import { createRunSlice } from './task/runSlice';
import type { TaskStoreState } from './task/types';

export { formatLspLogs, gitConsoleSessionId, lspConsoleSessionId } from './task/console';
export type { RunTaskOptions } from './task/types';

/**
 * `taskStore` 的**组合根**：把 4 个职责切片拼成唯一 store 实例（公开面零变更）。
 *
 * 依职责切分（各自 state + 动作；跨 slice 一律经 `get()`，互不横向 import）：
 *   config       任务配置的加载 / 发现 / 导入 / 增删改
 *   run          task 进程启动 / 停止（运行根由 Workspace 身份派生）
 *   console      Console tab 的选中 / 关闭 / LSP 日志控制台
 *   gitConsole   per-repo Git Console tab 与流式输出收尾
 *
 * 初始 state 在这里声明（不是任何 slice 的职责）；依赖方向：
 * `task/types.ts`（叶子）→ `task/runtime.ts` / `task/console.ts` → 各 slice → 本文件。
 */
export const useTaskStore = create<TaskStoreState>()((...a) => ({
  configs: [],
  discovered: [],
  discovering: false,
  selectedConfigId: null,

  consoleSessions: [],
  activeConsoleId: null,

  ...createConfigSlice(...a),
  ...createRunSlice(...a),
  ...createConsoleSlice(...a),
  ...createGitConsoleSlice(...a),
}));

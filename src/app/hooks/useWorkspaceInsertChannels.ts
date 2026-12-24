import { useCallback, useMemo } from 'react';

import { insertToSessionAgent } from '@/features/agent-chat/api/insertToSessionAgent';
import { insertToSessionTerminal } from '@/features/terminal';
import { useAppContext, type TerminalInsertApi } from '@/shared/contexts';
import { insertIntoActiveInput } from '@/shared/inputs/activeInput';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

/**
 * 以「当前 session」执行一次投递：身份命令式现取 store（不读渲染闭包，见 hook-guidelines
 * 「Store 快照模式」）。无激活项目 / 抛异常 → `false`（调用方降级 / 提示），异常带标签上报。
 */
function insertWithActiveSession(
  label: string,
  run: (session: WorkspaceSession) => boolean,
): boolean {
  const activeProject = useProjectStore.getState().activeProject;
  if (!activeProject) return false;
  try {
    return run(activeWorkspaceSession(activeProject.id));
  } catch (err) {
    console.error(`[ProjectView] ${label} failed:`, err);
    return false;
  }
}

/**
 * 工作区「插入能力」的三个通道（`TerminalInsertApi`）—— `ProjectView` 注册给 dock 面板
 * （LibraryPanel 等），命令面板经 `insertToAgentInput` 复用**同一个实现**（两个派发点，
 * 一份语义）。
 *
 * 返回的函数全部 `useCallback` 稳定、对象 `useMemo` 稳定：`register` 的 effect 不会因身份
 * 变化反复注销 / 重注册。降级与提示归调用方（`useInsertPromptToWorkspace` 走 clipboard + toast）。
 */
export function useWorkspaceInsertChannels(): TerminalInsertApi {
  const { showToast } = useAppContext();

  /** agent 目标：composer 优先 → 降级 Agent CLI 终端（决议 Q1/Q5）。 */
  const insertToAgentInput = useCallback(
    (text: string): boolean =>
      insertWithActiveSession(
        'insertToAgentInput',
        (session) => insertToSessionAgent(session, text).ok,
      ),
    [],
  );

  /** 插入当前：焦点端口 → 焦点文本控件 → 激活的 composer / 编辑器 / 终端。 */
  const insertToCurrentInput = useCallback(
    (text: string): boolean =>
      insertWithActiveSession('insertToCurrentInput', (session) =>
        insertIntoActiveInput(session.key, text),
      ),
    [],
  );

  /** 写入当前终端 PTY（次要插入目标）；降级到 agent 时提示落点。 */
  const insertToTerminal = useCallback(
    (text: string): boolean =>
      insertWithActiveSession('insertToTerminal', (session) => {
        const result = insertToSessionTerminal(session, text);
        if (result.ok && result.isFallback) {
          showToast(`已插入到 ${result.landedTabTitle ?? '终端'}`, 'info');
        }
        return result.ok;
      }),
    [showToast],
  );

  return useMemo(
    () => ({ insertToAgentInput, insertToCurrentInput, insertToTerminal }),
    [insertToAgentInput, insertToCurrentInput, insertToTerminal],
  );
}

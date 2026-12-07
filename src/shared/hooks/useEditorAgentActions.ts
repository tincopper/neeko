import { useCallback } from 'react';

import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/* eslint-disable import/no-restricted-paths -- shared hook needs the single foreground arbitration + the submit protocol */
import {
  foregroundAgentCliTab,
  insertToTerminalTarget,
} from '../../features/terminal/components/terminalRouting';
/* eslint-enable import/no-restricted-paths */

/**
 * 「把一条消息发给本 session 的前台 Agent CLI 终端」——诊断 / diff 评审等命令式入口共用。
 *
 * # 为什么统一交给 `insertToTerminalTarget({ submit: true })`
 *
 * 它实现的正是 agent 会话的**发送协议**：bracketed 正文一笔 → 150ms → 独立回车一笔。
 * 此前这里直接裸写 `` `${message}\r` ``，一旦消息含换行（diff 评审正文就是多行），
 * TUI 会在第一个换行处提前提交 —— 后续行变成一条新消息，看起来像「消息发不全」。
 *
 * 失败（没有 agent 终端 / PTY 未就绪）显式返回 `false`，调用方各自决定降级方式
 * （诊断路径自开终端、diff 评审弹 toast）。这里**不记账**「待处理消息」——只写不读的
 * 状态是死代码，也会变成「谁该消费它」的第二份真相。
 */
export function useEditorAgentActions() {
  /**
   * 本 session 内的 Agent CLI tab —— **委托唯一前台仲裁**（决议 Q2）。
   *
   * 此前它自带一套「数组顺序首个（不排序）」的口径，与 `foregroundTerminalTab` 的
   * order 升序不一致 —— 同一时刻「插入落哪」与「agent 消息落哪」可以不是一个 tab。
   * 命令式路径读 store 快照（见 hook-guidelines「Store 快照模式」），不在渲染路径订阅
   * `tabs` 整张表。
   */
  const findAgentTab = useCallback((projectId: ProjectId) => {
    return foregroundAgentCliTab(activeWorkspaceSession(projectId));
  }, []);

  const sendToAgent = useCallback(
    (projectId: ProjectId, message: string) => {
      const target = findAgentTab(projectId);
      if (!target) return false;
      const session = activeWorkspaceSession(projectId);
      return insertToTerminalTarget(session, target, message, { submit: true }).ok;
    },
    [findAgentTab],
  );

  return { sendToAgent };
}

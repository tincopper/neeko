/**
 * 执行区下拉的 agent 候选：**只收声明了 `command` 的**。
 *
 * 没有命令的 agent（如 `mockAgent`）开不出会话，列进下拉等于给用户一个「点了才知道不行」的
 * 选项。
 *
 * **拉不到列表不禁用按钮**：空列表只说明「我们不知道还有谁」，缺省 agent 仍然可以试一次
 * —— 把「列表失败」升级成「功能不可用」是另一类谎报。所以失败时返回空数组而不是错误。
 */
import { useEffect, useState } from 'react';

import type { AgentConfig } from '@/shared/types';

import { listAgents } from '../../agent/api/agentApi';

export function usePromptCapableAgents(): AgentConfig[] {
  const [agents, setAgents] = useState<AgentConfig[]>([]);

  useEffect(() => {
    let cancelled = false;
    // `Promise.resolve` 让「命令没注册」这类同步失败也落进同一个分支（同 `useRunTeamWorkItem`）。
    Promise.resolve(listAgents()).then(
      (rows) => {
        if (cancelled) return;
        setAgents((Array.isArray(rows) ? rows : []).filter((row) => row.command.trim() !== ''));
      },
      () => {
        if (cancelled) return;
        setAgents([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return agents;
}

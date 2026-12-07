import { getAgent } from '@/features/agent/api/agentApi';
import { createTaskTerminal } from '@/features/terminal/api/taskTerminal';
import { AGENT_IDS } from '@/shared/constants/agentIds';
import { useProjectStore } from '@/shared/store/projectStore';
import { planAgentSessionLaunch } from '@/shared/utils/agentPromptCommand';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 「开一个**可持续对话**的 Agent 终端，并把这条消息作为第一条用户消息发进去」——
 * 编辑器 AI 动作的共用启动端口（`useFileEditorState.sendAfterBoot` 与选中 AI 的
 * `new-cli` 目标共用）。
 *
 * # 为什么不能一律拼 `--prompt` / `-p`
 *
 * 形态选择复用 [`planAgentSessionLaunch`]（与「Run with agent」同一条判据，只看
 * `interactive_prompt_args` 数据，不按 CLI 名分支）：
 * - CLI 自带交互式 prefill（opencode `--prompt`）→ 直接拼命令，TUI 起来即可继续对话；
 * - 只有 headless `prompt_args`（`pi -p` / `claude --bare -p`）→ **先照常开 TUI**，
 *   再用终端域的 `initialPrompt` 通道把正文投进去（挂载后 bracketed paste + 回车）。
 *
 * 拿 `-p` 当「开会话」用的是历史事故形态：跑完即退、不显示 TUI、用户看到的是一块
 * 空白终端，且**无法继续对话** —— 本端口的职责就是避免它。
 *
 * 收敛的知识：agent 解析 + 启动形态选择 + 终端创建 + 配额失败。调用方只决定
 * 「用哪个 agent、发什么消息」。
 */
export interface AgentTerminalLaunchParams {
  projectId: ProjectId;
  /** 指定 agent；缺省 → 项目首选 agent → opencode。 */
  agentId?: string | null;
  message: string;
}

export interface AgentTerminalLaunchResult {
  ok: boolean;
  error?: string;
}

export async function launchAgentTerminalWithPrompt(
  params: AgentTerminalLaunchParams,
): Promise<AgentTerminalLaunchResult> {
  const agentId =
    params.agentId ||
    useProjectStore.getState().activeProject?.selected_agents?.[0] ||
    AGENT_IDS.opencode;

  const agent = await getAgent(agentId).catch(() => null);
  if (!agent?.command) {
    console.warn(`[AgentChat] AI 动作：无法解析 agent 命令（${agentId}），未打开终端`);
    return { ok: false, error: `无法解析 Agent 命令（${agentId}）` };
  }

  const launch = planAgentSessionLaunch(agent, params.message);
  const tabId = createTaskTerminal(params.projectId, {
    agentId,
    agentName: agent.name,
    // 二选一（见 `TaskTerminalOptions`）：prefill = 命令自带首条消息；
    // typed = TUI 起来后由终端域投递，两者都能继续对话。
    ...(launch.kind === 'prefill'
      ? { taskCommand: launch.taskCommand }
      : { initialPrompt: launch.initialPrompt }),
  });
  return tabId !== null ? { ok: true } : { ok: false, error: '终端数量已达上限，无法新开终端' };
}

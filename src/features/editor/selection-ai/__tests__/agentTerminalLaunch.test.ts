// @vitest-environment node
/**
 * 「新开一个 Agent 终端并执行一次性 prompt 命令」的共用启动端口。
 *
 * 三个分支都必须显式失败（R9 不静默）：agent 解析不出命令 / 终端配额满 / 成功。
 * 诊断 AI 动作与选中 AI 的 `new-cli` 目标共用它 —— 之前这段逻辑内联在
 * `useFileEditorState`，只能通过完整 hook 间接覆盖。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import type { AgentConfig } from '@/shared/types';

import { launchAgentTerminalWithPrompt } from '../agentTerminalLaunch';

const getAgent = vi.hoisted(() => vi.fn());
vi.mock('@/features/agent/api/agentApi', () => ({ getAgent }));

const createTaskTerminal = vi.hoisted(() => vi.fn());
vi.mock('@/features/terminal/api/taskTerminal', () => ({ createTaskTerminal }));

const AGENT = {
  id: 'opencode',
  name: 'OpenCode',
  command: 'opencode',
  args: [],
  env: {},
  prompt_args: null,
  interactive_prompt_args: ['--prompt'],
  post_prompt_args: null,
} as unknown as AgentConfig;

beforeEach(() => {
  getAgent.mockReset();
  createTaskTerminal.mockReset();
  useProjectStore.setState({ projects: [], activeProject: null });
});

describe('launchAgentTerminalWithPrompt', () => {
  it('指定 agent → 解析命令 + 建 taskCommand 终端，成功', async () => {
    getAgent.mockResolvedValue(AGENT);
    createTaskTerminal.mockReturnValue('tab_1');

    const result = await launchAgentTerminalWithPrompt({
      projectId: 'p1',
      agentId: 'opencode',
      message: 'fix it',
    });

    expect(result).toEqual({ ok: true });
    expect(getAgent).toHaveBeenCalledWith('opencode');
    expect(createTaskTerminal).toHaveBeenCalledWith('p1', {
      agentId: 'opencode',
      agentName: 'OpenCode',
      taskCommand: "opencode --prompt 'fix it'",
    });
  });

  it('只有 headless prompt_args（无交互式 prefill）→ 先开 TUI，用 initialPrompt 投递（可继续对话）', async () => {
    // `claude` / `pi` 这类只有 `-p`（headless）的 CLI：拿它当「开会话」用
    // 只会得到一块跑完即退的空白终端，无法继续对话。
    getAgent.mockResolvedValue({
      ...AGENT,
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      interactive_prompt_args: null,
      prompt_args: ['--bare', '-p'],
    });
    createTaskTerminal.mockReturnValue('tab_1');

    const result = await launchAgentTerminalWithPrompt({
      projectId: 'p1',
      agentId: 'claude',
      message: 'fix it',
    });

    expect(result).toEqual({ ok: true });
    expect(createTaskTerminal).toHaveBeenCalledWith('p1', {
      agentId: 'claude',
      agentName: 'Claude',
      // 正文原样交给终端域的 initialPrompt（挂载后 bracket paste + 回车），不拼 `-p` 命令。
      initialPrompt: 'fix it',
    });
  });

  it('未指定 agent → 项目首选 agent', async () => {
    useProjectStore.setState({
      activeProject: { id: 'p1', selected_agents: ['pi'] } as never,
    });
    getAgent.mockResolvedValue({ ...AGENT, id: 'pi' });
    createTaskTerminal.mockReturnValue('tab_1');

    await launchAgentTerminalWithPrompt({ projectId: 'p1', message: 'x' });

    expect(getAgent).toHaveBeenCalledWith('pi');
  });

  it('agent 命令无法解析 → ok:false 且带原因，不建终端', async () => {
    getAgent.mockResolvedValue(null);

    const result = await launchAgentTerminalWithPrompt({
      projectId: 'p1',
      agentId: 'broken',
      message: 'x',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('broken');
    expect(createTaskTerminal).not.toHaveBeenCalled();
  });

  it('终端配额满（端口返回 null）→ ok:false', async () => {
    getAgent.mockResolvedValue(AGENT);
    createTaskTerminal.mockReturnValue(null);

    const result = await launchAgentTerminalWithPrompt({
      projectId: 'p1',
      agentId: 'opencode',
      message: 'x',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

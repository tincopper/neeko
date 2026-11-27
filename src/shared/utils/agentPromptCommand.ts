import type { AgentConfig } from '@/shared/types';
import { quoteShellArg, quoteShellValue } from '@/shared/utils/agentCommand';

/**
 * 构建 agent CLI 的 prompt 命令，用于诊断 AI 动作在打开的终端里执行。
 *
 * 两种形态由 `AgentConfig` **数据承载**（不做 agent 特判）：
 * - **交互式（TUI）**：`interactive_prompt_args`，如 opencode `["--prompt"]` →
 *   `opencode --prompt '<prompt>'`（打开 CLI 并预填 prompt，用户可见、可继续对话）；
 * - **Headless**：`prompt_args`（如 AI commit 用的 `run --pure … -f`），后台一次性执行。
 *
 * 终端场景优先交互式形态；未声明（`None`）则回落到 headless `prompt_args`。
 * `-f`（文件模式）在内联场景去掉，prompt 作位置参数直接传。
 *
 * 转义统一走 `quoteShellArg`（arg 级引号的唯一实现）—— prompt 与参数是同一类东西：
 * 都必须在交给 shell 之前保住边界。
 */
export function buildAgentPromptCommand(
  agent: Pick<
    AgentConfig,
    'command' | 'prompt_args' | 'post_prompt_args' | 'interactive_prompt_args'
  >,
  prompt: string,
): string {
  const args = (agent.interactive_prompt_args ?? agent.prompt_args ?? []).filter(
    (arg) => arg !== '-f',
  );
  return [
    agent.command,
    ...args.map(quoteShellArg),
    quoteShellValue(prompt),
    ...(agent.post_prompt_args ?? []).map(quoteShellArg),
  ]
    .filter((part) => part !== '')
    .join(' ');
}

/**
 * 「Run with agent」这一档的**启动计划**：怎么让 agent 带着这段指令开起来。
 *
 * # 为什么不能一律拼 `--prompt`
 *
 * `prompt_args` 是**一次性/headless**形态（`pi -p '<prompt>'`、`claude --bare -p '<prompt>'`）：
 * 它跑完就退出、不显示 TUI，工具审批也无人应答。把它当成「开会话」用，用户看到的是一块
 * **空白终端**（`-p` 在思考期间不输出任何东西），于是一路以为「agent 打不开」。
 *
 * 所以只有**声明了交互式形态**的 CLI（`interactive_prompt_args`，如 opencode `--prompt`）
 * 才走 prefill；其余一律退回「先开 TUI，再把指令作为第一条消息打进去」——
 * 那是所有 CLI 都成立的公开接口（也就是人在终端里会做的事）。
 *
 * # 两种形态的差别
 *
 * | kind | 谁负责把文本交给 CLI |
 * | --- | --- |
 * | `prefill` | CLI 自己：参数在启动一刻就带着指令 |
 * | `typed` | 终端域：TUI 起来后按 bracketed paste 写入 + 单独回车提交 |
 *
 * `typed` 的内容**原样**保留（多行、引号、缩进都不改写）：改写只会让一条有代码块的
 * 工作项在 agent 眼里变成一段被压平的话。
 */
export type AgentSessionLaunch =
  /** CLI 自带交互式 prefill：一条启动命令就够了。 */
  | { kind: 'prefill'; taskCommand: string }
  /** 没有交互式 prefill：先开 TUI，再把指令作为第一条消息打进去。 */
  | { kind: 'typed'; initialPrompt: string };

/**
 * 选一种启动形态（纯函数，两个入口共用）。
 *
 * 判据只看**数据**（`interactive_prompt_args` 是否非空），不按 agent 名分支 —— 与
 * `buildAgentPromptCommand` 同一条纪律（换一个 CLI 是加一行配置，不是加一个 `if`）。
 */
export function planAgentSessionLaunch(
  agent: Pick<
    AgentConfig,
    'command' | 'prompt_args' | 'post_prompt_args' | 'interactive_prompt_args'
  >,
  prompt: string,
): AgentSessionLaunch {
  const interactive = agent.interactive_prompt_args ?? [];
  if (interactive.length === 0) return { kind: 'typed', initialPrompt: prompt };
  return { kind: 'prefill', taskCommand: buildAgentPromptCommand(agent, prompt) };
}

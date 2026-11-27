/**
 * 「终端起来后自动拉起 agent」这一个动作 —— **从 `TerminalViewBase` 抽出的最小单元**。
 *
 * # 为什么抽出来
 *
 * 它原先内联在 `TerminalViewBase` 的创建 effect 里（将近 40 行、嵌 6 层），而它是**独立的一次
 * 副作用**：一个延迟、一次 agent 解析、两到三笔 PTY 写入。抽出来之后：
 *
 * - 这段逻辑能脱离 xterm / React 被断言（`TerminalViewBase.initialPrompt.test` 只经 `emit` 观测）；
 * - `TerminalViewBase` 回到「建会话 + 接 drain」的主线上，不再因为多一条写入协议而回涨。
 *
 * # 三笔写入的顺序是契约
 *
 * ```text
 * ① buildAgentCommand(agent) + "\r"      ← 拉起 TUI（`pi`、`claude`、`opencode` …）
 * ② ESC[200~ <工作项指令> ESC[201~      ← bracketed paste：多行原样落进输入框
 * ③ "\r"                                ← 单独一笔提交
 * ```
 *
 * ①②④ 的成因：把 `text\n` 一次写进某些 AI TUI 会被当成「粘贴里的换行」，消息停在输入框
 * 永不提交（与团队投递 `PtyWritePlan` 同一条实测结论，那里也是两笔）。
 *
 * ② 之所以不需要再等一次 `delayMs`：① 已经把命令交给 shell 了，shell 正阻塞在那个 CLI 上 ——
 * 之后到达 PTY 的字节由该 CLI 读走，不会变成 shell 的输入。
 *
 * # 投递失败**不清**标记
 *
 * 返回 `false` 时不清 tab 上的 `initialPrompt`：下一次挂载重试一次，比静默丢掉一条指令好。
 */

import { emit } from '@tauri-apps/api/event';

import { resolveAgent } from '@/shared/store/agentStore';
import type { AgentConfig } from '@/shared/types';
import { buildAgentCommand } from '@/shared/utils/agentCommand';
import { terminalInputEvent } from '@/shared/utils/terminalEvents';

import { wrapBracketedPaste } from '../components/terminalCommands';

/**
 * 初始消息「正文」与「提交」两笔写入之间的间隔。
 *
 * 与团队投递（`agent::team::delivery::PTY_WRITE_GAP`）同一个 150ms：更短会在同一批里被 TUI
 * 合并（等于回到一次写 `text\n` 的失败形态），更长只是慢。
 */
export const INITIAL_PROMPT_SUBMIT_GAP_MS = 150;

/** 一笔写入（纯字节，不加回车）。 */
type TerminalWriter = (bytes: number[]) => Promise<unknown>;

/** 默认写入器：经 `terminal-input-{id}` 事件（terminal 域唯一写入口）。 */
function emitTo(sessionId: string): TerminalWriter {
  return (bytes) => emit(terminalInputEvent(sessionId), bytes);
}

/**
 * 把一段文本作为**第一条用户消息**交给一个已在运行的 agent TUI。
 *
 * @returns `true` = 三笔都送到了（调用方据此清掉 tab 上的标记）。
 */
export async function pasteIntoAgent(
  sessionId: string,
  text: string,
  write: TerminalWriter = emitTo(sessionId),
): Promise<boolean> {
  const encoder = new TextEncoder();
  try {
    await write(Array.from(encoder.encode(wrapBracketedPaste(text))));
    await new Promise((resolve) => setTimeout(resolve, INITIAL_PROMPT_SUBMIT_GAP_MS));
    // 回车单独一笔：`\r` 是「提交」，与正文不在同一批里。
    await write([0x0d]);
    return true;
  } catch {
    return false;
  }
}

export interface AgentAutoLaunchInput {
  /** tab 上绑的 agent（`TerminalTabData.agentId`）。 */
  agentId: string;
  /** 读当前会话 id（`null` = 还没建好 / 已结束）。用 getter 是因为它可能在这之后才被写入。 */
  sessionId: () => string | null;
  /** 要在 TUI 起来后投递的文本；缺省 = 只拉起 agent。 */
  initialPrompt?: string | null;
  /** 初始消息已投递（宿主清掉 tab 上那份，避免重挂载重发）。 */
  onInitialPromptConsumed?: () => void;
  /** 从「会话就绪」到「把命令打进去」的等待（策略里的 `agentDelayMs`）。 */
  delayMs: number;
}

/**
 * 安排一次自动拉起。返回 `undefined`（调用方不需要清理 —— 定时器只跑一次，且每一步都自判
 * 会话是否还在）。
 */
export function scheduleAgentAutoLaunch(input: AgentAutoLaunchInput): void {
  const { agentId, sessionId, initialPrompt, onInitialPromptConsumed, delayMs } = input;
  setTimeout(async () => {
    const ready = sessionId();
    if (!ready) return;
    // 命令的唯一来源是 agent 缓存（后端 `AgentManager` 的快照）。用 `resolveAgent`
    // （未加载则触发一次加载再取），而不是只在缓存里找 —— 启动期会话恢复可能早于
    // preload 完成，只查缓存会让用户得到一个空终端。
    const agent: AgentConfig | undefined = await resolveAgent(agentId);
    if (!agent) {
      console.warn('[Terminal] agent not in cache, skipping auto-launch:', agentId);
      return;
    }
    const command = Array.from(new TextEncoder().encode(`${buildAgentCommand(agent)}\r`));
    // 静默豁免：终端输入，尽力而为，失败无需上报
    await emitTo(ready)(command).catch(() => undefined);
    // 状态不在这里写：PTY 一旦创建就是 running，注册表（后端）已经是唯一写者。

    if (!initialPrompt) return;
    const sent = await pasteIntoAgent(ready, initialPrompt);
    if (sent) onInitialPromptConsumed?.();
  }, delayMs);
}

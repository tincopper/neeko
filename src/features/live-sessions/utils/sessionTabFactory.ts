import { openAgentChatTab } from '@/features/agent-chat/api/openChatTab';
import { conversationIdOf } from '@/features/conversation';
import { createTerminalTabIn } from '@/features/terminal/api/taskTerminal';
import { isBusySession, isLiveSession } from '@/shared/selectors/liveSessionSelectors';
import { resolveAgent } from '@/shared/store/agentStore';
import { useEditorStore } from '@/shared/store/editorStore';
import type { SessionView } from '@/shared/types/liveSessions';
import { buildResumeTaskCommand } from '@/shared/utils/agentCommand';
import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { liveSessionResumeCommand } from '../api/liveSessionsApi';

/** 会话 → Agent Chat 的历史/续写目标（三字段必须同时写，语义见 `useChatRestore`）。 */
export interface ChatRestoreIdentity {
  conversationId: string;
  resumeConversationId: string;
  resumeNativeSessionId: string;
}

/**
 * 为一条 chat 会话铸造恢复目标；缺 agent 或原生 id 时返回 `null`（无从恢复）。
 *
 * 与 `recreateSessionTab` 之外的第二个调用点（升级旧空 tab）共用同一铸造点：
 * `conversationIdOf` 是 agentId:nativeId 的唯一入口，禁止调用侧手拼。
 */
export function chatRestoreIdentity(session: SessionView): ChatRestoreIdentity | null {
  if (!session.agentId || !session.nativeSessionId) return null;
  const conversationId = conversationIdOf(session.agentId, session.nativeSessionId);
  return {
    conversationId,
    resumeConversationId: conversationId,
    resumeNativeSessionId: session.nativeSessionId,
  };
}

/**
 * 「按会话重建一条 tab」的执行侧（无 React）。
 *
 * 与判据分家：`sessionActivationPlan` 回答**该做什么**（纯函数，可直测），这里回答
 * **怎么做**。两条路都要创建 tab，于是共用 terminal 域的创建端口（配额 / id / 占位标题 /
 * 创建即激活）—— 本文件不手造 `Tab`，也不留第二份 `10`。
 *
 * 地址分量由调用方给的 `WorkspaceSession` 携带（红线 12：不在这里拆键串）。
 *
 * 两种 kind 的 tab 造法分别归各自域的端口（terminal 域 / agent-chat 域），
 * 本文件只做「哪种会话走哪条路」的分派。
 *
 * @returns 新 tab 的 id；配额满（terminal）或无法创建时为 `null`。
 *   返回 id 是给「重启恢复」用的：恢复器要把快照里的布局 id 映射到实际建出来的 id。
 */
export async function recreateSessionTab(
  session: SessionView,
  workspace: WorkspaceSession,
): Promise<string | null> {
  if (session.kind === 'chat') {
    // 侧栏点回来 = **回到那次对话**，不是给一张白纸。
    //
    // - 进程还活着（ready / running / awaitingApproval）：接回同一个 Neeko 会话
    //   （写 `sessionId` 即可，`useAgentChat` 见到已有身份不会另开静默会话）；
    // - 已结束 / 状态未知：带上 History 的恢复目标，新 tab 自动拉历史 + 原生 resume，
    //   内容与点击前看到的那条会话一致；
    // - 没有原生会话 id（CLI 没装 hook / 未上报）：无从恢复，保持空 tab。
    //
    // `sourceSessionId` 只用于「连点同一行」的去重（空 tab 在首轮消息前没有 `sessionId`）。
    const attachable = session.state === 'ready' || isBusySession(session);
    const resumeTarget = chatRestoreIdentity(session);

    return openAgentChatTab(workspace, {
      agentId: session.agentId ?? undefined,
      title: session.title || undefined,
      // 从**左侧会话行**恢复：落在中心编辑区。chat 的新建策略默认进右侧 dock
      // （`docksNewTabs`），但左侧那一行代表的就是中心工作区的会话 —— 落到 dock 会
      // 让刚点的那一行立刻从左侧消失（dock-only 隐藏），与「保留恢复入口」相悖。
      targetGroup: useEditorStore.getState().editorLayout[workspace.key]?.activeGroupId ?? 'left',
      data: {
        sourceSessionId: session.sessionId,
        ...(attachable ? { sessionId: session.sessionId } : (resumeTarget ?? {})),
      },
    });
  }

  // 进程还活着（关 tab 时选了「后台运行」）⇒ **接回同一个 PTY**，不是重开。
  // `TerminalViewBase` 见到 tab 上已有 attachSessionId 就跳过 createSession。
  if (isLiveSession(session)) {
    // 配额满时端口返回 null —— 这里没有可展示的失败面，与既有入口保持一致（静默）。
    return createTerminalTabIn(workspace, {
      agentId: session.agentId,
      attachSessionId: session.sessionId,
    });
  }

  // 已结束 ⇒ 起新进程，并让新会话继承旧身份（`adopt_live_session`）。
  // 标题刻意用**中性占位**：把旧会话的名字贴上去会让人以为对话已经接上了；
  // 真标题由 `resolveTabTitle` 在渲染期覆盖（与所有 tab 同一条路径）。
  return createTerminalTabIn(workspace, {
    agentId: session.agentId,
    resumeFromSessionId: session.sessionId,
    ...(await resumeLaunch(session)),
  });
}

/**
 * 续写命令：`<agent.command> <agent.args…> <resume args…>`；拿不到就是空对象。
 *
 * `taskCommand` 一旦设置，`TerminalViewBase` 会**跳过**自动拉起 agent 直接执行它
 * （见那里的 `if (tabAgentId && !taskCommand)`）—— 所以这里必须给出完整命令行，
 * 而不是只给 `--resume <id>`。拼装与引号走 `shared/utils/agentCommand` 的唯一实现
 * （Histor 面板的恢复路径用同一个函数）。
 *
 * 拿不到的三种情况都退回「新建一个同 agent 的终端」，不猜：
 * 会话没有 agent（纯 shell）、没有 hook 上报过原生 id、adapter 不支持原生恢复。
 */
async function resumeLaunch(session: SessionView): Promise<{ taskCommand?: string }> {
  if (!session.agentId) return {};
  const resumeArgs = await liveSessionResumeCommand(session.sessionId).catch(() => null);
  if (!resumeArgs || resumeArgs.length === 0) return {};
  const agent = await resolveAgent(session.agentId);
  if (!agent?.command) return {};
  return { taskCommand: buildResumeTaskCommand(agent, resumeArgs) };
}

import type { ReactNode } from 'react';

import { AgentIcon } from '@/features/agent';
import AgentChatIcon from '@/shared/components/AgentChatIcon';
import {
  Terminal,
  FileText,
  FileDiff,
  Globe,
  MessageSquareText,
  GitPullRequest,
  Columns3,
  ListChecks,
  Bot,
} from '@/shared/components/icons';
import SessionStatusIcon from '@/shared/components/SessionStatusIcon';
import type { AgentConfig } from '@/shared/types';
import type { SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';
import { fileIconSrc } from '@/shared/utils/fileIcons';

/** 根据 tab kind 返回对应图标 */
function getTabIcon(kind: Tab['data']['kind']) {
  switch (kind) {
    case 'terminal':
      return Terminal;
    case 'file':
      return FileText;
    case 'diff':
      return FileDiff;
    case 'html-preview':
      return Globe;
    case 'conversation':
      return MessageSquareText;
    case 'prDetail':
      return GitPullRequest;
    case 'browser':
      return Globe;
    case 'agent-chat':
      // 专用品牌图标（img 分支优先渲染）；Bot 仅作类型完整性兜底，正常不显示。
      return Bot;
    case 'team-board':
      return Columns3;
    case 'team-task':
      return ListChecks;
  }
}

/**
 * Render the leading icon + status dot for an editor Tab (the area before the
 * title). Extracted from TabItem so the generic TabItem stays free of editor
 * specifics; dock panels inject their own simpler renderLeading.
 *
 * `session` 是注册表快照里该 tab 对应的那一条：状态点只能来自它 —— 视图不再持有
 * 状态副本（`TerminalTabData.status` 已删除：写一次、无人读，图标因此「固定」）。
 */
export function renderEditorTabLeading(
  tab: Tab,
  agents: AgentConfig[],
  session?: SessionView | null,
): ReactNode {
  const Icon = getTabIcon(tab.data.kind);
  const data = tab.data;

  const agentIconName =
    data.kind === 'terminal' && data.agentId
      ? (agents.find((a) => a.id === data.agentId)?.icon ?? null)
      : null;
  const fileIcon = data.kind === 'file' ? fileIconSrc(data.fileName) : null;
  const browserFavicon = data.kind === 'browser' ? data.favicon : null;

  const showDirtyDot = data.kind === 'file' && data.isDirty;

  // 状态点：与侧栏会话行 / 单元角标同源（`SessionStatusIcon` 是状态→视觉的唯一表）。
  //
  // **`unverified` 在 tab 上不画点**（与侧栏不同）。tab 前导点只回答「哪个 tab 需要我」——
  // 运行中 / 等审批 / 失败都能回答，而「还没收到上报」对这个问题零信息，且它会落在**每个**
  // 刚打开、未装 hooks 的 tab 上（一排灰虚环 = 噪声，用户实测 2026-12 反馈）。
  // 侧栏仍画它：那里有空间放「装 hooks 可改善」这条出路，是唯一能自查的地方。
  // 判据只是「不画」，不是另编一个颜色 —— 视觉映射仍归 `SessionStatusIcon`。
  const status = session?.state && session.state !== 'unverified' ? session.state : null;

  return (
    <>
      {browserFavicon ? (
        <img
          data-testid="browser-favicon"
          src={browserFavicon}
          width={12}
          height={12}
          className="shrink-0 opacity-70"
          alt=""
        />
      ) : data.kind === 'agent-chat' ? (
        <AgentChatIcon size={12} className="shrink-0 opacity-70" />
      ) : agentIconName ? (
        <AgentIcon
          icon={agentIconName}
          size={12}
          className="shrink-0 opacity-70"
          testId="agent-icon"
        />
      ) : fileIcon ? (
        <img src={fileIcon} width={12} height={12} className="shrink-0 opacity-70" alt="" />
      ) : (
        <Icon
          size={12}
          className="shrink-0 opacity-70"
          style={{ fontSize: 'var(--terminal-font-size)' }}
        />
      )}

      <SessionStatusIcon status={status} size={6} />
      {showDirtyDot && <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />}
    </>
  );
}

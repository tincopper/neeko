import { ChevronRight } from 'lucide-react';
import { memo, useState } from 'react';

import type { ConversationMeta } from '@/shared/types/session';

import { envLabelOf, unitDisplayName } from '../utils/sessionContextLabel';

import type { CtxInfo } from './messageModel';
import ResumeList from './ResumeList';

interface ChatStatusHeaderProps {
  /** 会话上下文（`context_init` 回显；未到达时为空）。 */
  ctxInfo: CtxInfo | null;
  projectId: string;
  /** 已注入的 skill 数量（附件槽）。 */
  skillCount: number;
  /** 空会话态（无消息 / 未运行 / 无待处理面板）：决定「恢复上次对话」入口是否出现。 */
  emptyChat: boolean;
  resumableList: ConversationMeta[];
  resumableLoading: boolean;
  /** 恢复进行中：列表项全部禁用。 */
  restoring: boolean;
  onRestore: (meta: ConversationMeta) => void;
}

/**
 * 会话状态栏（`wa-sys`）+ 空会话态的「恢复上次对话」列表。
 *
 * 从 `AgentChatTabView` 抽出（该文件贴着 300 行红线）：这里只有「会话地址回显」
 * 与「历史恢复入口」两件事，与消息流 / composer 无耦合，行为零漂移。
 *
 * 列表放在状态栏之后渲染是安全的：它只在 `emptyChat`（`messages.length === 0`）
 * 时出现，此时消息区本就没有内容可被它挤走。
 */
const ChatStatusHeader = memo(function ChatStatusHeader({
  ctxInfo,
  projectId,
  skillCount,
  emptyChat,
  resumableList,
  resumableLoading,
  restoring,
  onRestore,
}: ChatStatusHeaderProps) {
  // 「恢复上次对话」列表折叠态：默认收起。用 render 期状态调整（React 官方模式）
  // 替代 effect，避免 setState-in-effect 级联渲染：仅在 emptyChat 由 false → true
  // 时重置收起（新建 agent chat / 回到空会话态时保持初始观感）。
  const [resumeOpen, setResumeOpen] = useState(false);
  const [prevEmptyChat, setPrevEmptyChat] = useState(emptyChat);
  if (prevEmptyChat !== emptyChat) {
    setPrevEmptyChat(emptyChat);
    if (emptyChat) setResumeOpen(false);
  }
  const ctxEnvLabel = envLabelOf(ctxInfo?.env);

  return (
    <>
      <div className="wa-sys" title={ctxInfo?.cwd ?? ''}>
        <span className="sys-dot" />
        <span className="wa-sys-text">
          会话已开始 · 已注入上下文：
          {unitDisplayName({
            projectName: ctxInfo?.projectName,
            projectId,
            workspaceKey: ctxInfo?.workspaceKey,
          })}
          {ctxEnvLabel ? `（${ctxEnvLabel}）` : ''}
          {ctxInfo?.cwd ? (
            <>
              {' · '}
              <span className="wa-sys-cwd">{ctxInfo.cwd}</span>
            </>
          ) : null}
          {skillCount > 0 ? ` + ${skillCount} skills` : ''}
        </span>
        {emptyChat && (
          <button
            type="button"
            className="resume-toggle"
            onClick={() => setResumeOpen((v) => !v)}
            aria-expanded={resumeOpen}
            aria-controls="resume-list"
            title={resumeOpen ? '收起最近会话' : '展开最近会话'}
          >
            <ChevronRight
              size={12}
              className={`resume-toggle-chevron${resumeOpen ? ' open' : ''}`}
            />
            <span>恢复上次对话</span>
          </button>
        )}
      </div>

      {emptyChat && resumeOpen && (
        <ResumeList
          items={resumableList}
          loading={resumableLoading}
          restoring={restoring}
          onRestore={onRestore}
        />
      )}
    </>
  );
});

export default ChatStatusHeader;

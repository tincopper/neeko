import { useCallback, useEffect, useRef, useState } from 'react';

import { listAgentModels } from '@/features/agent/api/agentApi';
import type { ModelInfo } from '@/features/agent/api/agentApi';
import { shouldAutoScan } from '@/features/conversation';
import { listConversations, scanConversations } from '@/features/conversation/api/conversationApi';
import { useEditorStore } from '@/shared/store/editorStore';
import type { ConversationMeta } from '@/shared/types/session';
import type { AgentChatTabData } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { resumeAgentChat } from '../api/agentChatApi';
import type { ChatMessage } from '../components/messageModel';
import { supportsChatResume } from '../utils/chatResumeSupport';
import { convertHistory } from '../utils/historyConvert';
import { loadConversationHistory, resolveRestoreModel } from '../utils/historyRestore';

import type { SessionToken } from './useAgentSessionLifecycle';

/**
 * 「从历史会话恢复」的一整组事实：可恢复列表、拉取、恢复执行、以及 Histor
 * 面板入口的一次性自动恢复。
 *
 * # 为什么整组抽出来
 *
 * 恢复与消息流只有**两个接触点**（写入 `messages`、设置会话身份），其余全是
 * conversation 域的数据操作。留在 `useAgentChat` 里让那个 hook 继续贴 ratchet 线，
 * 而且每次改恢复流程都要动主 hook。
 *
 * # 为什么会话身份不在这里写
 *
 * 恢复过去直写 `sessionIdRef` + tab data，绕过了会话 owner 的暂存事件消费：
 * resume 期间到达的 `session_start`（带模型列表 / 档位 / 模式）永远躺在 pending
 * 里，恢复后的模型控件永久 loading。现在身份写入统一走注入的 `bindSession`。
 *
 * # 恢复是**两阶段提交**
 *
 * `历史（分页）→ 原生 resume → bind + 提交` 全部成功才算恢复：任何一步失败都
 * 保留 tab 上的恢复目标与错误，用户可以 Retry；历史失败**不**降级成「会话建好了
 * 但没有回放」的半成功状态。恢复期间 `restoring` 单飞：重复点击只产生一次历史
 * 读取和一次 `agent_chat_resume`。
 */
export interface ChatRestore {
  /** 可恢复的会话列表（历史入口）。 */
  resumableList: ConversationMeta[];
  /** 列表加载中。 */
  resumableLoading: boolean;
  /** 拉取最近可恢复会话（跨 agent）。 */
  loadResumableList: () => Promise<void>;
  /** 从一条历史会话恢复为活跃 chat（对齐 agent/模型 + 渲染历史 + 建续写通道）。 */
  restoreConversation: (meta: ConversationMeta) => Promise<void>;
  /** 恢复中（单飞锁 + UI 禁用态的事实源）。 */
  restoring: boolean;
  /** 恢复失败原因；成功后被清空。 */
  restoreError: string | null;
  /** 重试最近一次恢复目标（目标已被清除时 no-op）。 */
  retryRestore: () => Promise<void>;
}

/** 会话 owner 的四个动作（由 `useAgentSessionLifecycle` 提供，见该 hook 的契约）。 */
export interface SessionOwner {
  prepareExternalSession: (agentId: string) => SessionToken;
  bindSession: (sid: string, token: SessionToken) => boolean;
  abortExternalSession: (token: SessionToken) => void;
  isCurrent: (token: SessionToken) => boolean;
}

export function useChatRestore(
  params: {
    /** 执行地址（tab 所属工作区单元）：续写通道的 cwd 由它决定。 */
    workspace: WorkspaceSession;
    tabKey: string;
    tabId: string;
    /** 当前选中 agent（会话没有记录 agentId 时兜底）。 */
    fallbackAgentId: string;
    /** tab data 上的 Histor 恢复目标（一次性消费）。 */
    resumeConversationId: string | undefined;
    resumeNativeSessionId: string | undefined;
    /** 写入消息流（所有权在调用方）。 */
    setMessages: (updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
    /** 设置选中模型（所有权在 composer）。 */
    setSelectedModel: (model: ModelInfo | null) => void;
  } & SessionOwner,
): ChatRestore {
  const {
    workspace,
    tabKey,
    tabId,
    fallbackAgentId,
    resumeConversationId,
    resumeNativeSessionId,
    setMessages,
    setSelectedModel,
    prepareExternalSession,
    bindSession,
    abortExternalSession,
    isCurrent,
  } = params;

  // 地址分量（而不是 `workspace` 对象本体）作为依赖：tab 每次渲染都会重新构造
  // `WorkspaceSession`（`requireTabWorkspaceSession`），对象进依赖会让空会话 effect 每渲染重跑。
  const wsProjectId = workspace.projectId;
  const wsWorktreePath = workspace.worktreePath;
  const [resumableList, setResumableList] = useState<ConversationMeta[]>([]);
  const [resumableLoading, setResumableLoading] = useState(false);
  /** 上次项目级扫描时刻（恢复列表的扫描节流，避免空会话态反复全量扫）。 */
  const lastScanAtRef = useRef<number | undefined>(undefined);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  /** 单飞锁（ref 防重入，state 供 UI 禁用；两处都由 `restoreConversation` 写）。 */
  const restoringRef = useRef(false);
  /** 最近一次恢复目标：失败后 Retry 用它（成功即清空，避免成功后再恢复一次）。 */
  const lastTargetRef = useRef<ConversationMeta | null>(null);

  /**
   * 拉取当前 **Workspace 单元** 的最近可恢复会话（跨 agent，由条目自带 agentId）。
   *
   * 检索基准是**地址**，请求里也只有地址（`kind: 'unit'`）：项目级与单元级是互斥语义，
   * 同时传两者会让后端静默丢一个维度。会话归属由后端按「最深根胜出」判定 ——
   * worktree 与主仓是两个执行上下文（默认 worktree 在项目根之外，仓内 `.worktrees/` 约定
   * 与嵌套 worktree 则与主仓根重叠），前端不自拼路径（红线 12）。
   *
   * 过滤条件是「有原生会话 id **且** 该 agent 支持 chat 恢复」：只按
   * `nativeSessionId` 过滤会列出 claude-code / codex 这类 CLI 能 `--resume`
   * 但 chat 侧没实现恢复的会话 —— 点击只会得到一句失败提示（死入口）。
   */
  const loadResumableList = useCallback(async () => {
    setResumableLoading(true);
    try {
      // 恢复列表读的是 conversation 索引，而索引**只在扫描后才有新条目**。
      // History 面板会「先按项目 scan，再列页」；这里若只 list，就只能在用户
      // 曾经打开过 History 的项目上看到会话 —— 新项目/新会话永远是空列表
      //（实测：pi 会话文件已在 `~/.pi/...` 写入，但索引里没有该项目的行）。
      // 按**项目**扫（不是单元）：扫描范围是项目的全部注册根，list 再按单元过滤。
      if (shouldAutoScan(lastScanAtRef.current, Date.now())) {
        try {
          await scanConversations(undefined, wsProjectId);
          lastScanAtRef.current = Date.now();
        } catch {
          // 扫描失败不是空列表的理由：缓存里可能已有上一次扫描的行。
        }
      }
      const page = await listConversations(
        {
          kind: 'unit',
          // `of` 是地址唯一铸造点：分量逐字来自 tab 的 Workspace 本体。
          workspace: WorkspaceSession.of(wsProjectId, wsWorktreePath),
        },
        undefined,
        { limit: 20 },
      );
      const candidates = page.items.filter((c) => c.nativeSessionId);
      const supported = await Promise.all(candidates.map((c) => supportsChatResume(c.agentId)));
      setResumableList(candidates.filter((_, i) => supported[i]));
    } catch {
      setResumableList([]);
    } finally {
      setResumableLoading(false);
    }
  }, [wsProjectId, wsWorktreePath]);

  /**
   * 从历史会话恢复：接管会话身份 → 分页历史 → 原生 resume → 原子提交。
   *
   * 提交顺序刻意是「先 bind 再写 messages/model」：bind 失败（代号过期）时这次
   * 恢复整体作废，**不能**留下半套历史。
   */
  const restoreConversation = useCallback(
    async (meta: ConversationMeta) => {
      const nativeSessionId = meta.nativeSessionId;
      if (!nativeSessionId) return;
      // 单飞：恢复期间的重复点击 / 重复 effect 都不得再起一次历史读取与 resume。
      if (restoringRef.current) return;
      restoringRef.current = true;
      setRestoring(true);
      setRestoreError(null);
      lastTargetRef.current = meta;

      const targetAgentId = meta.agentId || fallbackAgentId;
      const token = prepareExternalSession(targetAgentId);
      // agent 切换必须早于 resume 请求：tab 身份与 resume 请求都按目标 agent 发出，
      // `bindSession` 的 agent 校验才会通过。失败时保留该选择（没有会话，可重试）。
      useEditorStore.getState().updateTab(tabKey, tabId, { agentId: targetAgentId });

      try {
        // 1) 分页历史（`getConversationMessages` 内部逐页，单次 IPC 仍在载荷预算内）。
        //    失败即整体失败 —— 不做「历史缺失但会话已恢复」的半成功。
        //    索引未命中（侧栏入口可能从未扫描过）时，`loadConversationHistory` 会补扫一次再读。
        const history = await loadConversationHistory(meta.id, targetAgentId, wsProjectId);
        if (!isCurrent(token)) {
          abortExternalSession(token);
          return;
        }

        // 2) 目标模型：历史模型唯一匹配则沿用，否则回落当前目录首项；
        //    目录不可用 → 由 agent 原生默认模型接管。
        let targetModel: ModelInfo | undefined;
        try {
          const result = await listAgentModels(targetAgentId);
          if (result.kind === 'available') {
            targetModel = resolveRestoreModel(result.models, meta.model);
          }
        } catch {
          /* 模型目录暂不可用 → 由 agent 原生默认模型接管 */
        }

        // 3) 原生 resume（建立可续写的 live 会话）。过期 sid 由 bind 收掉。
        const sid = await resumeAgentChat(
          {
            agentId: targetAgentId,
            workspace,
            prompt: '',
            files: [],
            skills: [],
            mode: 'auto',
            modelId: targetModel?.id,
            topic: meta.userTitle || meta.title || undefined,
          },
          nativeSessionId,
        );
        if (!bindSession(sid, token)) return;

        // 4) 全部成功后才提交可见状态与清除恢复目标。
        setMessages(() => convertHistory(history));
        setSelectedModel(targetModel ?? null);
        useEditorStore.getState().updateTab(tabKey, tabId, {
          resumeConversationId: undefined,
          resumeNativeSessionId: undefined,
        } as Partial<AgentChatTabData>);
        lastTargetRef.current = null;
      } catch (err) {
        // 失败保留 target（tab data 未清）→ UI 可 Retry；半初始化的会话交还后端。
        abortExternalSession(token);
        setRestoreError(String(err));
      } finally {
        restoringRef.current = false;
        setRestoring(false);
      }
    },
    [
      fallbackAgentId,
      workspace,
      wsProjectId,
      tabKey,
      tabId,
      setSelectedModel,
      setMessages,
      prepareExternalSession,
      bindSession,
      abortExternalSession,
      isCurrent,
    ],
  );

  /** 重试最近一次恢复。目标在成功提交时已被清空 → no-op（不重复恢复）。 */
  const retryRestore = useCallback(async () => {
    const target = lastTargetRef.current;
    if (!target) return;
    await restoreConversation(target);
  }, [restoreConversation]);

  // ── Histor 面板入口恢复：tab data 携带 resume 目标时自动执行一次 ──────
  const doneRef = useRef(false);
  useEffect(() => {
    if (!resumeConversationId || !resumeNativeSessionId || doneRef.current) return;
    doneRef.current = true;
    void (async () => {
      if (await supportsChatResume(fallbackAgentId)) {
        // 目标只由成功的 commit 清除；这里（以及失败路径）都**不**清，
        // 否则用户失去重试入口。
        await restoreConversation({
          id: resumeConversationId,
          nativeSessionId: resumeNativeSessionId,
        } as ConversationMeta);
      }
    })();
  }, [resumeConversationId, resumeNativeSessionId, fallbackAgentId, restoreConversation]);

  return {
    resumableList,
    resumableLoading,
    loadResumableList,
    restoreConversation,
    restoring,
    restoreError,
    retryRestore,
  };
}

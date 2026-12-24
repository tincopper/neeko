import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';
import { notify } from '@/shared/store/notificationStore';
import type { FileTab } from '@/shared/types';
import type { EditorAction } from '@/shared/utils/agentPrompt';
import { relativeToRoot } from '@/shared/utils/fileRef';

import {
  dispatchSelectionAi,
  type DispatchSelectionAiResult,
  type SelectionAiQuickAction,
} from '../selection-ai/dispatchSelectionAi';
import type { AiDispatchTarget } from '../selection-ai/dispatchTarget';
import { listDispatchTargets, resolveDefaultTarget } from '../selection-ai/dispatchTarget';
import { buildEditorActionMessage } from '../selection-ai/editorActionMessage';
import {
  createDefaultSelectionAiPref,
  selectionAiPrefOf,
  useSelectionAiPrefsStore,
} from '../store/selectionAiPrefs';

import { commentTranslationControllerFor } from './commentTranslationControllerRegistry';

/** FileEditorView → SelectionToolbar 的面板绑定（几何与复制回调由视图追加）。 */
export interface SelectionAiPanelBinding {
  selectionLabel: string;
  panelOpen: boolean;
  targets: AiDispatchTarget[];
  defaultTarget: AiDispatchTarget;
  defaultAutoSend: boolean;
  labelOf: (target: AiDispatchTarget) => string;
  onOpenPanel: () => void;
  onCollapsePanel: () => void;
  onClose: () => void;
  onAsk: (
    target: AiDispatchTarget,
    question: string,
    autoSend: boolean,
  ) => Promise<DispatchSelectionAiResult>;
  onQuickAction: (
    action: SelectionAiQuickAction,
    target: AiDispatchTarget,
    autoSend: boolean,
  ) => Promise<DispatchSelectionAiResult>;
  onTranslateSelection: () => Promise<DispatchSelectionAiResult>;
}

/**
 * 编辑器选中 AI 的宿主控制器。
 *
 * 收拢三件彼此耦合的东西：① 选区与工具栏状态（`selectionLines` / `toolbarPos` /
 * `aiPanelOpen`，后者的两个入口是点击与 ⌘K，必须单一事实源）；② 派发目标的偏好与
 * 候选（按项目持久化，候选每次从 store 读）；③ 派发成功/失败后的收尾语义。
 *
 * 从 `useFileEditorState` 抽出的直接原因：后者已接近 300 行红线，而本组逻辑与
 * 语言扩展 / 保存 / 预览无关（单一职责）。
 */
export function useSelectionAiController({
  tab,
  projectPath,
  editorViewRef,
}: {
  tab: FileTab;
  projectPath: string | null;
  editorViewRef: React.MutableRefObject<EditorView | null>;
}) {
  const [selectionLines, setSelectionLinesState] = useState<{
    startLine: number;
    endLine: number;
  } | null>(null);
  const [toolbarPos, setToolbarPos] = useState<{ top: number; left: number } | null>(null);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);

  /** 选区清空即收起面板（选区没了就没有可派发的上下文）。 */
  const setSelectionLines = useCallback((next: { startLine: number; endLine: number } | null) => {
    setSelectionLinesState(next);
    if (next === null) setAiPanelOpen(false);
  }, []);

  const storedPref = useSelectionAiPrefsStore((s) => s.byProject[tab.workspace.projectId]);
  const pref = useMemo(() => storedPref ?? createDefaultSelectionAiPref(), [storedPref]);
  // 候选与默认目标必须引用稳定：`selectionAi` binding 会原样展开成
  // `SelectionToolbar` / `FileEditorView`（两者都是 `React.memo`）的 props，
  // 每次渲染新建数组/对象会让它们的 memo 永久失效（本仓 C1 纪律）。
  const targets = useMemo(() => listDispatchTargets(tab.workspace, pref), [tab.workspace, pref]);
  const defaultTarget = useMemo(
    () => resolveDefaultTarget(tab.workspace, pref, targets),
    [tab.workspace, pref, targets],
  );

  const labelOf = useCallback(
    (target: AiDispatchTarget): string => {
      switch (target.kind) {
        case 'new-chat':
          return 'New Chat';
        case 'new-cli':
          return 'New Terminal';
        default: {
          const tabs = useEditorStore.getState().tabs[tab.workspace.key]?.tabs ?? [];
          return tabs.find((t) => t.id === target.tabId)?.title ?? target.tabId;
        }
      }
    },
    [tab.workspace.key],
  );

  const selectionLabel = useMemo(
    () =>
      selectionLines
        ? `${relativeToRoot(projectPath ?? '', tab.filePath)}:${selectionLines.startLine}-${selectionLines.endLine}`
        : '',
    [selectionLines, projectPath, tab.filePath],
  );

  const persistPref = useCallback(
    (target: AiDispatchTarget, autoSend: boolean) => {
      const projectId = tab.workspace.projectId;
      const previous = selectionAiPrefOf(projectId);
      useSelectionAiPrefsStore.getState().setPref(projectId, {
        target,
        newChat:
          target.kind === 'new-chat'
            ? { agentId: target.agentId, modelId: target.modelId }
            : previous.newChat,
        autoSend,
      });
    },
    [tab.workspace.projectId],
  );

  /** 派发成功：写回偏好 + 关闭面板 + 清选区（R9）。 */
  const finishDispatch = useCallback(() => {
    setSelectionLines(null);
    setToolbarPos(null);
    setAiPanelOpen(false);
  }, [setSelectionLines]);

  const buildMessage = useCallback(
    (action: EditorAction, range: { startLine: number; endLine: number }, question?: string) =>
      buildEditorActionMessage(
        action,
        range,
        { filePath: tab.filePath, projectPath },
        undefined,
        question,
      ),
    [tab.filePath, projectPath],
  );

  /**
   * 派发的唯一实现：快捷动作与 Ask 的差别只有「带不带问题」。
   * 成功收尾（写偏好 + 关面板 + 清选区）只写一遍。
   */
  const runDispatch = useCallback(
    async (
      action: EditorAction,
      target: AiDispatchTarget,
      autoSend: boolean,
      question?: string,
    ): Promise<DispatchSelectionAiResult> => {
      if (!selectionLines) return { ok: false, error: '当前没有选中代码' };
      const result = await dispatchSelectionAi(
        tab.workspace,
        target,
        buildMessage(action, selectionLines, question),
        { autoSend },
      );
      if (result.ok) {
        persistPref(target, autoSend);
        finishDispatch();
      }
      return result;
    },
    [selectionLines, tab.workspace, buildMessage, persistPref, finishDispatch],
  );

  const onAsk = useCallback(
    (target: AiDispatchTarget, question: string, autoSend: boolean) =>
      runDispatch('ask', target, autoSend, question),
    [runDispatch],
  );

  const onQuickAction = useCallback(
    (action: SelectionAiQuickAction, target: AiDispatchTarget, autoSend: boolean) =>
      runDispatch(action, target, autoSend),
    [runDispatch],
  );

  /**
   * 选区注释翻译：复用头部按钮的共享控制器（注册表按 EditorView 匹配），
   * 只翻译与选区行范围相交的注释组。同步可判定的错误就地返回（面板内联展示），
   * 延迟到扫描才知道的结果（零注释 / 竞争到运行中）经通知中心提示。
   */
  const onTranslateSelection = useCallback(async (): Promise<DispatchSelectionAiResult> => {
    if (!selectionLines) return { ok: false, error: '当前没有选中代码' };
    const view = editorViewRef.current;
    if (!view) return { ok: false, error: '编辑器尚未就绪' };
    const controller = commentTranslationControllerFor(view);
    if (!controller || !controller.supported) {
      return { ok: false, error: '当前文件不支持注释翻译' };
    }
    if (controller.isRunning()) return { ok: false, error: '翻译正在进行中' };

    const pending = controller.translateRange(selectionLines);
    finishDispatch();
    editorViewRef.current?.focus();
    void pending
      .then((result) => {
        if (result === null) notify('翻译正在进行中', 'error');
        else if (result.requestedSegments === 0) notify('选区没有可翻译的注释', 'error');
      })
      .catch(() => notify('注释翻译失败', 'error'));
    return { ok: true };
  }, [selectionLines, editorViewRef, finishDispatch]);

  const onOpenPanel = useCallback(() => setAiPanelOpen(true), []);
  const onCollapsePanel = useCallback(() => setAiPanelOpen(false), []);
  const onClose = useCallback(() => {
    setSelectionLines(null);
    setToolbarPos(null);
  }, [setSelectionLines]);

  /** ⌘K 处理器：仅选区非空时拦截；经稳定 ref 接入 CodeMirror keymap。 */
  const askSelectionRef = useRef<() => boolean>(() => false);
  const handleAskShortcut = useCallback((): boolean => {
    if (!selectionLines) return false;
    setAiPanelOpen(true);
    return true;
  }, [selectionLines]);
  useEffect(() => {
    askSelectionRef.current = handleAskShortcut;
  }, [handleAskShortcut]);

  // 同上：binding 是 memo 组件的直接 props，逐帧新建会让 memo 失效。
  const binding = useMemo<SelectionAiPanelBinding>(
    () => ({
      selectionLabel,
      panelOpen: aiPanelOpen,
      targets,
      defaultTarget,
      defaultAutoSend: pref.autoSend,
      labelOf,
      onOpenPanel,
      onCollapsePanel,
      onClose,
      onAsk,
      onQuickAction,
      onTranslateSelection,
    }),
    [
      selectionLabel,
      aiPanelOpen,
      targets,
      defaultTarget,
      pref.autoSend,
      labelOf,
      onOpenPanel,
      onCollapsePanel,
      onClose,
      onAsk,
      onQuickAction,
      onTranslateSelection,
    ],
  );

  return {
    selectionLines,
    setSelectionLines,
    toolbarPos,
    setToolbarPos,
    askSelectionRef,
    selectionAi: binding,
  };
}

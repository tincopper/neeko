/**
 * 层级 lens 的**激活通道**（图标 / 状态栏提示 → 0 静默 / 1 直跳 / N 开列表）+ 投影归属的
 * 生命周期。装配入口（`useFileEditorHierarchy`）调用它，再把返回的 `activate` 交给
 * `useHierarchyLens` —— 图标点击、状态栏提示与键位共用**同一条**分流
 * （`dispatchHierarchyResult`），「图标点开列表、状态栏直接跳走」这类漂移在结构上不可能发生。
 *
 * 为什么独立于 `useHierarchyLens`：后者是「装配 + 查询」（认识 LSP 能力与调度），
 * 本 hook 是「点击意图 → 编辑器动作」（认识导航与候选列表）。两者的变更原因不同，
 * 混在一起会让 lens 的文件规模与依赖面都无谓膨胀。
 *
 * 依赖方向：editor 域 → lsp 域公开面（类型），不反向依赖组件。
 */
import type { EditorView } from '@codemirror/view';
import { useEffect, useMemo } from 'react';

import type { HierarchyResult, HierarchyTarget } from '@/features/lsp';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { dispatchHierarchyResult } from '../../hooks/hierarchyDispatch';
import { useImplementationsOpener } from '../../hooks/useImplementationsOpener';
import type { useLspNavigation } from '../../hooks/useLspNavigation';
import {
  useHierarchyCursorStore,
  type HierarchyCursorActivate,
} from '../../store/hierarchyCursorStore';

import { wakeHierarchyLensEffect } from './hierarchyOverlay';

/** 跳转执行器（取自 `useLspNavigation` 的返回值，不另写一份签名 —— 两份必然漂移）。 */
export type HierarchyNavigateToLocation = ReturnType<typeof useLspNavigation>['navigateToLocation'];

interface UseHierarchyActivationParams {
  /**
   * 本编辑器的**投影归属键**（= `tab.id`，view 实例键）。
   *
   * `FileViewer` 保留所有 file tab 的编辑器（非活动 tab 只是 `display:none`），
   * 不按编辑器隔离的话，后台 dispatch / 关闭隐藏 tab 会覆盖或清空活动编辑器的提示。
   */
  projectionKey: string;
  /** 本 tab 是否活动（渲染期值；边沿驱动撤回与唤醒）。 */
  isActive: boolean;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  projectPath: string | null;
  projectId: ProjectId;
  tabKey: string;
  filePath: string;
  /** 跳转执行器（`useLspNavigation.navigateToLocation`，走 NavigateGoal）。 */
  navigateToLocation: HierarchyNavigateToLocation;
}

/**
 * 返回与 gutter 图标、状态栏提示共用的点击执行器。
 *
 * 注册**不按装配门控置空**：执行器表是按 `projectionKey` 记键的旁表，条目只有在 lens
 * 真正发布 overlay 时才会认领它 —— 门控关闭的编辑器没有投影，也就没有任何条目能用到它。
 */
export function useHierarchyActivation({
  projectionKey,
  isActive,
  editorViewRef,
  projectPath,
  projectId,
  tabKey,
  filePath,
  navigateToLocation,
}: UseHierarchyActivationParams): HierarchyCursorActivate {
  const navigateToTarget = useMemo(
    () =>
      (target: HierarchyTarget, preloadedContent?: string | null): void => {
        if (!projectPath) return;
        void navigateToLocation(
          {
            uri: target.uri,
            range: {
              start: { line: target.line, character: target.character },
              end: { line: target.line, character: target.character },
            },
          },
          projectPath,
          tabKey,
          projectId,
          filePath,
          preloadedContent ?? null,
        );
      },
    [navigateToLocation, projectPath, tabKey, projectId, filePath],
  );

  // 候选列表与键位共用同一个装配点（`useImplementationsOpener`）：两个入口若各写一份
  // `openImplementations`，跳转执行器就可能只有一处注入 navigate（见该模块头注释）。
  const openImplementations = useImplementationsOpener(projectId);

  /**
   * 图标点击 / 状态栏点击的**唯一**分流：0 静默 / 1 直跳 / N 开列表。
   *
   * 与键位共用 `dispatchHierarchyResult` —— 两处各写一遍分流就是行为漂移的来源。
   */
  const activate = useMemo(
    () => (entry: { role: HierarchyResult['role']; targets: HierarchyTarget[] }) => {
      dispatchHierarchyResult(
        { role: entry.role, targets: entry.targets, truncated: false },
        undefined,
        {
          jump: (target, preloadedContent) => navigateToTarget(target, preloadedContent),
          openList: (targets, hint) =>
            openImplementations(targets, hint, entry.role, navigateToTarget),
        },
      );
    },
    [navigateToTarget, openImplementations],
  );

  /**
   * 执行器登记（模块级旁表，按 `projectionKey` 记键）。
   *
   * 条目由投影在 CodeMirror 更新里写、执行器在这里写，两者时序不确定（扩展重建 /
   * StrictMode 双挂载 / tab 切换）—— 按 key 登记后，认领条目时按同样 key 取执行器，
   * 与写入顺序无关。卸载时撤回**自己的**键：隐藏 tab 的清理不得清掉活动编辑器的提示。
   */
  useEffect(() => {
    useHierarchyCursorStore.getState().setActivate(projectionKey, activate);
    return () => {
      useHierarchyCursorStore.getState().setActivate(projectionKey, null);
      useHierarchyCursorStore.getState().clear(projectionKey);
    };
  }, [activate, projectionKey]);

  // 被切走即撤回本编辑器的提示（`clear` 按归属键判定：隐藏 tab 不得清掉活动 tab 的条目）。
  // 切回则**唤醒调度器**补跑一轮：非活动期间一轮都不发（零请求），若只靠用户下一次
  // 滚动/编辑触发，图标要等到那时才出现 —— 而用户切回来就是为了看这个文件。
  useEffect(() => {
    if (!isActive) {
      useHierarchyCursorStore.getState().clear(projectionKey);
      return;
    }
    const view = editorViewRef.current;
    if (!view) return;
    try {
      view.dispatch({ effects: wakeHierarchyLensEffect.of(null) });
    } catch {
      // 视图在 effect 与 dispatch 之间被销毁。
    }
  }, [isActive, projectionKey, editorViewRef]);

  return activate;
}

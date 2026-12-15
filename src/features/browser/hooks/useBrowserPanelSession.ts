import { useEffect, useRef } from 'react';

import { useProjectBrowserStore, type BrowserPanelState } from '@/shared/store/browserStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useUiStateStore } from '@/shared/store/uiStateStore';
import { selectZoneRuntime } from '@/shared/ui-scope';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { browserClose, browserSetVisible } from '../api/browserApi';

import { BROWSER_VIEW, getProjectBrowserLabel } from './useBrowserConstants';

/**
 * 该项目右槽此刻**是否就在显示**浏览器面板 —— webview 显隐的唯一判据。
 *
 * zone 运行态已按项目分槽（`byProject[*].zones`），所以这里只需读投影，不需要任何
 * 「切项目时该激活谁 / 该不该收起」的决策：每个项目自己的前台就是答案。曾经那份
 * 切换项目时的 dock 决策模块（59 行 + 测试）解决的是「全局唯一的右槽前台 vs 项目级浏览器」，
 * 分槽后问题本身消失（design §8）。
 */
function browserZoneFrontVisible(projectId: ProjectId | null): boolean {
  const zone = selectZoneRuntime(useUiStateStore.getState(), projectId).zones.right;
  return zone.expanded === true && zone.activeView === BROWSER_VIEW;
}

interface UseBrowserPanelSessionParams {
  activeProjectId: ProjectId | null;
  label: string | null;
  browserState: BrowserPanelState | null;
  /** 需要写入（mount 恢复时置 true），故为可变结构而非只读 RefObject */
  isCreatedRef: { current: boolean };
  setVisible: (visible: boolean) => Promise<void>;
  navigate: (url: string) => Promise<void>;
  syncBoundsNextFrame: () => void;
  disarmAutoRefresh: () => void;
  disarmLoadingTimeout: () => void;
}

/**
 * 浏览器面板会话生命周期：项目切换（隐藏旧项目 webview + 记活跃）/ 挂载恢复 /
 * dock 可见性跟随 / beforeunload 清理 / 卸载清理。
 *
 * 只编排「何时显示/销毁」，不实现导航与事件解析；行为回调由 useBrowserPanel 注入。
 */
export function useBrowserPanelSession({
  activeProjectId,
  label,
  browserState,
  isCreatedRef,
  setVisible,
  navigate,
  syncBoundsNextFrame,
  disarmAutoRefresh,
  disarmLoadingTimeout,
}: UseBrowserPanelSessionParams): void {
  /** 上一个渲染期的项目身份：`setVisible` 只作用于**当前** label，隐藏旧 webview 必须用显式 label。 */
  const previousProjectIdRef = useRef<ProjectId | null>(activeProjectId);

  // 切项目：隐藏上一个项目的 webview（它已经不是当前 label 了，`setVisible` 够不着它），
  // 再把新项目记为活跃（驱动闲置回收）。dock 侧**零决策** —— 见 `browserZoneFrontVisible`。
  useEffect(() => {
    const previous = previousProjectIdRef.current;
    previousProjectIdRef.current = activeProjectId;
    if (!activeProjectId) return;

    if (previous && previous !== activeProjectId) {
      browserSetVisible(getProjectBrowserLabel(previous), false).catch((err) =>
        reportFrontendError('browser.setVisible', err),
      );
    }
    useProjectBrowserStore.getState().setPanelState(activeProjectId, { lastActiveAt: Date.now() });
  }, [activeProjectId]);

  // 挂载 / 切项目后：按**该项目**右槽前台恢复 webview（已创建则直接显示/隐藏，未创建则接管
  // 待导航 URL 或隐藏孤儿 webview）。
  useEffect(() => {
    if (!activeProjectId) return;

    if (browserState?.isCreated) {
      isCreatedRef.current = true;
      const shouldBeVisible = browserZoneFrontVisible(activeProjectId);
      setVisible(shouldBeVisible);
      if (shouldBeVisible) {
        // 延迟到下一帧布局完成后采样,避免 mount 时 flex layout 未稳定
        syncBoundsNextFrame();
      }
    } else {
      const { url: pendingUrl } = browserState ?? {};
      if (pendingUrl) {
        // 有 URL 但 webview 未创建:外部 navigateTo 或闲置回收后重建
        void navigate(pendingUrl);
      } else if (label) {
        // No pending navigation — hide any orphaned webview
        browserSetVisible(label, false).catch((err) =>
          reportFrontendError('browser.setVisible', err),
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  // 跟随 dock：本项目右槽前台进出浏览器时同步 webview 显隐。
  //
  // 订阅全量快照后再**投影 + 比较原始布尔**：zone 写入现在按项目分槽，若直接照抄
  // 「有变化就 setVisible」，别的项目的面板开合、乃至任意布局偏好写入都会打一次无意义的
  // IPC。`activeProjectId` 进依赖数组让基线跟着切换重置（否则「上一个是浏览器前台、
  // 新项目也开浏览器」会被判成「没变化」而永远不显示）。
  useEffect(() => {
    let last = browserZoneFrontVisible(activeProjectId);
    const unsubscribe = useUiStateStore.subscribe(() => {
      const next = browserZoneFrontVisible(useProjectStore.getState().activeProjectId);
      if (next === last) return;
      last = next;
      setVisible(next);
    });
    return () => unsubscribe();
  }, [activeProjectId, setVisible]);

  // Before page unloads, close the child webview
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (activeProjectId && label) {
        browserClose(label).catch((err) => reportFrontendError('browser.close', err));
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [activeProjectId, label]);

  // Hide webview on unmount instead of destroying it
  useEffect(() => {
    return () => {
      disarmAutoRefresh();
      disarmLoadingTimeout();
      if (activeProjectId) setVisible(false);
    };
  }, [activeProjectId, setVisible, disarmAutoRefresh, disarmLoadingTimeout]);
}

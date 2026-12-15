import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { panelView } from '@/shared/dock';
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectBrowserStore } from '@/shared/store/browserStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useUiStateStore } from '@/shared/store/uiStateStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { resetUiState } from '@/testing/uiState';

import { browserSetVisible } from '../../api/browserApi';
import { useBrowserPanelSession } from '../useBrowserPanelSession';

vi.mock('../../api/browserApi', () => ({
  browserClose: vi.fn().mockResolvedValue(undefined),
  browserSetVisible: vi.fn().mockResolvedValue(undefined),
}));

type Params = Parameters<typeof useBrowserPanelSession>[0];

const P1 = 'proj-1' as ProjectId;
const P2 = 'proj-2' as ProjectId;

function makeParams(overrides: Partial<Params> = {}): Params {
  return {
    activeProjectId: P1,
    label: 'neeko-browser-proj-1',
    browserState: null,
    isCreatedRef: { current: false },
    setVisible: vi.fn().mockResolvedValue(undefined),
    navigate: vi.fn().mockResolvedValue(undefined),
    syncBoundsNextFrame: vi.fn(),
    disarmAutoRefresh: vi.fn(),
    disarmLoadingTimeout: vi.fn(),
    ...overrides,
  };
}

/** 该项目已创建浏览器面板时的 store 快照（renderHook 的 props 就是它的投影）。 */
function createdBrowserState(projectId: ProjectId) {
  return {
    ...useProjectBrowserStore.getState().getPanelState(projectId),
    isCreated: true,
    url: 'https://a.com',
  };
}

/**
 * 种出「该项目右槽前台就是浏览器面板」的现场。
 *
 * zone 运行态按项目分槽：写它需要经 `activateView`（项目身份在 store 内部解析
 * `activeProjectId`），所以这里先切当前项目、写完再切回去。
 */
function seedBrowserFront(projectId: ProjectId): void {
  useProjectStore.setState({ activeProjectId: projectId });
  useUiStateStore.getState().activateView(panelView('browser'));
}

beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.setState({ projects: [] });
  useProjectBrowserStore.setState({ states: {} });
  resetUiState(P1);
});

describe('useBrowserPanelSession — 项目切换 webview 显隐', () => {
  it('should_hide_webview_when_switching_to_project_without_browser', () => {
    const setVisible = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook((props: Params) => useBrowserPanelSession(props), {
      initialProps: makeParams({ setVisible }),
    });
    vi.mocked(browserSetVisible).mockClear(); // 清掉 mount 期兜底隐藏调用

    act(() => {
      useProjectStore.setState({ activeProjectId: P2 });
      rerender(makeParams({ activeProjectId: P2, label: 'neeko-browser-proj-2', setVisible }));
    });

    // 离开项目即隐藏：旧项目的 webview 不是当前 label，只能显式按 label 关
    expect(browserSetVisible).toHaveBeenCalledWith('neeko-browser-proj-1', false);
    // 新项目没开浏览器 ⇒ 不显示（不是「切过去一律弹出来」）
    expect(setVisible).not.toHaveBeenCalledWith(true);
    expect(useProjectBrowserStore.getState().getPanelState(P2)?.lastActiveAt).toBeGreaterThan(0);
  });

  it('should_show_webview_when_switching_back_to_project_whose_zone_front_is_browser', () => {
    seedBrowserFront(P1);
    useProjectStore.setState({ activeProjectId: P2 });

    const setVisible = vi.fn().mockResolvedValue(undefined);
    const syncBoundsNextFrame = vi.fn();
    const isCreatedRef = { current: false };
    const { rerender } = renderHook((props: Params) => useBrowserPanelSession(props), {
      initialProps: makeParams({
        activeProjectId: P2,
        label: 'neeko-browser-proj-2',
        setVisible,
        syncBoundsNextFrame,
        isCreatedRef,
      }),
    });
    vi.mocked(browserSetVisible).mockClear();

    act(() => {
      useProjectStore.setState({ activeProjectId: P1 });
      rerender(
        makeParams({
          activeProjectId: P1,
          browserState: createdBrowserState(P1),
          setVisible,
          syncBoundsNextFrame,
          isCreatedRef,
        }),
      );
    });

    // 已开启 + 该项目 zone 前台是浏览器 ⇒ 显示（判据来自该项目的现场，不是全局单值）
    expect(setVisible).toHaveBeenCalledWith(true);
    expect(syncBoundsNextFrame).toHaveBeenCalled();
    expect(browserSetVisible).toHaveBeenCalledWith('neeko-browser-proj-2', false);
  });

  it('should_keep_webview_hidden_when_project_has_browser_but_zone_front_is_not_browser', () => {
    // 该项目开过浏览器，但右槽前台是别的面板（用户自己切的）⇒ 切回来不自动显示
    useProjectStore.setState({ activeProjectId: P1 });
    useUiStateStore.getState().activateView(panelView('files'));
    useProjectStore.setState({ activeProjectId: P2 });

    const setVisible = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook((props: Params) => useBrowserPanelSession(props), {
      initialProps: makeParams({
        activeProjectId: P2,
        label: 'neeko-browser-proj-2',
        setVisible,
      }),
    });

    act(() => {
      useProjectStore.setState({ activeProjectId: P1 });
      rerender(
        makeParams({ activeProjectId: P1, browserState: createdBrowserState(P1), setVisible }),
      );
    });

    expect(setVisible).not.toHaveBeenCalledWith(true);
    expect(setVisible).toHaveBeenCalledWith(false);
  });
});

describe('useBrowserPanelSession — dock 跟随', () => {
  it('should_not_react_to_other_projects_writes', () => {
    const setVisible = vi.fn().mockResolvedValue(undefined);
    resetUiState(P1); // 当前项目 P1，右槽前台还不是浏览器
    renderHook(() => useBrowserPanelSession(makeParams({ setVisible })));
    setVisible.mockClear();

    act(() => {
      // 后台项目 P2 的底部槽位写入（`bottomSlice` 允许写别的项目）：不是本项目
      // 的 zone 事实，不得触发本项目 webview 的显隐（那是真实 IPC）
      useBottomPanelStore.getState().beginFlow(P2, 'debug');
    });
    expect(setVisible).not.toHaveBeenCalled();

    act(() => {
      useUiStateStore.getState().activateView(panelView('browser'));
    });
    expect(setVisible).toHaveBeenCalledWith(true);
  });

  it('should_reset_follow_baseline_on_project_switch', () => {
    // 旧项目右槽前台 = 浏览器（跟随基线 = true）
    seedBrowserFront(P2);

    const setVisible = vi.fn().mockResolvedValue(undefined);
    const isCreatedRef = { current: false };
    const { rerender } = renderHook((props: Params) => useBrowserPanelSession(props), {
      initialProps: makeParams({
        activeProjectId: P2,
        label: 'neeko-browser-proj-2',
        browserState: createdBrowserState(P2),
        setVisible,
        isCreatedRef,
      }),
    });
    expect(setVisible).toHaveBeenCalledWith(true);

    act(() => {
      useProjectStore.setState({ activeProjectId: P1 });
      rerender(
        makeParams({
          activeProjectId: P1,
          browserState: createdBrowserState(P1),
          setVisible,
          isCreatedRef,
        }),
      );
      setVisible.mockClear();
    });

    // 新项目的基线必须重置，否则「上一个项目是浏览器前台」会把本次变化判成「没变化」
    act(() => {
      useUiStateStore.getState().activateView(panelView('browser'));
    });
    expect(setVisible).toHaveBeenCalledWith(true);
  });
});

describe('useBrowserPanelSession — 卸载清理', () => {
  it('unmount 时解除武装并隐藏 webview', () => {
    const params = makeParams();
    const { unmount } = renderHook(() => useBrowserPanelSession(params));

    unmount();

    expect(params.disarmAutoRefresh).toHaveBeenCalledTimes(1);
    expect(params.disarmLoadingTimeout).toHaveBeenCalledTimes(1);
    expect(params.setVisible).toHaveBeenCalledWith(false);
  });
});

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppViewStore } from '@/shared/store/appViewStore';
import { flushMicrotasks } from '@/testing/async';

/**
 * 铺满偏好的 storage key（字面量，与 `useTasksMaximizedPreference` 的私有常量同值）。
 *
 * 这里刻意不 import 那个常量：它是**本域私有**的实现细节，而本测试要钉的正是
 * 「换个 key 就会丢偏好」这条跨模块契约 —— 用同一个导出会让两边一起改而测不出问题。
 */
const TASKS_MAXIMIZED_STORAGE_KEY = 'neeko.work-items.maximized';

// 判据 hook 的逻辑由它自己的单测钉住；这里 mock 掉以隔离 store 装配，
// 只测 AppCenter 吃判据后的**几何**（折叠/分栏/handle 禁用）。
// 开关必须走 zustand store 而不是裸模块变量：AppCenter 是 React.memo —— 裸变量翻转
// 后 rerender 会被 props 浅比较拦下（内部订阅才能穿透 memo）。
const contentFlag = vi.hoisted(() => ({ setContent: () => {} }));
const CENTER_LAYOUT_STORAGE_KEY =
  'react-resizable-panels:neeko-center-split:center-project:center-tasks';

vi.mock('@/app/hooks/useWorkspaceContentState', async () => {
  const { create } = await import('zustand');
  const useFlag = create(() => ({ hasContent: true }));
  contentFlag.setContent = (v: boolean) => useFlag.setState({ hasContent: v });
  return {
    useWorkspaceContentState: () => {
      const hasContent = useFlag((s) => s.hasContent);
      // 组件只消费 hasRealContent；给一个合法的 centerState 让形状与真实 hook 一致
      // （形状不一致的 mock 会让「消费方偷偷重算布尔」这类回归测不出来）。
      return {
        centerState: hasContent ? 'editor' : 'guide',
        hasRealContent: hasContent,
      };
    },
  };
});

// Mock the three center views so the routing test focuses on which one mounts.
vi.mock('@/app/components/ProjectView', () => ({
  default: () => <div data-testid="view-workspace">Workspace</div>,
}));
vi.mock('@/features/settings/components/SettingsView', () => ({
  default: () => <div data-testid="view-settings">Settings</div>,
}));
// 探针：把子树看到的可见性写进 DOM —— AppCenter 的职责只是「声明可见性」，
// 拉取门控由子树（LibraryPanel / SkillContent）自己按 `useVisible()` 做。
vi.mock('@/app/dock/wrappers/LibraryPanelWrapper', async () => {
  const { useVisible } = await import('@/shared/contexts');
  const Probe = () => <div data-testid="view-library" data-visible={String(useVisible())} />;
  return { default: Probe };
});
// Tasks 走同一个可见性契约：常驻挂载 + `hidden` 切换，拉取门控在子树自己身上。
vi.mock('@/app/dock/wrappers/TasksPanelWrapper', async () => {
  const { useVisible } = await import('@/shared/contexts');
  // 探针同时上报**几何接线**（铺满 props）与可见性 —— AppCenter 的职责只是注入与声明，
  // 铺满/还原按钮的真行为由 header 自己的测试钉住。
  const Probe = ({
    maximized = false,
    canMaximize = false,
    onToggleMaximize,
  }: {
    maximized?: boolean;
    canMaximize?: boolean;
    onToggleMaximize?: () => void;
  }) => (
    <div
      data-testid="view-tasks"
      data-visible={String(useVisible())}
      data-maximized={String(maximized)}
      data-can-maximize={String(canMaximize)}
    >
      <button type="button" onClick={onToggleMaximize}>
        toggle maximize
      </button>
    </div>
  );
  return { default: Probe };
});

import AppCenter from '../AppCenter';

/**
 * 元素是否落在 display:none 的祖先里（2026-11-22 起中心区是分栏：library 独占时
 * `hidden` 加在整条分栏 Group 上，workspace 的**直系父层**不再是隐藏声明者，
 * 所以要向上走）。
 */
// eslint-disable-next-line testing-library/no-node-access -- hidden 是 DOM 形态事实，无查询等价物
const isHidden = (el: HTMLElement) => {
  // eslint-disable-next-line testing-library/no-node-access
  let node: HTMLElement | null = el;
  while (node !== null) {
    if (node.classList.contains('hidden')) return true;
    // eslint-disable-next-line testing-library/no-node-access
    node = node.parentElement;
  }
  return false;
};

describe('AppCenter — single-source center routing (appViewStore)', () => {
  beforeEach(() => {
    useAppViewStore.setState({ appView: 'normal' });
    vi.restoreAllMocks();
  });

  it('renders ProjectView for the normal view, with Library pre-mounted hidden', async () => {
    useAppViewStore.setState({ appView: 'normal' });
    render(<AppCenter />);
    expect(screen.getByTestId('view-workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('view-settings')).not.toBeInTheDocument();
    // Library 子树启动即挂载（hidden）：首进切换不经过 lazy 挂载间隙
    await act(async () => {
      await flushMicrotasks();
    });
    const library = screen.getByTestId('view-library');
    expect(isHidden(library)).toBe(true);
  });

  it('首进 Library 不重挂载：normal → library 只切 hidden，DOM 节点保持不变', async () => {
    useAppViewStore.setState({ appView: 'normal' });
    render(<AppCenter />);
    await act(async () => {
      await flushMicrotasks();
    });
    const library = screen.getByTestId('view-library');
    expect(isHidden(library)).toBe(true);

    act(() => useAppViewStore.setState({ appView: 'library' }));
    // 同一 DOM 节点 ⇒ 没有卸载 / 重新挂载，也就没有首帧空绘制
    expect(screen.getByTestId('view-library')).toBe(library);
    expect(isHidden(library)).toBe(false);
  });

  it('向 Library 子树声明可见性：隐藏态 false、激活态 true', async () => {
    useAppViewStore.setState({ appView: 'normal' });
    render(<AppCenter />);
    // 常驻挂载 ≠ 可见：子树据此门控 mount 拉取，启动期不花 IPC
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('view-library')).toHaveAttribute('data-visible', 'false');

    act(() => useAppViewStore.setState({ appView: 'library' }));
    expect(screen.getByTestId('view-library')).toHaveAttribute('data-visible', 'true');
  });

  it('renders SettingsView only when appView is settings', () => {
    useAppViewStore.setState({ appView: 'settings' });
    render(<AppCenter />);
    expect(screen.getByTestId('view-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('view-workspace')).not.toBeInTheDocument();
  });

  it('renders LibraryPanel when appView is library', async () => {
    useAppViewStore.setState({ appView: 'library' });
    render(<AppCenter />);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('view-library')).toBeInTheDocument();
    // 工作区常驻但隐藏（hidden 类在无语义包装层上，无 Testing Library 等价查询）
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(true);
  });

  it('keeps Library mounted (hidden) after switching away — no remount flash', async () => {
    useAppViewStore.setState({ appView: 'library' });
    const { rerender } = render(<AppCenter />);
    await act(async () => {
      await flushMicrotasks();
    });
    const library = screen.getByTestId('view-library');

    act(() => useAppViewStore.setState({ appView: 'normal' }));
    rerender(<AppCenter />);
    expect(screen.getByTestId('view-workspace')).toBeInTheDocument();
    // 常驻：切走后仍在 DOM（hidden），再进无需重挂载
    expect(screen.getByTestId('view-library')).toBe(library);
    expect(isHidden(library)).toBe(true);
  });
});

describe('AppCenter — tasks 中心分栏（工作区 │ 看板并存）', () => {
  /**
   * 2026-11-22 起 tasks 不再独占中心：打开 = 分栏右格在场，工作区**保持可见**
   * （看板按激活项目展示工作项，盖掉工作区等于断了项目上下文）。分栏格是
   * **条件挂载**（tasksActive ∧ 工作区有内容才在场），关掉即卸载 —— 重开时
   * lazy chunk 已解析、数据按项目槽缓存、视图偏好走 localStorage，重挂只丢
   * 选中态/搜索词。
   *
   * 工作区**无内容**（引导页/欢迎页态）时看板**独占中心**：分栏整条让位（hidden），
   * Tasks 以全宽容器顶上（声明式几何，与 Library 让位同构）。曾经用「左格命令式
   * collapse」实现，被 v4 deferred 布局结算覆盖（实测停在 50/50）且折叠态仍留
   * handle/gap —— 改为声明式让位，无竞态。判据语义由 `useWorkspaceContentState`
   * 自己的单测钉住，这里锁几何接线。
   */
  beforeEach(() => {
    useAppViewStore.setState({ appView: 'normal' });
    act(() => contentFlag.setContent(true));
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('未进入过 tasks 时不挂载它的子树（lazy chunk 不提前解析）', async () => {
    useAppViewStore.setState({ appView: 'normal' });
    render(<AppCenter />);
    // 等 Library 的 lazy 解析完，确认 tasks 不是「还没解析完」而是「没挂」
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('view-library');
    expect(screen.queryByTestId('view-tasks')).not.toBeInTheDocument();
  });

  it('打开 tasks（工作区有内容）：分栏在手，handle 可拖', async () => {
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    expect(isHidden(tasks)).toBe(false);
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(false);
    expect(tasks).toHaveAttribute('data-visible', 'true');
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('打开 tasks（工作区无内容）：看板独占 —— 分栏整条 hidden（ProjectView 保持挂载），Tasks 全宽容器顶上', async () => {
    act(() => contentFlag.setContent(false));
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);
    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');

    // 分栏整条让位：ProjectView 的 DOM 仍在（TerminalInsert / file-drop 注册不丢），
    // 但不占几何
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(true);
    // 看板以全宽容器在场（不是分栏右格）且可见
    expect(isHidden(tasks)).toBe(false);
    expect(tasks).toHaveAttribute('data-visible', 'true');
    // 分栏右格不在场（几何只有一个所有者）
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();

    // 内容出现（如从看板 Run 打开了终端 tab）→ 分栏恢复、独占容器退场
    act(() => contentFlag.setContent(true));
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('view-tasks');
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(false);
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);
  });

  it('关闭 tasks：分栏格卸载，工作区保持可见', async () => {
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('view-tasks');

    act(() => useAppViewStore.setState({ appView: 'normal' }));

    // 条件格：关闭即卸载（不占几何），工作区回到独占
    expect(screen.queryByTestId('view-tasks')).not.toBeInTheDocument();
    expect(screen.getByTestId('view-workspace')).toBeInTheDocument();
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(false);
  });

  it('打开 library 时整条分栏让位（library 独占不变），tasks 格不在场', async () => {
    useAppViewStore.setState({ appView: 'library' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('view-library')).toBeInTheDocument();
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(true);
    expect(screen.queryByTestId('view-tasks')).not.toBeInTheDocument();
  });
});

describe('AppCenter — tasks 铺满中心区（用户偏好分支）', () => {
  /**
   * 铺满 = 与「工作区无内容自动全宽」**同一条几何路径**的用户偏好分支：
   * `tasksOwnsCenter = tasksActive && (tasksMaximized || !hasRealContent)`。
   *
   * 判据（design §3 的四态矩阵）：
   * - 铺满 ⇒ 分栏整条 hidden（ProjectView 保持挂载）、独占中心挂载点顶上、分栏右格**不挂载**；
   * - 还原 ⇒ 回到分栏右格，分栏比例不变（`SPLIT_ID` / `CENTER_PANEL_IDS` 未动）。
   */
  beforeEach(() => {
    useAppViewStore.setState({ appView: 'normal' });
    act(() => contentFlag.setContent(true));
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('铺满偏好为 true 且有内容：独占中心、分栏右格不挂载、只有一份 Tasks', async () => {
    window.localStorage.setItem(TASKS_MAXIMIZED_STORAGE_KEY, 'true');
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    // ProjectView 保持挂载但被 hidden（TerminalInsert / file-drop 注册不丢）
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(true);
    expect(isHidden(tasks)).toBe(false);
    // 分栏右格不在场（几何只有一个所有者）
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    // 铺满态：不双挂
    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);
    // 铺满 props 注入正确
    expect(tasks).toHaveAttribute('data-maximized', 'true');
    expect(tasks).toHaveAttribute('data-can-maximize', 'true');
  });

  it('默认（无偏好）走分栏右格，注入「可铺满」但非铺满', async () => {
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    expect(tasks).toHaveAttribute('data-maximized', 'false');
    expect(tasks).toHaveAttribute('data-can-maximize', 'true');
    expect(isHidden(tasks)).toBe(false);
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('点击还原：回到分栏右格并恢复已保存的非默认分栏比例', async () => {
    window.localStorage.setItem(TASKS_MAXIMIZED_STORAGE_KEY, 'true');
    window.localStorage.setItem(
      CENTER_LAYOUT_STORAGE_KEY,
      JSON.stringify({ 'center-project': 70, 'center-tasks': 30 }),
    );
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(true);

    fireEvent.click(within(tasks).getByRole('button', { name: 'toggle maximize' }));

    // 回到分栏：ProjectView 可见、handle 回来、Tasks 仍在且只有一份。
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(false);
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);
    expect(screen.getByTestId('view-tasks')).toHaveAttribute('data-maximized', 'false');
    expect(screen.getByTestId('center-project')).toHaveStyle({ flex: '70 1 0px' });
    expect(screen.getByTestId('center-tasks')).toHaveStyle({ flex: '30 1 0px' });
  });

  it('工作区无内容 + 铺满偏好：自动全宽仍生效，canMaximize=false（无切换入口）', async () => {
    act(() => contentFlag.setContent(false));
    window.localStorage.setItem(TASKS_MAXIMIZED_STORAGE_KEY, 'true');
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(true);
    expect(isHidden(tasks)).toBe(false);
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    // 无内容 ⇒ 不显示切换入口（已自动全宽）
    expect(tasks).toHaveAttribute('data-can-maximize', 'false');
  });

  it('hasRealContent 改变时保留显式铺满偏好', async () => {
    act(() => contentFlag.setContent(false));
    window.localStorage.setItem(TASKS_MAXIMIZED_STORAGE_KEY, 'true');
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    const initialTasks = screen.getByTestId('view-tasks');
    expect(initialTasks).toHaveAttribute('data-maximized', 'true');
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();

    act(() => contentFlag.setContent(true));

    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);
    expect(screen.getByTestId('view-tasks')).toHaveAttribute('data-maximized', 'true');
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
  });

  it('离开 Tasks 再回来（library → tasks）：铺满偏好不丢', async () => {
    window.localStorage.setItem(TASKS_MAXIMIZED_STORAGE_KEY, 'true');
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('view-tasks');
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();

    act(() => useAppViewStore.setState({ appView: 'library' }));
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('view-library');
    // 条件格关闭即卸载（不占几何）—— 偏好必须活在组件之外才活得下来。
    expect(screen.queryByTestId('view-tasks')).not.toBeInTheDocument();

    act(() => useAppViewStore.setState({ appView: 'tasks' }));

    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    expect(tasks).toHaveAttribute('data-maximized', 'true');
    expect(isHidden(screen.getByTestId('view-workspace'))).toBe(true);
    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);
  });

  it('从铺满切回分栏时只挂载一份 Tasks（不在两个挂载点同时出现）', async () => {
    window.localStorage.setItem(TASKS_MAXIMIZED_STORAGE_KEY, 'true');
    useAppViewStore.setState({ appView: 'tasks' });
    render(<AppCenter />);

    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    fireEvent.click(within(tasks).getByRole('button', { name: 'toggle maximize' }));
    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);

    fireEvent.click(
      within(screen.getByTestId('view-tasks')).getByRole('button', { name: 'toggle maximize' }),
    );
    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { appViewKey, panelView, tabKindView, type DockSlot, type ViewKey } from '@/shared/dock';
import { useAppViewStore } from '@/shared/store/appViewStore';
import { useDockStore } from '@/shared/store/dockStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { resetUiState, uiZones } from '@/testing/uiState';
import { TooltipProvider } from '@/ui/Tooltip';

import DockBarButton, { DOCK_BAR_MOVE_BINDINGS, DOCK_BAR_MOVE_SHORTCUTS } from '../DockBarButton';

const LIBRARY = appViewKey('library');
const TASKS = appViewKey('tasks');
const FILES = panelView('files');
const PROJECTS = panelView('projects');
const AGENT_CHAT = tabKindView('agent-chat');

interface Handlers {
  onMove?: (view: ViewKey, slot: DockSlot) => void;
  onOpenTab?: (view: ViewKey, slot: DockSlot) => void;
  frontTabKind?: string | null;
}

function renderButton(view: ViewKey, side: DockSlot = 'left', handlers: Handlers = {}): void {
  render(
    <TooltipProvider>
      <DockBarButton
        view={view}
        side={side}
        onMove={handlers.onMove}
        onOpenTab={handlers.onOpenTab}
        frontTabKind={handlers.frontTabKind ?? null}
      />
    </TooltipProvider>,
  );
}

/** 高亮类在装饰性内层 span 上，无 Testing Library 等价查询。 */
function innerSpanOf(label: string): HTMLElement {
  const button = screen.getByRole('button', { name: new RegExp(`^${label}`) });
  // eslint-disable-next-line testing-library/no-node-access
  return button.querySelector('span') as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  // 立一个当前项目：zone 类 action 的项目身份由 store 解析 `activeProjectId`。
  resetUiState();
  useAppViewStore.setState({ appView: 'normal' });
  useDockStore.getState().setSlotExpanded('right', false);
  useDockStore.getState().activateView(PROJECTS);
});

describe('DockBarButton — 左栏 Tasks 入口', () => {
  it('tasks 与 library 同一形态：中心视图激活时高亮，normal 下不亮', () => {
    useAppViewStore.setState({ appView: 'tasks' });
    renderButton(TASKS, 'left');
    expect(innerSpanOf('Tasks').className).toContain('bg-bg-selected');
  });

  it('点一下进中心分栏：左栏保持展开（tasks 与 library 的分野，见 dockStore 契约）', () => {
    useDockStore.getState().setSlotExpanded('left', true);
    renderButton(TASKS, 'left');

    fireEvent.click(screen.getByRole('button', { name: /^Tasks/ }));

    expect(useAppViewStore.getState().appView).toBe('tasks');
    // tasks 是「工作区 │ 看板」的中心分栏：看板按项目存数据，收起左栏等于让用户
    // 看不见自己在看哪个项目 —— 左栏不动（library 才走 enterCenterView 收起）
    expect(uiZones().left.expanded).toBe(true);
    expect(useDockStore.getState().leftZoneExpandedBeforeLibrary).toBeNull();
  });
});

describe('DockBarButton — 选中态按 activation.kind 分发', () => {
  it('appView 类（Library）：中心视图激活时高亮（它永不进 zone）', () => {
    useAppViewStore.setState({ appView: 'library' });
    renderButton(LIBRARY);

    expect(innerSpanOf('Library').className).toContain('bg-bg-selected');
  });

  it('appView 类：normal 视图下不高亮', () => {
    renderButton(LIBRARY);

    expect(innerSpanOf('Library').className).not.toContain('bg-bg-selected');
  });

  it('toggleZone 类：该视图在其槽内前台且展开时高亮', () => {
    useDockStore.getState().activateView(FILES);
    renderButton(FILES, 'right');

    expect(innerSpanOf('Files').className).toContain('bg-bg-selected');
  });

  it('toggleZone 类：槽被收起后不高亮', () => {
    useDockStore.getState().activateView(FILES);
    useDockStore.getState().setSlotExpanded('right', false);
    renderButton(FILES, 'right');

    expect(innerSpanOf('Files').className).not.toContain('bg-bg-selected');
  });
});

describe('DockBarButton — 点击走 store 的统一 toggleView', () => {
  it('点 Library 切换 appView（与左栏互斥）', () => {
    renderButton(LIBRARY);
    fireEvent.click(screen.getByRole('button', { name: /^Library/ }));

    expect(useAppViewStore.getState().appView).toBe('library');
    expect(uiZones().left.expanded).toBe(false);
  });

  it('点已在前台的 dock 图标 → 收起该槽', () => {
    useDockStore.getState().activateView(FILES);
    renderButton(FILES, 'right');
    fireEvent.click(screen.getByRole('button', { name: /^Files/ }));

    expect(uiZones().right.expanded).toBe(false);
  });
});

describe('DockBarButton — 键盘等价操作（Alt+←/→ 换边）', () => {
  it('右栏图标按 Alt+ArrowLeft → 移到左栏', () => {
    const onMove = vi.fn();
    renderButton(FILES, 'right', { onMove });

    fireEvent.keyDown(screen.getByRole('button', { name: /^Files/ }), {
      key: 'ArrowLeft',
      altKey: true,
    });

    expect(onMove).toHaveBeenCalledWith(FILES, 'left');
  });

  it('左栏图标按 Alt+ArrowRight → 移到右栏', () => {
    const onMove = vi.fn();
    renderButton(PROJECTS, 'left', { onMove });

    fireEvent.keyDown(screen.getByRole('button', { name: /^Projects/ }), {
      key: 'ArrowRight',
      altKey: true,
    });

    expect(onMove).toHaveBeenCalledWith(PROJECTS, 'right');
  });

  it('已在目标栏的方向键是 no-op（不能把「移到同槽」解释成追加到末尾）', () => {
    const onMove = vi.fn();
    renderButton(FILES, 'right', { onMove });

    fireEvent.keyDown(screen.getByRole('button', { name: /^Files/ }), {
      key: 'ArrowRight',
      altKey: true,
    });

    expect(onMove).not.toHaveBeenCalled();
  });

  it('不按 Alt / 其它键 → 不触发移动', () => {
    const onMove = vi.fn();
    renderButton(FILES, 'right', { onMove });
    const button = screen.getByRole('button', { name: /^Files/ });

    fireEvent.keyDown(button, { key: 'ArrowLeft' });
    fireEvent.keyDown(button, { key: 'Enter', altKey: true });

    expect(onMove).not.toHaveBeenCalled();
  });

  it('可移动的图标在 aria 上声明可拖动与快捷键', () => {
    renderButton(FILES, 'right');
    const button = screen.getByRole('button', { name: /^Files/ });

    expect(button).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight');
    expect(button).toHaveAttribute('aria-label', expect.stringContaining('draggable'));
  });
});

describe('DockBarButton — 键位只有一处来源（aria 与 keydown 同源）', () => {
  it('aria-keyshortcuts 由绑定表派生，不许手写第二份', () => {
    renderButton(FILES, 'right');

    expect(DOCK_BAR_MOVE_SHORTCUTS).toBe('Alt+ArrowLeft Alt+ArrowRight');
    expect(screen.getByRole('button', { name: /^Files/ })).toHaveAttribute(
      'aria-keyshortcuts',
      DOCK_BAR_MOVE_SHORTCUTS,
    );
  });

  it('绑定表的每一行都能真的触发移动，并落到表里声明的槽', () => {
    for (const binding of DOCK_BAR_MOVE_BINDINGS) {
      // 按钮必须在**另一侧**，否则「已在目标栏」是 no-op
      const side: DockSlot = binding.slot === 'left' ? 'right' : 'left';
      const onMove = vi.fn();
      const { unmount } = render(
        <TooltipProvider>
          <DockBarButton view={FILES} side={side} frontTabKind={null} onMove={onMove} />
        </TooltipProvider>,
      );

      fireEvent.keyDown(screen.getByRole('button', { name: /^Files/ }), {
        key: binding.key,
        altKey: true,
      });

      expect(onMove).toHaveBeenCalledWith(FILES, binding.slot);
      unmount();
    }
  });
});

describe('DockBarButton — 种类级入口（openTab）', () => {
  it('点击走**注入的** onOpenTab，不碰 store 建 tab（按钮不认识任何 feature 域）', () => {
    const onOpenTab = vi.fn();
    renderButton(AGENT_CHAT, 'right', { onOpenTab });
    const zonesBefore = uiZones();

    fireEvent.click(screen.getByRole('button', { name: /^Agent Chat/ }));

    expect(onOpenTab).toHaveBeenCalledWith(AGENT_CHAT, 'right');
    // 没有注入的 store 端口被触碰：tab 空间 / 槽运行态都不动
    expect(useEditorStore.getState().tabs).toEqual({});
    expect(uiZones()).toBe(zonesBefore);
  });

  it('没注入 handler 时点击是 no-op（不抛：图标渲染与端口装配解耦）', () => {
    renderButton(AGENT_CHAT, 'right');

    expect(() =>
      fireEvent.click(screen.getByRole('button', { name: /^Agent Chat/ })),
    ).not.toThrow();
    expect(useEditorStore.getState().tabs).toEqual({});
  });

  it('选中态 = 本栏宿主前台正是这个种类（openTab 不进 zone，没有别的来源）', () => {
    renderButton(AGENT_CHAT, 'right', { frontTabKind: 'agent-chat' });

    expect(innerSpanOf('Agent Chat').className).toContain('bg-bg-selected');
  });

  it('本栏前台是另一种 kind → 不亮（同时只可能亮一个种类入口）', () => {
    renderButton(AGENT_CHAT, 'right', { frontTabKind: 'terminal' });

    expect(innerSpanOf('Agent Chat').className).not.toContain('bg-bg-selected');
  });

  it('本栏没有前台 tab（收起）→ 不亮', () => {
    renderButton(AGENT_CHAT, 'right', { frontTabKind: null });

    expect(innerSpanOf('Agent Chat').className).not.toContain('bg-bg-selected');
  });

  it('aria 上区分「种类入口」与「工具面板」（读屏用户需要知道点了会发生什么）', () => {
    renderButton(AGENT_CHAT, 'right');

    expect(screen.getByRole('button', { name: /^Agent Chat/ })).toHaveAttribute(
      'aria-label',
      expect.stringContaining('tab entry'),
    );
  });
});

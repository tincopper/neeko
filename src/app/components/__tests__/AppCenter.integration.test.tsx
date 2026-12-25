/**
 * AppCenter × ProjectView × useWorkspaceContentState 的**集成**契约。
 *
 * 为什么需要这个文件：`AppCenter.test.tsx` mock 掉判据 hook（只测几何接线），
 * `ProjectView.center.test.tsx` mock 掉远程会话 hook（只测四态路由）——
 * 两侧都在边界上打桩，于是「两处判据分叉」这个**唯一真实的失败模式**（文件头
 * 反复声明要防的那条）没有任何测试能捕获。本文件把三方都跑真的，只 mock 掉
 * 会拉 IPC 的叶面板，钉住两条：
 *
 * 1. 引导页态（有项目、无 tab）⇒ 看板独占中心，分栏整条让位；
 * 2. 编辑器态（有 tab）⇒ 分栏在场，工作区与看板并存。
 *
 * store 是判据的输入源，所以这里种 store，不种 mock。
 */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectionProjectProvider } from '@/shared/contexts/ConnectionProjectContext';
import { useAppViewStore } from '@/shared/store/appViewStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';
import { createConnectionProjectValue, createProject } from '@/testing/factories';

// 叶面板全部打桩：本文件测的是**中心几何**，不是面板内容。
vi.mock('@/app/components/ProjectView', () => ({
  default: () => <div data-testid="view-workspace">Workspace</div>,
}));
vi.mock('@/app/dock/wrappers/TasksPanelWrapper', () => ({
  default: () => <div data-testid="view-tasks">Tasks</div>,
}));
vi.mock('@/app/dock/wrappers/LibraryPanelWrapper', () => ({
  default: () => <div data-testid="view-library">Library</div>,
}));
vi.mock('@/features/settings', () => ({
  SettingsView: () => <div data-testid="view-settings">Settings</div>,
}));

import AppCenter from '../AppCenter';

const PROJECT = createProject({ id: 'p1' as never });
const TAB_KEY = WorkspaceSession.of(PROJECT.id, null).key;

function seedCenterTab(): void {
  const layout = createDefaultEditorLayout();
  layout.groups.left = { tabIds: ['tab-1'], activeTabId: 'tab-1' };
  useEditorStore.setState({
    tabs: {
      [TAB_KEY]: {
        tabs: [
          {
            id: 'tab-1',
            scope: { kind: 'workspace', session: WorkspaceSession.of(PROJECT.id, null) },
            title: 't',
            data: { kind: 'terminal', agentId: null },
          },
        ],
      },
    },
    editorLayout: { [TAB_KEY]: layout },
  } as never);
}

function renderCenter() {
  return render(
    <ConnectionProjectProvider value={createConnectionProjectValue()}>
      <AppCenter />
    </ConnectionProjectProvider>,
  );
}

beforeEach(() => {
  useAppViewStore.setState({ appView: 'tasks' });
  useProjectStore.setState({ activeProject: PROJECT, activeProjectId: PROJECT.id });
  useEditorStore.setState({ tabs: {}, editorLayout: {} } as never);
});

describe('中心判据端到端（真 hook + 真 store）', () => {
  it('引导页态（无中心 tab）⇒ 看板独占：分栏让位、无 handle、看板全宽在 DOM', async () => {
    renderCenter();

    // lazy chunk 解析后才可见（Suspense fallback=null）
    await act(async () => {
      await flushMicrotasks();
    });
    const tasks = screen.getByTestId('view-tasks');
    expect(tasks).toBeInTheDocument();
    // 分栏右格不在场 ⇒ 没有可拖的分隔条（几何只有一个所有者）
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    // 看板可见（它顶上来了）
    // eslint-disable-next-line testing-library/no-node-access
    expect(tasks.closest('.hidden')).toBeNull();
    // 工作区仍在 DOM（TerminalInsert / file-drop 注册不丢），但整条分栏被 hidden 包住
    // eslint-disable-next-line testing-library/no-node-access
    expect(screen.getByTestId('view-workspace').closest('.hidden')).not.toBeNull();
  });

  it('同一棵树上出现中心 tab（引导页 → 编辑器）⇒ 判据翻转，分栏接手、handle 出现', async () => {
    renderCenter();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('view-tasks');
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();

    // 用户从看板里 Run 出终端（真实路径：editorStore 多一条中心组 tab）
    act(() => seedCenterTab());

    expect(screen.getByRole('separator')).toBeInTheDocument();
    // 看板搬到分栏右格：仍然只有一份实例
    expect(screen.getAllByTestId('view-tasks')).toHaveLength(1);
  });

  it('关掉 tasks：中心只剩工作区，判据与几何一起回到「工作区独占」', async () => {
    renderCenter();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('view-tasks');

    act(() => useAppViewStore.setState({ appView: 'normal' }));

    expect(screen.queryByTestId('view-tasks')).not.toBeInTheDocument();
    expect(screen.getByTestId('view-workspace')).toBeInTheDocument();
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
  });
});

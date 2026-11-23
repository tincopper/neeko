/**
 * `useWorkspaceContentState`：中心区四态（+ 真内容判据）的**唯一判据源**。
 *
 * AppCenter 的分栏几何与 ProjectView 的四态路由都吃这一份 —— 判据分叉的症状是
 * 「AppCenter 把工作区收起了、ProjectView 却在渲染内容」（或反向）。
 *
 * 两层：`centerStateOf` 是纯函数（优先级顺序 + 全部组合），hook 只负责**输入**
 * （tabKey 推导、entries 订阅、凭据表）。`centerHasTabs` 的语义本体（只认中心组、
 * 不含停靠 tab）由 `editorTabSelectors` 钉住，这里钉的是「入口与优先级」。
 */
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  ConnectionProjectProvider,
  type ConnectionProjectContextValue,
} from '@/shared/contexts/ConnectionProjectContext';
import { useConnectionStore } from '@/shared/store/connectionStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { Project } from '@/shared/types';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createConnectionProjectValue } from '@/testing/factories';

import {
  centerStateOf,
  useWorkspaceContentState,
  type CenterState,
} from '../useWorkspaceContentState';

/** 与 editorTabSelectors.test 同款的 tab 工厂（file tab，注册表里活着）。 */
function mkTab(id: string) {
  return {
    id,
    scope: { kind: 'app' },
    title: id,
    data: { kind: 'file', filePath: id, fileName: id, content: '', isDirty: false },
  };
}

/** Provider 包装（createElement：.ts 文件无 JSX）。 */
function wrapperWith(value: ConnectionProjectContextValue) {
  return ({ children }: { children?: ReactNode }) =>
    createElement(ConnectionProjectProvider, { value }, children);
}

const LOCAL_PROJECT = {
  id: 'p1',
  name: 'neeko',
  path: '/tmp/neeko',
  environment: { type: 'Local' },
  selected_agents: [],
} as unknown as Project;

const REMOTE_PROJECT = {
  id: 'p2',
  name: 'worker',
  path: '/srv/worker',
  environment: { type: 'Remote', host: 'box.example.com', port: 22, username: 'tomgs' },
  selected_agents: [],
} as unknown as Project;

beforeEach(() => {
  useProjectStore.setState({ activeProject: null, activeProjectId: null });
  useEditorStore.setState({ tabs: {}, editorLayout: {} } as never);
  useConnectionStore.setState({ remoteEntries: [] } as never);
});

describe('centerStateOf — 四态的优先级（纯函数）', () => {
  /**
   * 优先级是**语义**不是巧合：凭据页压过一切（没凭据就没有工作区可看），
   * 编辑器压过引导页（有 tab 就不是引导态）。这里把 2^3 种输入全钉住 ——
   * 包括不可达组合，防止「改个顺序」在某个边缘组合上静默改变路由。
   */
  // `it.each` 而不是「一条 it 里跑 8 个断言」：失败时用例名自带输入组合
  // （vitest 的 expect 不支持第二个 message 参数，eslint 会拦）。
  const cases: Array<[boolean, boolean, boolean, CenterState]> = [
    // needsRemoteAuth, centerHasTabs, activeProject → 期望
    [true, true, true, 'credentials'],
    [true, false, true, 'credentials'],
    [true, true, false, 'credentials'],
    [true, false, false, 'credentials'],
    [false, true, true, 'editor'],
    [false, true, false, 'editor'],
    [false, false, true, 'guide'],
    [false, false, false, 'welcome'],
  ];

  it.each(cases)(
    'needsRemoteAuth=%s centerHasTabs=%s activeProject=%s → %s',
    (needsRemoteAuth, centerHasTabs, activeProject, expected) => {
      expect(centerStateOf({ needsRemoteAuth, centerHasTabs, activeProject })).toBe(expected);
    },
  );
});

describe('useWorkspaceContentState — 输入接线', () => {
  it('无项目（欢迎页态）：welcome，且不是真内容', () => {
    const { result } = renderHook(() => useWorkspaceContentState(), {
      wrapper: wrapperWith(createConnectionProjectValue()),
    });

    expect(result.current).toEqual({ centerState: 'welcome', hasRealContent: false });
  });

  it('有项目无 tab（引导页态）：guide，但仍不是真内容（看板可独占中心）', () => {
    useProjectStore.setState({ activeProject: LOCAL_PROJECT, activeProjectId: 'p1' });

    const { result } = renderHook(() => useWorkspaceContentState(), {
      wrapper: wrapperWith(createConnectionProjectValue()),
    });

    expect(result.current).toEqual({ centerState: 'guide', hasRealContent: false });
  });

  it('中心组有 tab：editor，且是真内容（与 ProjectView 同一 tabKey 推导）', () => {
    useProjectStore.setState({ activeProject: LOCAL_PROJECT, activeProjectId: 'p1' });
    // tab 空间键的唯一 mint 点是 WorkspaceSession#key（useActiveWorkspaceKey 对无
    // worktree 的项目回落到这个键，与 ProjectView.center.test 同款种子方式）
    const tabKey = WorkspaceSession.of('p1', null).key;
    const layout = createDefaultEditorLayout();
    layout.groups.left = { tabIds: ['tab-1'], activeTabId: 'tab-1' };
    useEditorStore.setState({
      tabs: { [tabKey]: { tabs: [mkTab('tab-1')] } },
      editorLayout: { [tabKey]: layout },
    } as never);

    const { result } = renderHook(() => useWorkspaceContentState(), {
      wrapper: wrapperWith(createConnectionProjectValue()),
    });

    expect(result.current).toEqual({ centerState: 'editor', hasRealContent: true });
  });

  it('远程项目未存凭据：credentials（凭据页是有待办的真内容，看板不得盖住它）', () => {
    useProjectStore.setState({ activeProject: REMOTE_PROJECT, activeProjectId: 'p2' });
    useConnectionStore.setState({
      remoteEntries: [{ id: 'entry-1', host: 'box.example.com' }],
    } as never);

    const { result } = renderHook(() => useWorkspaceContentState(), {
      wrapper: wrapperWith(createConnectionProjectValue()),
    });

    expect(result.current).toEqual({ centerState: 'credentials', hasRealContent: true });
  });

  it('远程项目已存凭据：退回 guide（凭据页消失）', () => {
    useProjectStore.setState({ activeProject: REMOTE_PROJECT, activeProjectId: 'p2' });
    useConnectionStore.setState({
      remoteEntries: [{ id: 'entry-1', host: 'box.example.com' }],
    } as never);

    const auth = new Map([['entry-1', { kind: 'password', password: 'x' }]]);
    const { result } = renderHook(() => useWorkspaceContentState(), {
      wrapper: wrapperWith(createConnectionProjectValue({ remoteAuthStore: auth as never })),
    });

    expect(result.current).toEqual({ centerState: 'guide', hasRealContent: false });
  });

  it('entries 变化要**重算**（订阅而非 getState 快照）：删掉条目 → 凭据页消失', () => {
    useProjectStore.setState({ activeProject: REMOTE_PROJECT, activeProjectId: 'p2' });
    useConnectionStore.setState({
      remoteEntries: [{ id: 'entry-1', host: 'box.example.com' }],
    } as never);

    const { result } = renderHook(() => useWorkspaceContentState(), {
      wrapper: wrapperWith(createConnectionProjectValue()),
    });
    expect(result.current.centerState).toBe('credentials');

    // 条目被移除 ⇒ 不再有「等输凭据」这回事（needsRemoteAuthOf 返回 false）。
    // 必须包 act：这是 store 驱动的重渲染，不包 act 读到的是上一帧的 result.current。
    act(() => useConnectionStore.setState({ remoteEntries: [] } as never));
    expect(result.current.centerState).toBe('guide');
  });
});

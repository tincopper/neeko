// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { ProjectTabs, Tab } from '@/shared/types';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';

import {
  countDockedTabs,
  hasCenterTabs,
  selectActiveTab,
  selectActiveTabId,
  selectActiveSessionRefs,
  selectCurrentTabId,
  selectDockedActiveTab,
  selectOrderedTabIds,
  selectOrderedTabs,
  selectSessionSurfaceEntries,
  selectSessionSurfaceKey,
  type EditorTabSpaceState,
} from '../editorTabSelectors';

const SPACE = 'p1\0';

function mkTab(id: string): Tab {
  return {
    id,
    scope: { kind: 'app' },
    title: id,
    data: { kind: 'file', filePath: id, fileName: id, content: '', isDirty: false },
  };
}

function stateWith(
  tabIds: string[],
  groups: {
    left: string[];
    right: string[];
    pinned: string[];
    active: 'left' | 'right';
    dockedLeft?: string[];
    dockedRight?: string[];
  },
): EditorTabSpaceState {
  const layout = createDefaultEditorLayout();
  layout.activeGroupId = groups.active;
  layout.isSplit = groups.right.length > 0;
  layout.groups.left = { tabIds: groups.left, activeTabId: groups.left[0] ?? null };
  layout.groups.right = { tabIds: groups.right, activeTabId: groups.right[0] ?? null };
  layout.pinnedTabIds = groups.pinned;
  layout.pinnedActiveTabId = groups.pinned[0] ?? null;
  layout.docked.left = {
    tabIds: groups.dockedLeft ?? [],
    activeTabId: groups.dockedLeft?.[0] ?? null,
  };
  layout.docked.right = {
    tabIds: groups.dockedRight ?? [],
    activeTabId: groups.dockedRight?.[0] ?? null,
  };
  const projectTabs: ProjectTabs = { tabs: tabIds.map(mkTab) };
  return { tabs: { [SPACE]: projectTabs }, editorLayout: { [SPACE]: layout } };
}

describe('selectOrderedTabIds / selectOrderedTabs', () => {
  it('顺序 = left → right → pinned（视觉顺序即仲裁顺序）', () => {
    const state = stateWith(['A', 'B', 'C', 'D', 'P'], {
      left: ['A', 'B'],
      right: ['C', 'D'],
      pinned: ['P'],
      active: 'right',
    });
    expect(selectOrderedTabIds(state, SPACE)).toEqual(['A', 'B', 'C', 'D', 'P']);
  });

  it('顺序追加 docked.left → docked.right（停靠的 tab 仍在仲裁集里）', () => {
    const state = stateWith(['A', 'B', 'P', 'DL', 'DR'], {
      left: ['A'],
      right: ['B'],
      pinned: ['P'],
      dockedLeft: ['DL'],
      dockedRight: ['DR'],
      active: 'left',
    });
    expect(selectOrderedTabIds(state, SPACE)).toEqual(['A', 'B', 'P', 'DL', 'DR']);
  });

  it('G2：仲裁顺序覆盖全部 tab（长度相等、无重复、集合相等）', () => {
    const state = stateWith(['A', 'B', 'P', 'DL1', 'DL2', 'DR'], {
      left: ['A'],
      right: ['B'],
      pinned: ['P'],
      dockedLeft: ['DL1', 'DL2'],
      dockedRight: ['DR'],
      active: 'left',
    });
    const ordered = selectOrderedTabIds(state, SPACE);
    const all = state.tabs[SPACE]!.tabs.map((t) => t.id);
    expect(ordered).toHaveLength(all.length);
    expect(new Set(ordered).size).toBe(ordered.length);
    expect([...ordered].sort()).toEqual([...all].sort());
  });

  it('selectOrderedTabs 投影成 Tab 并保持顺序', () => {
    const state = stateWith(['A', 'B', 'C'], {
      left: ['C', 'A'],
      right: [],
      pinned: ['B'],
      active: 'left',
    });
    expect(selectOrderedTabs(state, SPACE).map((t) => t.id)).toEqual(['C', 'A', 'B']);
  });

  it('跳过 layout 里已失效的 id（heal 语义：关闭后残留的 id 不产出）', () => {
    const state = stateWith(['A', 'B'], {
      left: ['A', 'GONE'],
      right: ['B'],
      pinned: ['ALSO_GONE'],
      active: 'left',
    });
    expect(selectOrderedTabIds(state, SPACE)).toEqual(['A', 'GONE', 'B', 'ALSO_GONE']);
    expect(selectOrderedTabs(state, SPACE).map((t) => t.id)).toEqual(['A', 'B']);
  });

  it('未知空间 / 缺 layout → 空数组', () => {
    const empty: EditorTabSpaceState = { tabs: {}, editorLayout: {} };
    expect(selectOrderedTabIds(empty, 'missing')).toEqual([]);
    expect(selectOrderedTabs(empty, 'missing')).toEqual([]);
  });
});

describe('hasCenterTabs — 中心画面是否有东西可渲染', () => {
  /** 只构造 registry + layout（docked 组与中心组各自独立设定）。 */
  function nestedState(args: {
    left?: string[];
    right?: string[];
    pinned?: string[];
    dockedLeft?: string[];
    dockedRight?: string[];
    /** 覆盖注册表内容（缺省 = 布局里所有 id 都活着）；用空数组模拟「布局残留已关闭 tab 的 id」。 */
    registryIds?: string[];
    skipLayout?: boolean;
  }): EditorTabSpaceState {
    const layout = createDefaultEditorLayout();
    layout.groups.left = { tabIds: args.left ?? [], activeTabId: args.left?.[0] ?? null };
    layout.groups.right = { tabIds: args.right ?? [], activeTabId: args.right?.[0] ?? null };
    layout.isSplit = (args.right ?? []).length > 0;
    layout.pinnedTabIds = args.pinned ?? [];
    layout.pinnedActiveTabId = args.pinned?.[0] ?? null;
    layout.docked.left = {
      tabIds: args.dockedLeft ?? [],
      activeTabId: args.dockedLeft?.[0] ?? null,
    };
    layout.docked.right = {
      tabIds: args.dockedRight ?? [],
      activeTabId: args.dockedRight?.[0] ?? null,
    };
    const allIds = [
      ...(args.left ?? []),
      ...(args.right ?? []),
      ...(args.pinned ?? []),
      ...(args.dockedLeft ?? []),
      ...(args.dockedRight ?? []),
    ];
    const registryIds = args.registryIds ?? allIds;
    return {
      tabs: { [SPACE]: { tabs: registryIds.map(mkTab) } },
      editorLayout: args.skipLayout ? {} : { [SPACE]: layout },
    };
  }

  it('只有 docked.left → false（停靠的 tab 由宿主渲染，不改变中心区形态）', () => {
    expect(hasCenterTabs(nestedState({ dockedLeft: ['DL'] }), SPACE)).toBe(false);
  });

  it('只有 docked.right → false（terminal 默认停靠后被误判为「中心区有 tab」的回归点）', () => {
    expect(hasCenterTabs(nestedState({ dockedRight: ['DR'] }), SPACE)).toBe(false);
  });

  it('docked 两槽都有、中心组与 pinned 皆空 → false', () => {
    expect(hasCenterTabs(nestedState({ dockedLeft: ['DL'], dockedRight: ['DR'] }), SPACE)).toBe(
      false,
    );
  });

  it('groups.left 有 tab → true', () => {
    expect(hasCenterTabs(nestedState({ left: ['A'] }), SPACE)).toBe(true);
  });

  it('只有 groups.right 有 tab → true（分屏右侧也是中心画面）', () => {
    expect(hasCenterTabs(nestedState({ right: ['B'] }), SPACE)).toBe(true);
  });

  it('只有 pinnedTabIds 有 tab → true（pin 面板同样是中心画面的一部分）', () => {
    expect(hasCenterTabs(nestedState({ pinned: ['P'] }), SPACE)).toBe(true);
  });

  it('docked 与 groups.left 同时有 → true（停靠不影响中心组仍为真）', () => {
    expect(hasCenterTabs(nestedState({ left: ['A'], dockedRight: ['DR'] }), SPACE)).toBe(true);
  });

  it('缺 layout / 未知空间 → false（优雅降级，与 `selectOrderedTabIds` 同语义）', () => {
    expect(hasCenterTabs(nestedState({ skipLayout: true }), SPACE)).toBe(false);
    expect(hasCenterTabs({ tabs: {}, editorLayout: {} }, 'missing')).toBe(false);
  });

  // 同一个缺陷的第二次到达：布局声明了 id，但注册表里已经没有它（关闭路径的边角 / heal 不写回）。
  // 只数 `tabIds.length` 会判 true，而那几个 id 渲染不出任何 tab —— 症状同样是「空岛挤掉引导页」。
  it('中心组 tabIds 残留已移除的 id（注册表里没有）⇒ false', () => {
    expect(hasCenterTabs(nestedState({ left: ['GHOST'], registryIds: [] }), SPACE)).toBe(false);
  });

  it('组分中既有活 id 也有残留 id ⇒ true（只要有一条可渲染就是编辑器形态）', () => {
    expect(hasCenterTabs(nestedState({ left: ['GHOST', 'A'], registryIds: ['A'] }), SPACE)).toBe(
      true,
    );
  });
});

describe('countDockedTabs — 某槽宿主里可渲染 tab 的条数（zone 可见性与揭示的唯一内容事实）', () => {
  function dockedState(args: {
    left?: string[];
    right?: string[];
    center?: string[];
    /** 覆盖注册表内容（缺省 = 布局里所有 id 都活着）；用空数组模拟幽灵 id。 */
    registryIds?: string[];
    skipLayout?: boolean;
  }): EditorTabSpaceState {
    const layout = createDefaultEditorLayout();
    layout.groups.left = { tabIds: args.center ?? [], activeTabId: args.center?.[0] ?? null };
    layout.docked.left = { tabIds: args.left ?? [], activeTabId: args.left?.[0] ?? null };
    layout.docked.right = { tabIds: args.right ?? [], activeTabId: args.right?.[0] ?? null };
    const allIds = [...(args.center ?? []), ...(args.left ?? []), ...(args.right ?? [])];
    const registryIds = args.registryIds ?? allIds;
    return {
      tabs: { [SPACE]: { tabs: registryIds.map(mkTab) } },
      editorLayout: args.skipLayout ? {} : { [SPACE]: layout },
    };
  }

  it('该槽有 1 条存活 docked tab → 1', () => {
    expect(countDockedTabs(dockedState({ right: ['R'] }), SPACE, 'right')).toBe(1);
    expect(countDockedTabs(dockedState({ left: ['L'] }), SPACE, 'left')).toBe(1);
  });

  // 条数而不是布尔：揭示判据是「到达 = 条数增加」，1 → 2 必须可观测（布尔会把它抹平）。
  it('该槽有 2 条存活 docked tab → 2（同一事实的更细形式，不是第二个判据）', () => {
    expect(countDockedTabs(dockedState({ right: ['R1', 'R2'] }), SPACE, 'right')).toBe(2);
    expect(countDockedTabs(dockedState({ left: ['L1', 'L2', 'L3'] }), SPACE, 'left')).toBe(3);
  });

  it('只查请求的那一槽：docked.left 有、right 空 → right 为 0（左右互不冒充）', () => {
    const state = dockedState({ left: ['L1', 'L2'] });
    expect(countDockedTabs(state, SPACE, 'right')).toBe(0);
    expect(countDockedTabs(state, SPACE, 'left')).toBe(2);
  });

  it('中心组有 tab 但 docked 空 → 0（中心 ≠ 宿主，与 hasCenterTabs 互为反面）', () => {
    const state = dockedState({ center: ['C'] });
    expect(countDockedTabs(state, SPACE, 'right')).toBe(0);
    expect(hasCenterTabs(state, SPACE)).toBe(true);
  });

  it('布局残留已关闭 tab 的 id（注册表里没有）⇒ 0（与 hasCenterTabs 同一存活口径）', () => {
    expect(
      countDockedTabs(dockedState({ right: ['GHOST'], registryIds: [] }), SPACE, 'right'),
    ).toBe(0);
  });

  it('幽灵 id 与存活 id 混合 ⇒ 只数存活的（1，不是 tabIds.length 的 2）', () => {
    const state = dockedState({ right: ['GHOST', 'R'], registryIds: ['R'] });
    expect(countDockedTabs(state, SPACE, 'right')).toBe(1);
  });

  it('关光该槽（布局清空、注册表还剩 tab）→ 0（减少不得残留计数）', () => {
    expect(countDockedTabs(dockedState({ right: [], registryIds: ['R'] }), SPACE, 'right')).toBe(0);
  });

  it('tabKey 为 null（没有激活 workspace）→ 0', () => {
    expect(countDockedTabs(dockedState({ right: ['R'] }), null, 'right')).toBe(0);
  });

  it('缺 layout / 未知空间 → 0（优雅降级，与 selectOrderedTabIds 同语义）', () => {
    expect(countDockedTabs(dockedState({ right: ['R'], skipLayout: true }), SPACE, 'right')).toBe(
      0,
    );
    expect(countDockedTabs({ tabs: {}, editorLayout: {} }, 'missing', 'left')).toBe(0);
  });
});

describe('selectActiveTabId — 前台 = 激活编辑器组的激活 tab', () => {
  it('激活组为 left → 取 left 的 activeTabId', () => {
    const layout = createDefaultEditorLayout();
    layout.activeGroupId = 'left';
    layout.groups.left = { tabIds: ['A', 'B'], activeTabId: 'B' };
    layout.groups.right = { tabIds: ['C'], activeTabId: 'C' };
    const state: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [mkTab('A'), mkTab('B'), mkTab('C')] } },
      editorLayout: { [SPACE]: layout },
    };
    expect(selectActiveTabId(state, SPACE)).toBe('B');
  });

  it('换组 → 取该组的 activeTabId', () => {
    const layout = createDefaultEditorLayout();
    layout.activeGroupId = 'right';
    layout.groups.left = { tabIds: ['A'], activeTabId: 'A' };
    layout.groups.right = { tabIds: ['C'], activeTabId: 'C' };
    const state: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [mkTab('A'), mkTab('C')] } },
      editorLayout: { [SPACE]: layout },
    };
    expect(selectActiveTabId(state, SPACE)).toBe('C');
  });

  it('**pinned 激活态不影响组前台**（正交：pinned 是参照面板，不是当前工作 tab）', () => {
    const layout = createDefaultEditorLayout();
    layout.activeGroupId = 'left';
    layout.groups.left = { tabIds: ['A'], activeTabId: 'A' };
    layout.pinnedTabIds = ['P'];
    layout.pinnedActiveTabId = 'P';
    const state: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [mkTab('A'), mkTab('P')] } },
      editorLayout: { [SPACE]: layout },
    };
    expect(selectActiveTabId(state, SPACE)).toBe('A');
  });

  it('缺 layout / 未知空间 → null（优雅降级；I1 保证生产中不可达）', () => {
    const empty: EditorTabSpaceState = { tabs: {}, editorLayout: {} };
    expect(selectActiveTabId(empty, SPACE)).toBeNull();
    expect(selectActiveTabId(empty, 'missing')).toBeNull();
  });
});

describe('selectCurrentTabId — 当前 tab（最近激活优先，回落中心前台）', () => {
  it('lastTabActivation 指向 docked tab → 取它（即使中心激活组前台是另一个）', () => {
    const state: EditorTabSpaceState = {
      ...stateWith(['A', 'D'], {
        left: ['A'],
        right: [],
        pinned: [],
        active: 'left',
        dockedRight: ['D'],
      }),
      lastTabActivation: { tabKey: SPACE, tabId: 'D' },
    };
    expect(selectCurrentTabId(state, SPACE)).toBe('D');
  });

  it('无 lastTabActivation → 回落 selectActiveTabId', () => {
    const state = stateWith(['A', 'B'], {
      left: ['A'],
      right: [],
      pinned: [],
      active: 'left',
    });
    expect(selectCurrentTabId(state, SPACE)).toBe('A');
  });

  it('lastTabActivation 指向已关闭 / 别的空间 → 回落中心前台', () => {
    const closed: EditorTabSpaceState = {
      ...stateWith(['A'], { left: ['A'], right: [], pinned: [], active: 'left' }),
      lastTabActivation: { tabKey: SPACE, tabId: 'gone' },
    };
    expect(selectCurrentTabId(closed, SPACE)).toBe('A');

    const foreign: EditorTabSpaceState = {
      ...stateWith(['A'], { left: ['A'], right: [], pinned: [], active: 'left' }),
      lastTabActivation: { tabKey: 'other\0', tabId: 'A' },
    };
    expect(selectCurrentTabId(foreign, SPACE)).toBe('A');
  });
});

describe('selectActiveTab — 前台 Tab 对象', () => {
  it('返回激活组的激活 tab 对象；已失效 id → null', () => {
    const layout = createDefaultEditorLayout();
    layout.activeGroupId = 'left';
    layout.groups.left = { tabIds: ['A', 'B'], activeTabId: 'B' };
    const state: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [mkTab('A'), mkTab('B')] } },
      editorLayout: { [SPACE]: layout },
    };
    expect(selectActiveTab(state, SPACE)?.id).toBe('B');

    // 激活位指向已从注册表移除的 id → null（不产出幽灵 tab）
    layout.groups.left = { tabIds: ['A'], activeTabId: 'GONE' };
    const stale: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [mkTab('A')] } },
      editorLayout: { [SPACE]: layout },
    };
    expect(selectActiveTab(stale, SPACE)).toBeNull();
  });
});

describe('selectActiveSessionRefs — 只派生「指定单元」的前台会话（R8）', () => {
  /** 由一个前台 tab 的数据构造「单单元、单 tab」状态。 */
  function stateWithActive(data: Tab['data'], tabKey = SPACE): EditorTabSpaceState {
    const layout = createDefaultEditorLayout();
    const tab: Tab = { id: 'tab-1', scope: { kind: 'app' }, title: 't', data };
    layout.groups.left = { tabIds: [tab.id], activeTabId: tab.id };
    return { tabs: { [tabKey]: { tabs: [tab] } }, editorLayout: { [tabKey]: layout } };
  }

  it('前台是终端会话（有 ptySessionId）⇒ 该单元计入', () => {
    const state = stateWithActive({ kind: 'terminal', agentId: null, ptySessionId: 'pty-1' });
    expect(selectActiveSessionRefs(state, SPACE)).toEqual([
      { workspaceKey: SPACE, kind: 'terminal', sessionId: 'pty-1' },
    ]);
  });

  it('前台是 agent chat 会话（有 sessionId）⇒ 该单元计入', () => {
    const state = stateWithActive({ kind: 'agent-chat', sessionId: 'chat-1' });
    expect(selectActiveSessionRefs(state, SPACE)).toEqual([
      { workspaceKey: SPACE, kind: 'chat', sessionId: 'chat-1' },
    ]);
  });

  /**
   * 从侧栏会话行「点回来」的 chat tab 带 `sourceSessionId`（被点的那一行）。
   * 恢复期间 `sessionId` 还不存在、恢复完成后它又是另一条 Neeko id —— 少这条 ref，
   * 侧栏那一行永远不会显示选中态。source 放在前面：优先亮用户刚点的那一行。
   */
  it('侧栏点回来的 chat tab：sourceSessionId 也计入，且排在 sessionId 之前', () => {
    const state = stateWithActive({
      kind: 'agent-chat',
      agentId: 'pi',
      sourceSessionId: 'chat-old',
      sessionId: 'ac-new',
    });
    expect(selectActiveSessionRefs(state, SPACE)).toEqual([
      { workspaceKey: SPACE, kind: 'chat', sessionId: 'chat-old' },
      { workspaceKey: SPACE, kind: 'chat', sessionId: 'ac-new' },
    ]);
  });

  it('接回同一 live 会话（source === sessionId）⇒ 不重复产出', () => {
    const state = stateWithActive({
      kind: 'agent-chat',
      agentId: 'pi',
      sourceSessionId: 'chat-1',
      sessionId: 'chat-1',
    });
    expect(selectActiveSessionRefs(state, SPACE)).toEqual([
      { workspaceKey: SPACE, kind: 'chat', sessionId: 'chat-1' },
    ]);
  });

  it('会话 tab 但还没铸造 id（PTY 未创建）⇒ 不计入（子行也没被高亮）', () => {
    expect(
      selectActiveSessionRefs(stateWithActive({ kind: 'terminal', agentId: null }), SPACE),
    ).toEqual([]);
    expect(selectActiveSessionRefs(stateWithActive({ kind: 'agent-chat' }), SPACE)).toEqual([]);
  });

  it('前台是文件 tab ⇒ 不计入（父行保留自己的选中底色）', () => {
    expect(selectActiveSessionRefs(stateWithActive(mkTab('f').data), SPACE)).toEqual([]);
  });

  /**
   * 中心与 dock 各有一条会话时（终端在中心、Agent Chat 停靠右栏），
   * 「刚被点中的那条」才是用户眼里的当前 —— 固定中心优先会让 chat 行永远不亮。
   *
   * 变异验证：删掉 `lastTabActivation` 重排 → 本用例红（仍返回中心在前）。
   */
  it('最近主动激活的 dock 前台排在中心之前', () => {
    const layout = createDefaultEditorLayout();
    const center: Tab = {
      id: 'term-center',
      scope: { kind: 'app' },
      title: 't',
      data: { kind: 'terminal', agentId: null, ptySessionId: 'pty-center' },
    };
    const docked: Tab = {
      id: 'chat-docked',
      scope: { kind: 'app' },
      title: 'c',
      data: { kind: 'agent-chat', sessionId: 'chat-1' },
    };
    layout.groups.left = { tabIds: [center.id], activeTabId: center.id };
    layout.docked.right = { tabIds: [docked.id], activeTabId: docked.id };
    const state: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [center, docked] } },
      editorLayout: { [SPACE]: layout },
      lastTabActivation: { tabKey: SPACE, tabId: docked.id },
    };

    expect(selectActiveSessionRefs(state, SPACE).map((ref) => ref.sessionId)).toEqual([
      'chat-1',
      'pty-center',
    ]);
  });

  it('停靠在 dock 宿主前台的会话仍计入（停靠不改「当前会话」这一事实）', () => {
    const layout = createDefaultEditorLayout();
    const center: Tab = { id: 'file-1', scope: { kind: 'app' }, title: 'f', data: mkTab('f').data };
    const docked: Tab = {
      id: 'chat-1',
      scope: { kind: 'app' },
      title: 'c',
      data: { kind: 'agent-chat', sessionId: 'chat-1' },
    };
    layout.groups.left = { tabIds: [center.id], activeTabId: center.id };
    layout.docked.right = { tabIds: [docked.id], activeTabId: docked.id };
    const state: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [center, docked] } },
      editorLayout: { [SPACE]: layout },
    };
    expect(selectActiveSessionRefs(state, SPACE)).toEqual([
      { workspaceKey: SPACE, kind: 'chat', sessionId: 'chat-1' },
    ]);
  });

  it('中心 + 左 dock + 右 dock 各有前台会话 ⇒ 按固定顺序返回（不依赖对象键顺序）', () => {
    const layout = createDefaultEditorLayout();
    const mk = (id: string): Tab => ({
      id,
      scope: { kind: 'app' },
      title: id,
      data: { kind: 'agent-chat', sessionId: id },
    });
    const center = mk('center');
    const left = mk('left');
    const right = mk('right');
    layout.groups.left = { tabIds: [center.id], activeTabId: center.id };
    layout.docked.left = { tabIds: [left.id], activeTabId: left.id };
    layout.docked.right = { tabIds: [right.id], activeTabId: right.id };
    const state: EditorTabSpaceState = {
      tabs: { [SPACE]: { tabs: [right, center, left] } },
      editorLayout: { [SPACE]: layout },
    };
    expect(selectActiveSessionRefs(state, SPACE).map((ref) => ref.sessionId)).toEqual([
      'center',
      'left',
      'right',
    ]);
  });

  // R8 回归钉子：两个单元各有前台会话时，只准返回传入的那一个单元。
  // 旧实现遍历 Object.keys(state.tabs) ⇒ 切到 B 之后 A 的会话仍是「当前」，
  // 表现为多个项目下各亮一行 + 多个父行让出选中底。
  it('两单元各有前台会话：传 A 的 key 不得带出 B 的 ref（传 B 亦然）', () => {
    const a: EditorTabSpaceState = stateWithActive(
      { kind: 'terminal', agentId: null, ptySessionId: 'p-a' },
      'p-a\0',
    );
    const b: EditorTabSpaceState = stateWithActive(
      { kind: 'terminal', agentId: null, ptySessionId: 'p-b' },
      'p-b\0',
    );
    const merged: EditorTabSpaceState = {
      tabs: { ...b.tabs, ...a.tabs },
      editorLayout: { ...b.editorLayout, ...a.editorLayout },
    };
    expect(selectActiveSessionRefs(merged, 'p-a\0')).toEqual([
      { workspaceKey: 'p-a\0', kind: 'terminal', sessionId: 'p-a' },
    ]);
    expect(selectActiveSessionRefs(merged, 'p-b\0')).toEqual([
      { workspaceKey: 'p-b\0', kind: 'terminal', sessionId: 'p-b' },
    ]);
  });

  it('没有当前单元（null）/ 未知单元 ⇒ 空（绝不回退成「所有单元」）', () => {
    const state = stateWithActive({ kind: 'terminal', agentId: null, ptySessionId: 'pty-1' });
    expect(selectActiveSessionRefs(state, null)).toEqual([]);
    expect(selectActiveSessionRefs(state, 'missing')).toEqual([]);
    expect(selectActiveSessionRefs({ tabs: {}, editorLayout: {} }, SPACE)).toEqual([]);
  });
});

describe('selectSessionSurfaceEntries — 写回后端的 surface 事实（唯一派生点）', () => {
  function chatTab(id: string, sessionId: string, sourceSessionId?: string): Tab {
    return {
      id,
      scope: { kind: 'app' },
      title: id,
      data: { kind: 'agent-chat', agentId: 'pi', sessionId, sourceSessionId },
    };
  }

  function terminalTab(id: string, ptySessionId?: string): Tab {
    return {
      id,
      scope: { kind: 'app' },
      title: id,
      data: { kind: 'terminal', agentId: null, ptySessionId },
    };
  }

  function stateOf(
    tabs: Tab[],
    place: (layout: ReturnType<typeof createDefaultEditorLayout>) => void,
  ): EditorTabSpaceState {
    const layout = createDefaultEditorLayout();
    place(layout);
    return { tabs: { [SPACE]: { tabs } }, editorLayout: { [SPACE]: layout } };
  }

  it('只有 dock 承载 ⇒ dockedOnly: true；中心承载 ⇒ false', () => {
    const docked = stateOf([chatTab('d', 'chat-dock')], (layout) => {
      layout.docked.right = { tabIds: ['d'], activeTabId: 'd' };
    });
    expect(selectSessionSurfaceEntries(docked)).toEqual([
      { sessionId: 'chat-dock', dockedOnly: true },
    ]);

    const centered = stateOf([chatTab('c', 'chat-center')], (layout) => {
      layout.groups.left = { tabIds: ['c'], activeTabId: 'c' };
    });
    expect(selectSessionSurfaceEntries(centered)).toEqual([
      { sessionId: 'chat-center', dockedOnly: false },
    ]);
  });

  it('pinned 视为中心（钉住的参照面板不是副会话）', () => {
    const state = stateOf([terminalTab('p', 'pty-pinned')], (layout) => {
      layout.pinnedTabIds = ['p'];
      layout.pinnedActiveTabId = 'p';
    });
    expect(selectSessionSurfaceEntries(state)).toEqual([
      { sessionId: 'pty-pinned', dockedOnly: false },
    ]);
  });

  it('同一会话同时有中心与 dock tab ⇒ 单条 dockedOnly: false（中心优先、按 sessionId 去重）', () => {
    const state = stateOf([chatTab('c', 'chat-1'), chatTab('d', 'chat-1')], (layout) => {
      layout.groups.left = { tabIds: ['c'], activeTabId: 'c' };
      layout.docked.right = { tabIds: ['d'], activeTabId: 'd' };
    });
    expect(selectSessionSurfaceEntries(state)).toEqual([
      { sessionId: 'chat-1', dockedOnly: false },
    ]);
  });

  it('左右 dock 都算；不同会话各自一条（顺序与布局无关，稳定）', () => {
    const state = stateOf([chatTab('l', 'chat-l'), terminalTab('r', 'pty-r')], (layout) => {
      layout.docked.left = { tabIds: ['l'], activeTabId: 'l' };
      layout.docked.right = { tabIds: ['r'], activeTabId: 'r' };
    });
    expect(selectSessionSurfaceEntries(state)).toEqual([
      { sessionId: 'chat-l', dockedOnly: true },
      { sessionId: 'pty-r', dockedOnly: true },
    ]);
  });

  it('恢复中的 chat 带 sourceSessionId ⇒ 新老两个身份都产出（与 selectActiveSessionRefs 同一份映射）', () => {
    const state = stateOf([chatTab('d', 'ac-new', 'chat-old')], (layout) => {
      layout.docked.right = { tabIds: ['d'], activeTabId: 'd' };
    });
    expect(selectSessionSurfaceEntries(state)).toEqual([
      { sessionId: 'ac-new', dockedOnly: true },
      { sessionId: 'chat-old', dockedOnly: true },
    ]);
  });

  it('还没铸造会话 id 的 tab / 布局残留 id / 非会话 tab ⇒ 不产出条目', () => {
    const state = stateOf([terminalTab('t'), mkTab('f'), chatTab('c', '')], (layout) => {
      layout.docked.right = { tabIds: ['t', 'f', 'c', 'GHOST'], activeTabId: 't' };
    });
    expect(selectSessionSurfaceEntries(state)).toEqual([]);
  });

  it('同一 sessionId 跨两个 tab 空间：任一处中心 ⇒ 单条 dockedOnly: false', () => {
    const other = 'p2\0';
    const layoutA = createDefaultEditorLayout();
    layoutA.docked.right = { tabIds: ['d'], activeTabId: 'd' };
    const layoutB = createDefaultEditorLayout();
    layoutB.groups.left = { tabIds: ['c'], activeTabId: 'c' };
    const state: EditorTabSpaceState = {
      tabs: {
        [SPACE]: { tabs: [chatTab('d', 'chat-dock')] },
        [other]: { tabs: [chatTab('c', 'chat-dock')] },
      },
      editorLayout: { [SPACE]: layoutA, [other]: layoutB },
    };
    expect(selectSessionSurfaceEntries(state)).toEqual([
      { sessionId: 'chat-dock', dockedOnly: false },
    ]);
  });

  it('selectSessionSurfaceKey：同一布局稳定、载荷变化时不同、空布局为空串', () => {
    const docked = stateOf([chatTab('d', 'chat-dock')], (layout) => {
      layout.docked.right = { tabIds: ['d'], activeTabId: 'd' };
    });
    const key = selectSessionSurfaceKey(docked);
    expect(key).not.toBe('');
    expect(selectSessionSurfaceKey(docked)).toBe(key);

    const centered = stateOf([chatTab('d', 'chat-dock')], (layout) => {
      layout.groups.left = { tabIds: ['d'], activeTabId: 'd' };
    });
    expect(selectSessionSurfaceKey(centered)).not.toBe(key);

    expect(selectSessionSurfaceKey({ tabs: {}, editorLayout: {} })).toBe('');
    // 有 tab 空间但没有任何会话 tab（文件 tab）⇒ 也是空载荷。
    const filesOnly = stateOf([mkTab('f')], (layout) => {
      layout.groups.left = { tabIds: ['f'], activeTabId: 'f' };
    });
    expect(selectSessionSurfaceKey(filesOnly)).toBe('');
  });
});

describe('selectDockedActiveTab — 某个停靠宿主的前台 tab（唯一派生点）', () => {
  function hostState(args: {
    left?: string[];
    right?: string[];
    registryIds?: string[];
    skipLayout?: boolean;
  }): EditorTabSpaceState {
    const layout = createDefaultEditorLayout();
    layout.docked.left = {
      tabIds: args.left ?? [],
      activeTabId: args.left?.[0] ?? null,
    };
    layout.docked.right = {
      tabIds: args.right ?? [],
      activeTabId: args.right?.[0] ?? null,
    };
    const allIds = [...(args.left ?? []), ...(args.right ?? [])];
    return {
      tabs: { [SPACE]: { tabs: (args.registryIds ?? allIds).map(mkTab) } },
      editorLayout: args.skipLayout ? {} : { [SPACE]: layout },
    };
  }

  function frontOf(state: EditorTabSpaceState, slot: 'left' | 'right'): Tab | null {
    return selectDockedActiveTab(state.tabs[SPACE], state.editorLayout[SPACE], slot);
  }

  it('返回该槽前台那条；左右互不冒充', () => {
    const state = hostState({ left: ['L'], right: ['R1', 'R2'] });
    expect(frontOf(state, 'left')?.id).toBe('L');
    expect(frontOf(state, 'right')?.id).toBe('R1'); // activeTabId 取首条（本夹具口径）
  });

  it('前台的 id 被改指另一条 ⇒ 跟着变（读布局事实，不留缓存）', () => {
    const state = hostState({ right: ['R1', 'R2'] });
    state.editorLayout[SPACE]!.docked.right.activeTabId = 'R2';

    expect(frontOf(state, 'right')?.id).toBe('R2');
  });

  it('布局残留已关闭 tab 的 id ⇒ null（存活口径：注册表里没有就不算前台）', () => {
    const state = hostState({ right: ['GHOST'], registryIds: [] });

    expect(frontOf(state, 'right')).toBeNull();
  });

  it('空宿主 / 缺 layout / tabs 缺失 ⇒ null（不抛，不猜）', () => {
    expect(frontOf(hostState({}), 'right')).toBeNull();
    expect(frontOf(hostState({ right: ['R'], skipLayout: true }), 'right')).toBeNull();
    expect(selectDockedActiveTab(undefined, undefined, 'right')).toBeNull();
  });
});

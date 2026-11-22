// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useDebugStore } from '../../debugStore';

const P1 = 'p1' as ProjectId;
const P2 = 'p2' as ProjectId;

beforeEach(() => {
  useDebugStore.setState({
    consoleLines: [],
    consoleProjectId: null,
  });
});

describe('consoleSlice 行归属（每行携带 projectId）', () => {
  it('写入时按当前认领上下文盖戳（37 处调用点无需手传）', () => {
    const store = useDebugStore.getState();
    store.claimConsole(P1);
    store.pushConsole('err', 'boom');

    const [line] = useDebugStore.getState().consoleLines;
    expect(line.projectId).toBe(P1);
    expect(line.text).toBe('boom');
  });

  it('换项目只改盖戳上下文，旧项目历史行仍在（用户要拿它对照修代码）', () => {
    const store = useDebugStore.getState();
    store.claimConsole(P1);
    store.pushConsole('err', 'A failed');

    store.claimConsole(P2);
    store.pushConsole('err', 'B failed');

    const lines = useDebugStore.getState().consoleLines;
    expect(lines.map((l) => [l.text, l.projectId])).toEqual([
      ['A failed', P1],
      ['B failed', P2],
    ]);
  });

  it('相邻 sys 去重只在同一项目内生效（跨项目相邻不互吞）', () => {
    const store = useDebugStore.getState();
    store.claimConsole(P1);
    store.pushConsole('sys', 'Starting: cfg…');

    store.claimConsole(P2);
    store.pushConsole('sys', 'Starting: cfg…');

    expect(useDebugStore.getState().consoleLines).toHaveLength(2);
  });

  it('每项目各自保留尾部 200 行，其它项目不受挤占', () => {
    const store = useDebugStore.getState();
    store.claimConsole(P1);
    for (let i = 1; i <= 201; i += 1) store.pushConsole('out', `p1-${i}`);
    store.claimConsole(P2);
    for (let i = 1; i <= 3; i += 1) store.pushConsole('out', `p2-${i}`);

    const p1Lines = useDebugStore.getState().consoleLines.filter((l) => l.projectId === P1);
    const p2Lines = useDebugStore.getState().consoleLines.filter((l) => l.projectId === P2);
    expect(p1Lines).toHaveLength(200);
    expect(p1Lines[0].text).toBe('p1-2');
    expect(p1Lines[p1Lines.length - 1].text).toBe('p1-201');
    expect(p2Lines.map((l) => l.text)).toEqual(['p2-1', 'p2-2', 'p2-3']);
  });
});

describe('sessionSlice.resetSession — 只清当前项目', () => {
  it('同项目新一轮启动清掉本项目旧证据，其它项目历史不动', () => {
    const store = useDebugStore.getState();
    store.claimConsole(P1);
    store.pushConsole('err', 'A failed');
    store.claimConsole(P2);
    store.pushConsole('err', 'B failed');

    // 项目 B 进入新会话：只应清 B 的行
    store.resetSession();

    const lines = useDebugStore.getState().consoleLines;
    expect(lines.map((l) => [l.text, l.projectId])).toEqual([['A failed', P1]]);
  });
});

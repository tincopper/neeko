// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/liveSessionsApi', () => ({
  renameLiveSessionTitle: vi.fn(() => Promise.resolve(true)),
  deleteLiveSession: vi.fn(() => Promise.resolve(true)),
  deleteUnitLiveSessions: vi.fn(() => Promise.resolve(0)),
  moveUnit: vi.fn(),
}));

import {
  useCloseConfirmStore,
  setCloseConfirmHostMounted,
} from '@/features/editor/store/closeConfirmStore';
import { useEditorStore } from '@/shared/store/editorStore';
import type { SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  deleteLiveSession,
  deleteUnitLiveSessions,
  moveUnit as moveUnitCommand,
  renameLiveSessionTitle,
} from '../../api/liveSessionsApi';
import { deleteSession, deleteUnitSessions, moveUnit, renameSession } from '../sessionRowActions';

const KEY = WorkspaceSession.of('p1', '/proj-wt').key;
const UNIT = WorkspaceSession.of('p1', '/proj-wt');

function session(overrides: Partial<SessionView> = {}): SessionView {
  return {
    sessionId: 'pty-1',
    kind: 'terminal',
    attribution: { kind: 'user' },
    agentId: 'claude-code',
    workspaceKey: KEY,
    title: '修复登录竞态',
    titleSource: 'prompt',
    state: 'ready',
    startedAt: '2026-11-02T10:00:00.000Z',
    updatedAt: '2026-11-02T10:00:00.000Z',
    turnCount: 1,
    hasUserInput: true,
    dockedOnly: false,
    ...overrides,
  };
}

function terminalTab(id: string, ptySessionId?: string): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: WorkspaceSession.of('p1', '/proj-wt') },
    title: 'Claude Code',
    data: { kind: 'terminal', agentId: 'claude-code', ptySessionId },
  };
}

beforeEach(() => {
  vi.mocked(renameLiveSessionTitle).mockClear();
  vi.mocked(deleteLiveSession).mockClear();
  vi.mocked(deleteUnitLiveSessions).mockReset().mockResolvedValue(0);
  vi.mocked(moveUnitCommand).mockReset().mockResolvedValue('/canonical/wt-new');
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useCloseConfirmStore.setState({ pending: null });
  setCloseConfirmHostMounted(true);
});

describe('sessionRowActions — 改名', () => {
  it('只传 id + 名字：来源由后端固定为 user，IPC 不接受前端声明', () => {
    renameSession(session(), '我的新名字');

    expect(renameLiveSessionTitle).toHaveBeenCalledWith('pty-1', '我的新名字');
  });
});

describe('sessionRowActions — 删除', () => {
  it('先弹确认，不确认就不删（返回 false = 用户取消）', async () => {
    const pending = deleteSession(session());

    expect(useCloseConfirmStore.getState().pending).toEqual({
      kind: 'delete-session',
      title: '修复登录竞态',
    });
    expect(deleteLiveSession).not.toHaveBeenCalled();

    useCloseConfirmStore.getState().resolve('cancel');
    await expect(pending).resolves.toBe(false);
    expect(deleteLiveSession).not.toHaveBeenCalled();
  });

  it('确认后删除这条会话（返回 true = 已发起）', async () => {
    const pending = deleteSession(session());

    useCloseConfirmStore.getState().resolve('delete');

    await expect(pending).resolves.toBe(true);
    expect(deleteLiveSession).toHaveBeenCalledWith('pty-1');
  });

  it('确认框用 wire 上的标题（后端保证非空，前端不再编兜底）', async () => {
    void deleteSession(session({ title: 'claude-code · neeko', titleSource: 'placeholder' }));

    expect(useCloseConfirmStore.getState().pending).toEqual({
      kind: 'delete-session',
      title: 'claude-code · neeko',
    });
  });
});

describe('sessionRowActions — 拆除整个单元', () => {
  it('先关掉该单元的 tab 空间，再调 IPC（与 deleteSession 同一顺序口径）', async () => {
    useEditorStore.getState().addTab(terminalTab('tab-1', 'pty-1'));
    useEditorStore.getState().addTab(terminalTab('tab-2', 'pty-2'));
    expect(useEditorStore.getState().tabs[KEY]?.tabs).toHaveLength(2);

    // 在 IPC 时刻取 tab 空间的快照：顺序只能是「先撤视图、再删条目」——
    // 反过来会让 tab 的关闭路径再去关一个已不存在的进程。
    const tabSpacesSeenAtIpc: string[] = [];
    vi.mocked(deleteUnitLiveSessions).mockImplementation(() => {
      tabSpacesSeenAtIpc.push(...Object.keys(useEditorStore.getState().tabs));
      return Promise.resolve(2);
    });

    await expect(deleteUnitSessions(UNIT)).resolves.toBe(2);

    expect(tabSpacesSeenAtIpc).toEqual([]);
    expect(useEditorStore.getState().tabs[KEY]).toBeUndefined();
    expect(deleteUnitLiveSessions).toHaveBeenCalledWith(UNIT);
  });

  it('返回值是后端给的条数（透传，不在前端重算）', async () => {
    vi.mocked(deleteUnitLiveSessions).mockResolvedValue(3);

    await expect(deleteUnitSessions(UNIT)).resolves.toBe(3);
  });

  it('IPC 拒（单元里还有团队成员会话）⇒ 错误上抛，且不再尝试第二次', async () => {
    vi.mocked(deleteUnitLiveSessions).mockRejectedValue(
      new Error('This workspace still hosts team-member sessions.'),
    );

    await expect(deleteUnitSessions(UNIT)).rejects.toThrow('still hosts team-member sessions');
    expect(deleteUnitLiveSessions).toHaveBeenCalledTimes(1);
  });
});

describe('sessionRowActions — 单元改名：会话跟着搬', () => {
  const NEXT_KEY = WorkspaceSession.of('p1', '/canonical/wt-new').key;

  /**
   * 改名不是销毁：后端把条目改指新地址，前端把 tab 空间与终端缓存换到新 key。
   * 返回的必须是**后端铸造**的新地址（红线 8/12：派生串不写身份）。
   */
  it('IPC 收到（旧 unit, 新路径），返回新 unit 的 key，且 tab 空间已搬过去', async () => {
    useEditorStore.getState().addTab(terminalTab('tab-1', 'pty-1'));
    expect(useEditorStore.getState().tabs[KEY]?.tabs).toHaveLength(1);

    const next = await moveUnit(UNIT, '/proj-wt-new');

    expect(moveUnitCommand).toHaveBeenCalledWith(UNIT, '/proj-wt-new');
    expect(next.key).toBe(NEXT_KEY);
    expect(useEditorStore.getState().tabs[KEY]).toBeUndefined();
    expect(useEditorStore.getState().tabs[NEXT_KEY]?.tabs.map((t) => t.id)).toEqual(['tab-1']);
    // 会话不是拆掉：走的不是删除通道。
    expect(deleteUnitLiveSessions).not.toHaveBeenCalled();
  });

  /**
   * 归一 / 搬家失败 ⇒ **绝不留旧 key 的孤儿**：按删除口径拆掉（best-effort），再把错误上抛。
   * 拆不掉时不能掩盖原错误（用户要看的是「为什么没改成名」）。
   */
  it('失败 ⇒ 回落 deleteUnitSessions（同一旧 unit）并把错误上抛', async () => {
    const err = new Error('path is gone');
    vi.mocked(moveUnitCommand).mockRejectedValue(err);

    await expect(moveUnit(UNIT, '/proj-wt-new')).rejects.toThrow('path is gone');
    expect(deleteUnitLiveSessions).toHaveBeenCalledWith(UNIT);
    expect(deleteUnitLiveSessions).toHaveBeenCalledTimes(1);
  });

  it('回落拆除也失败时，上抛的仍是改名错误（不掩盖原始失败原因）', async () => {
    vi.mocked(moveUnitCommand).mockRejectedValue(new Error('path is gone'));
    vi.mocked(deleteUnitLiveSessions).mockRejectedValue(new Error('team-member sessions'));

    await expect(moveUnit(UNIT, '/proj-wt-new')).rejects.toThrow('path is gone');
  });
});

describe('sessionRowActions — 删除时连 tab 一起关', () => {
  it('有关联 tab ⇒ 关掉它，再删条目', async () => {
    useEditorStore.getState().addTab(terminalTab('tab-1', 'pty-1'));
    expect(useEditorStore.getState().tabs[KEY]?.tabs).toHaveLength(1);

    void deleteSession(session());
    useCloseConfirmStore.getState().resolve('delete');
    await Promise.resolve();
    await Promise.resolve();

    expect(useEditorStore.getState().tabs[KEY]?.tabs ?? []).toHaveLength(0);
    expect(deleteLiveSession).toHaveBeenCalledWith('pty-1');
  });

  it('没有关联 tab（会话已后台运行 / tab 已关）⇒ 只删条目，不报错', async () => {
    void deleteSession(session());
    useCloseConfirmStore.getState().resolve('delete');
    await Promise.resolve();
    await Promise.resolve();

    expect(deleteLiveSession).toHaveBeenCalledWith('pty-1');
  });

  it('取消 ⇒ tab 与条目都不动', async () => {
    useEditorStore.getState().addTab(terminalTab('tab-1', 'pty-1'));

    void deleteSession(session());
    useCloseConfirmStore.getState().resolve('cancel');
    await Promise.resolve();

    expect(useEditorStore.getState().tabs[KEY]?.tabs).toHaveLength(1);
    expect(deleteLiveSession).not.toHaveBeenCalled();
  });
});

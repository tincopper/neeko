import { beforeEach, describe, expect, it } from 'vitest';

import type { Tab } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  clearOpenPagesSnapshot,
  OPEN_PAGES_MAX_BYTES,
  OPEN_PAGES_STORAGE_KEY,
  parseOpenPagesSnapshot,
  readOpenPagesSnapshot,
  serializeOpenPagesSnapshot,
  writeOpenPagesSnapshot,
} from '../openPagesSnapshot';

const SPACE = WorkspaceSession.of('p1', null);

function fileTab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: 'f1',
    scope: { kind: 'workspace', session: SPACE },
    title: 'a.ts',
    data: {
      kind: 'file',
      filePath: 'src/a.ts',
      fileName: 'a.ts',
      content: { path: 'src/a.ts', content: 'SECRET', size: 6, is_binary: false },
      isDirty: true,
      savedContent: 'old',
      contentRevision: 3,
    },
    ...overrides,
  };
}

function snapshotOf(tabs: Tab[], appView: 'normal' | 'library' | 'tasks' | 'settings' = 'normal') {
  return serializeOpenPagesSnapshot({
    tabs: { [SPACE.key]: { tabs } },
    editorLayout: {
      [SPACE.key]: {
        isSplit: false,
        ratio: 0.5,
        activeGroupId: 'left',
        groups: {
          left: { tabIds: tabs.map((tab) => tab.id), activeTabId: tabs[0]?.id ?? null },
          right: { tabIds: [], activeTabId: null },
        },
        docked: {
          left: { tabIds: [], activeTabId: null },
          right: { tabIds: [], activeTabId: null },
        },
        pinnedTabIds: [],
        pinnedActiveTabId: null,
        pinnedPanelRatio: 0.35,
      },
    },
    appView,
  });
}

beforeEach(() => {
  clearOpenPagesSnapshot();
});

describe('serializeOpenPagesSnapshot — 只保存页面结构', () => {
  it('文件 tab 不携带内容 / 脏标记 / 保存基线 / revision', () => {
    const snapshot = snapshotOf([fileTab()]);
    const persisted = snapshot.spaces[0].tabs[0] as Record<string, unknown>;

    expect(persisted.kind).toBe('file');
    expect(persisted.filePath).toBe('src/a.ts');
    expect(persisted.fileName).toBe('a.ts');
    expect(persisted).not.toHaveProperty('content');
    expect(persisted).not.toHaveProperty('isDirty');
    expect(persisted).not.toHaveProperty('savedContent');
    expect(persisted).not.toHaveProperty('contentRevision');

    const json = JSON.stringify(snapshot);
    expect(json).not.toContain('SECRET');
  });

  it('终端 tab 只保存会话引用，不保存一次性恢复字段', () => {
    const tab: Tab = {
      id: 't1',
      scope: { kind: 'workspace', session: SPACE },
      title: 'Terminal',
      data: {
        kind: 'terminal',
        agentId: 'pi',
        ptySessionId: 'session-1',
        // 一次性 / 运行期字段：不得落盘
        initialPrompt: 'do the thing',
        resumeFromSessionId: 'old',
        attachSessionId: 'attached',
        taskCommand: 'echo hi',
      },
    };
    const persisted = snapshotOf([tab]).spaces[0].tabs[0] as Record<string, unknown>;

    expect(persisted).toMatchObject({ kind: 'terminal', agentId: 'pi', sessionId: 'session-1' });
    expect(persisted).not.toHaveProperty('initialPrompt');
    expect(persisted).not.toHaveProperty('resumeFromSessionId');
    expect(persisted).not.toHaveProperty('attachSessionId');
    expect(persisted).not.toHaveProperty('taskCommand');
  });

  it('Agent Chat tab 不保存 composer 草稿与 prompt 队列', () => {
    const tab: Tab = {
      id: 'c1',
      scope: { kind: 'workspace', session: SPACE },
      title: 'Chat',
      data: {
        kind: 'agent-chat',
        agentId: 'pi',
        modelId: 'm1',
        sessionId: 'chat-1',
        conversationId: 'pi:native-1',
        composerDoc: { type: 'doc', content: [{ type: 'paragraph' }] },
        pendingPrompt: { text: 'later', autoSend: true, nonce: 'n1' },
        queuedPrompts: [],
      },
    };
    const persisted = snapshotOf([tab]).spaces[0].tabs[0] as Record<string, unknown>;

    expect(persisted).toMatchObject({
      kind: 'agent-chat',
      agentId: 'pi',
      modelId: 'm1',
      sessionId: 'chat-1',
      conversationId: 'pi:native-1',
    });
    expect(persisted).not.toHaveProperty('composerDoc');
    expect(persisted).not.toHaveProperty('pendingPrompt');
    expect(persisted).not.toHaveProperty('queuedPrompts');
  });

  it('untitled 文件 tab 不持久化（无地址、内容也不落盘）', () => {
    const untitled: Tab = {
      id: 'u1',
      scope: { kind: 'workspace', session: SPACE },
      title: 'Untitled-1',
      data: {
        kind: 'file',
        filePath: '',
        fileName: 'Untitled-1',
        content: { path: '', content: '', size: 0, is_binary: false },
        isDirty: true,
        isUntitled: true,
      },
    };
    const snapshot = snapshotOf([untitled]);
    expect(snapshot.spaces).toHaveLength(0);
  });

  it('每个空间写入 workspace 分量，恢复时可原样重建身份', () => {
    const snapshot = snapshotOf([fileTab()]);
    expect(snapshot.spaces[0].workspace).toEqual({ projectId: 'p1', worktreePath: null });
    expect(WorkspaceSession.of('p1', null).key).toBe(SPACE.key);
  });

  it('worktree 空间保存 worktreePath', () => {
    const worktreeSpace = WorkspaceSession.of('p1', '/repo/wt/A');
    const snapshot = serializeOpenPagesSnapshot({
      tabs: { [worktreeSpace.key]: { tabs: [fileTab()] } },
      editorLayout: {},
      appView: 'normal',
    });
    expect(snapshot.spaces[0].workspace).toEqual({
      projectId: 'p1',
      worktreePath: '/repo/wt/A',
    });
  });

  it('空空间与 app 空间不写入', () => {
    const snapshot = serializeOpenPagesSnapshot({
      tabs: {
        [SPACE.key]: { tabs: [] },
        __app__: { tabs: [fileTab({ id: 'x1' })] },
      },
      editorLayout: {},
      appView: 'normal',
    });
    expect(snapshot.spaces).toHaveLength(0);
  });
});

describe('parseOpenPagesSnapshot — 不可信输入', () => {
  it('非法 JSON / 未知版本返回 null', () => {
    expect(parseOpenPagesSnapshot('{not json')).toBeNull();
    expect(parseOpenPagesSnapshot('null')).toBeNull();
    expect(parseOpenPagesSnapshot('[]')).toBeNull();
    expect(parseOpenPagesSnapshot(JSON.stringify({ version: 2, spaces: [] }))).toBeNull();
  });

  it('跳过损坏的 tab，其余保留', () => {
    const raw = JSON.stringify({
      version: 1,
      appView: 'normal',
      spaces: [
        {
          workspace: { projectId: 'p1', worktreePath: null },
          tabs: [
            { kind: 'file', id: 'ok', title: 'a.ts', filePath: 'src/a.ts', fileName: 'a.ts' },
            { kind: 'file', id: 'no-path', title: 'bad', filePath: '', fileName: '' },
            { kind: 'unknown-kind', id: 'mystery', title: 'x' },
            { kind: 'diff', id: 'no-path-diff', title: 'x', filePath: '', fileName: '' },
          ],
          layout: {},
        },
      ],
    });

    const snapshot = parseOpenPagesSnapshot(raw);
    expect(snapshot?.spaces[0].tabs.map((tab) => tab.id)).toEqual(['ok']);
  });

  it('同空间重复 tab id 只保留第一条', () => {
    const raw = JSON.stringify({
      version: 1,
      appView: 'normal',
      spaces: [
        {
          workspace: { projectId: 'p1', worktreePath: null },
          tabs: [
            { kind: 'browser', id: 'b1', title: 'A', url: 'https://a.example' },
            { kind: 'browser', id: 'b1', title: 'B', url: 'https://b.example' },
          ],
          layout: {},
        },
      ],
    });

    const snapshot = parseOpenPagesSnapshot(raw);
    expect(snapshot?.spaces[0].tabs).toHaveLength(1);
    expect(snapshot?.spaces[0].tabs[0].title).toBe('A');
  });

  it('布局缺失时按「全部落左组」退化，保证 tab 可达', () => {
    const raw = JSON.stringify({
      version: 1,
      appView: 'normal',
      spaces: [
        {
          workspace: { projectId: 'p1', worktreePath: null },
          tabs: [
            { kind: 'browser', id: 'b1', title: 'A', url: 'https://a.example' },
            { kind: 'browser', id: 'b2', title: 'B', url: 'https://b.example' },
          ],
        },
      ],
    });

    const layout = parseOpenPagesSnapshot(raw)?.spaces[0].layout;
    expect(layout?.groups.left.tabIds).toEqual(['b1', 'b2']);
    expect(layout?.groups.left.activeTabId).toBe('b2');
  });

  it('激活位指向不存在的 tab 时置空', () => {
    const raw = JSON.stringify({
      version: 1,
      appView: 'normal',
      spaces: [
        {
          workspace: { projectId: 'p1', worktreePath: null },
          tabs: [{ kind: 'browser', id: 'b1', title: 'A', url: 'https://a.example' }],
          layout: {
            groups: {
              left: { tabIds: ['b1'], activeTabId: 'ghost' },
              right: { tabIds: [], activeTabId: null },
            },
          },
        },
      ],
    });

    const layout = parseOpenPagesSnapshot(raw)?.spaces[0].layout;
    expect(layout?.groups.left.activeTabId).toBeNull();
  });

  it('非法 appView 回落 normal', () => {
    const snapshot = parseOpenPagesSnapshot(
      JSON.stringify({ version: 1, appView: 'nonsense', spaces: [] }),
    );
    expect(snapshot?.appView).toBe('normal');
  });

  it('超长字段被裁剪', () => {
    const raw = JSON.stringify({
      version: 1,
      appView: 'normal',
      spaces: [
        {
          workspace: { projectId: 'p1', worktreePath: null },
          tabs: [{ kind: 'browser', id: 'b1', title: 'x'.repeat(9000), url: 'https://a.example' }],
          layout: {},
        },
      ],
    });

    const tab = parseOpenPagesSnapshot(raw)?.spaces[0].tabs[0];
    expect(tab?.title.length).toBeLessThanOrEqual(4096);
  });
});

describe('localStorage 边界', () => {
  it('写入后可读回；损坏内容会被清掉', () => {
    const snapshot = snapshotOf([fileTab()]);
    expect(writeOpenPagesSnapshot(JSON.stringify(snapshot))).toBe(true);

    const read = readOpenPagesSnapshot();
    expect(read?.spaces[0].tabs[0].id).toBe('f1');

    window.localStorage.setItem(OPEN_PAGES_STORAGE_KEY, '{broken');
    expect(readOpenPagesSnapshot()).toBeNull();
    expect(window.localStorage.getItem(OPEN_PAGES_STORAGE_KEY)).toBeNull();
  });

  it('超过字节上限时拒绝写入', () => {
    expect(writeOpenPagesSnapshot('x'.repeat(OPEN_PAGES_MAX_BYTES + 1))).toBe(false);
    expect(window.localStorage.getItem(OPEN_PAGES_STORAGE_KEY)).toBeNull();
  });

  it('没有记录时返回 null', () => {
    expect(readOpenPagesSnapshot()).toBeNull();
  });
});

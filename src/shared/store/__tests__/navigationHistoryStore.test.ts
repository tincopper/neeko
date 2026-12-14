// @vitest-environment node
/**
 * 导航历史恢复 = 按 **FileRef 资源身份** 找 tab，而不是按路径编码猜 tab id。
 *
 * 历史条目只存 `filePath`（资源地址）；tab id 是稳定 opaque 实例身份。若恢复时用
 * 「路径拼 id」，同一文件的相对/绝对形态会漏配并再开一个 tab（同文件两份 tab ⇒
 * 断点/黄线/跳转各认一个）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

const { readFileContentMock } = vi.hoisted(() => ({ readFileContentMock: vi.fn() }));

vi.mock('@/features/file/api/fileApi', () => ({
  readFileContent: readFileContentMock,
}));

vi.mock('@/shared/utils/codemirror', () => ({
  preloadLanguageExtension: vi.fn(),
}));

import { useNavHistoryStore } from '../navigationHistoryStore';

const SPACE = WorkspaceSession.of('p1', null);

function loc(filePath: string, line = 1) {
  return {
    projectId: SPACE.projectId,
    tabKey: SPACE.key,
    filePath,
    workspace: SPACE,
    line,
    column: 0,
  };
}

function tabs() {
  return useEditorStore.getState().tabs[SPACE.key]?.tabs ?? [];
}

/** 压两条历史后回退到第一条（`goBack` 是 `restoreLocation` 的唯一生产入口）。 */
async function backToFirst(target: ReturnType<typeof loc>) {
  useNavHistoryStore.getState().record(target);
  useNavHistoryStore.getState().record(loc('/repo/src/other.ts'));
  await useNavHistoryStore.getState().goBack();
}

describe('navigationHistoryStore.restoreLocation — 按 FileRef 复用既有 tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNavHistoryStore.getState().clear();
    useEditorStore.setState({ tabs: {}, editorLayout: {}, navigateGoal: null });
    // 无激活项目 ⇒ captureCurrentNavLocation 返回 null，不干扰历史栈。
    useProjectStore.setState({
      projects: [{ id: 'p1', name: 'p1', path: '/repo' } as never],
      activeProjectId: null,
    });
    readFileContentMock.mockImplementation(async (_ws: unknown, p: string) => ({
      path: p,
      content: 'x',
      size: 1,
      is_binary: false,
    }));
  });

  it('历史存的相对形态命中绝对形态的既有 tab → 只激活，不重复开', async () => {
    useEditorStore.setState({
      tabs: {
        [SPACE.key]: {
          tabs: [
            {
              id: 'file-tab:seeded',
              scope: { kind: 'workspace', session: SPACE },
              title: 'a.ts',
              data: {
                kind: 'file',
                filePath: '/repo/src/a.ts',
                fileName: 'a.ts',
                content: { path: '/repo/src/a.ts', content: 'x', size: 1, is_binary: false },
                isDirty: false,
              },
            },
          ],
        },
      },
    });

    await backToFirst(loc('src/a.ts', 7));

    expect(tabs()).toHaveLength(1);
    expect(readFileContentMock).not.toHaveBeenCalled();
    // goal 指向既有 tab 实例（稳定 id），不是新铸造的 id
    expect(useEditorStore.getState().navigateGoal).toMatchObject({
      tabKey: SPACE.key,
      tabId: 'file-tab:seeded',
      line: 7,
    });
  });

  it('未打开的文件 → 新建 tab，id 为稳定实例身份且 goal 与它一致', async () => {
    await backToFirst(loc('src/a.ts', 3));

    expect(tabs()).toHaveLength(1);
    expect(tabs()[0].id).toMatch(/^file-tab:/);
    expect(tabs()[0].data.kind === 'file' && tabs()[0].data.filePath).toBe('src/a.ts');
    expect(useEditorStore.getState().navigateGoal).toMatchObject({
      tabKey: SPACE.key,
      tabId: tabs()[0].id,
      line: 3,
    });
  });
});

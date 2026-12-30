// @vitest-environment node
/**
 * C2：文件 tab 内容的「回写快照 + 已保存基线」契约。
 *
 * 背景：编辑器改为非受控后，store 里的 `content` 不再每键更新，而是编辑器在空闲 / 卸载 /
 * 保存前回写。脏标记必须与**已保存基线**比较（原实现与上一次按键比较，导致改过即恒脏）。
 * 外部写入（打开 / 重载 / LSP 改名 / 保存成功）必须递增 `contentRevision`，让已挂载的
 * 编辑器把新内容推入视图；编辑器自身的回写**不**递增，否则会形成回写回环。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import type { FileTab } from '@/shared/types';
import { savedBaselineOf } from '@/shared/utils/fileTabBaseline';

const KEY = 'p1';

function fileTab(content: string): FileTab {
  return {
    id: 'tab-a',
    scope: { kind: 'app' },
    title: 'a.ts',
    data: {
      kind: 'file',
      filePath: '/repo/a.ts',
      fileName: 'a.ts',
      content: { content, is_binary: false, size: content.length },
      isDirty: false,
    },
  };
}

function seed(content: string): void {
  useEditorStore.setState({
    tabs: { [KEY]: { tabs: [fileTab(content)] } },
    editorLayout: {},
  });
}

function fileData() {
  const tab = useEditorStore.getState().tabs[KEY]?.tabs[0];
  if (!tab || tab.data.kind !== 'file') throw new Error('file tab missing');
  return tab.data;
}

beforeEach(() => seed('const a = 1;'));

describe('syncEditorContent — 编辑器回写通道（C2）', () => {
  it('写入快照内容，按已保存基线判定脏', () => {
    useEditorStore.getState().syncEditorContent(KEY, 'tab-a', 'const a = 2;');

    expect(fileData().content.content).toBe('const a = 2;');
    expect(fileData().isDirty).toBe(true);
  });

  it('撤销回原样 ⇒ 不脏（原实现恒脏）', () => {
    useEditorStore.getState().syncEditorContent(KEY, 'tab-a', 'const a = 2;');
    useEditorStore.getState().syncEditorContent(KEY, 'tab-a', 'const a = 1;');

    expect(fileData().isDirty).toBe(false);
  });

  it('不递增 contentRevision（外部写入才递增）', () => {
    const before = fileData().contentRevision ?? 0;
    useEditorStore.getState().syncEditorContent(KEY, 'tab-a', 'const a = 3;');

    expect(fileData().contentRevision ?? 0).toBe(before);
  });

  it('内容未变时不产生新对象（避免无意义通知）', () => {
    const before = useEditorStore.getState().tabs[KEY];
    useEditorStore.getState().syncEditorContent(KEY, 'tab-a', 'const a = 1;');

    expect(useEditorStore.getState().tabs[KEY]).toBe(before);
  });
});

describe('markEditorDirty — 脏翻转（C2）', () => {
  it('false → true 只翻转标记，不写内容、不递增 revision', () => {
    const revision = fileData().contentRevision ?? 0;
    useEditorStore.getState().markEditorDirty(KEY, 'tab-a');

    expect(fileData().isDirty).toBe(true);
    expect(fileData().content.content).toBe('const a = 1;');
    expect(fileData().contentRevision ?? 0).toBe(revision);
  });

  it('已经脏 ⇒ 不产生新对象', () => {
    useEditorStore.getState().markEditorDirty(KEY, 'tab-a');
    const before = useEditorStore.getState().tabs[KEY];
    useEditorStore.getState().markEditorDirty(KEY, 'tab-a');

    expect(useEditorStore.getState().tabs[KEY]).toBe(before);
  });
});

describe('updateTab — 外部写入递增 revision（C2）', () => {
  it('带 content 的写入 ⇒ contentRevision + 1', () => {
    const before = fileData().contentRevision ?? 0;
    useEditorStore.getState().updateTab(KEY, 'tab-a', {
      content: { content: 'external', is_binary: false, size: 8 },
    });

    expect(fileData().contentRevision).toBe(before + 1);
  });

  it('带 content 且 isDirty:false ⇒ 已保存基线同步为新内容（保存 / 重载）', () => {
    useEditorStore.getState().updateTab(KEY, 'tab-a', {
      content: { content: 'saved', is_binary: false, size: 5 },
      isDirty: false,
    });

    expect(fileData().savedContent).toBe('saved');
    expect(fileData().isDirty).toBe(false);
  });

  it('不带 content 的写入（改标题等）⇒ revision 不变', () => {
    const before = fileData().contentRevision ?? 0;
    useEditorStore.getState().updateTab(KEY, 'tab-a', { title: 'renamed' });

    expect(fileData().contentRevision ?? 0).toBe(before);
  });
});

describe('savedBaselineOf — 基线唯一派生点（C2）', () => {
  it('未设置 savedContent 的历史 tab ⇒ 回落到当前内容（打开即基线）', () => {
    const data = fileData();
    expect(savedBaselineOf(data)).toBe('const a = 1;');
  });
});

describe('commitSavedContent — 保存成功（C2）', () => {
  it('把内容设为新基线、清脏，且不递增 revision（不把保存期间的新输入推掉）', () => {
    const before = fileData().contentRevision ?? 0;
    // 真实保存路径：Ctrl+S 先 flushEditor 把视图内容回写成快照，再落盘、再提交基线。
    useEditorStore.getState().syncEditorContent(KEY, 'tab-a', 'saved-now');
    useEditorStore.getState().commitSavedContent(KEY, 'tab-a', 'saved-now');

    expect(fileData().content.content).toBe('saved-now');
    expect(fileData().savedContent).toBe('saved-now');
    expect(fileData().isDirty).toBe(false);
    expect(fileData().contentRevision ?? 0).toBe(before);
  });

  it('写盘期间已有更新快照 ⇒ 保留新快照并保持脏（保存不得回退用户输入）', () => {
    // 保存发出的内容是 'saved-now'，但用户在异步写盘期间又输入了 'saved-now+more'
    useEditorStore.getState().syncEditorContent(KEY, 'tab-a', 'saved-now+more');
    useEditorStore.getState().commitSavedContent(KEY, 'tab-a', 'saved-now');

    expect(fileData().content.content).toBe('saved-now+more');
    expect(fileData().savedContent).toBe('saved-now');
    expect(fileData().isDirty).toBe(true);
  });
});

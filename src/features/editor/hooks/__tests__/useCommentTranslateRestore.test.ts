/**
 * 注释译文缓存恢复（R2.1-R2.7）：
 *
 * 视图就绪（已挂载 / 挂载后创建 / 预览切回重建 / 切 tab 重挂载）自动触发 cache-only
 * 回填，不调用模型 turn，并按组级 entries 恢复头部统计；过期/迟到恢复结果不得覆盖
 * 正在进行或已完成的翻译。
 */
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { StrictMode, createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { notifyEditorViewCreated } from '@/features/editor/api/editorViews';
import {
  commentTranslationField,
  setCommentTranslations,
  type CommentTranslationEntry,
} from '@/features/editor/comment/commentTranslations';
import { commentTranslationView } from '@/features/editor/comment/commentView';
import { MemoryCache, type TranslationCache } from '@/features/editor/comment/translationCache';
import {
  __setSharedCommentCacheForTests,
  useCommentTranslateActions,
} from '@/features/editor/hooks/useCommentTranslateActions';
import { deferred, flushMicrotasks } from '@/testing/async';

const runMock = vi.fn();
const createTurnMock = vi.fn();
vi.mock('@/features/editor/translation/tauriTurn', () => ({
  createTauriTurn: () => {
    createTurnMock();
    return { run: runMock };
  },
}));

const TWO_GROUPS = '// first prose here\nconst a = 1;\n// second prose here\nconst b = 2;\n';

function makeView(doc: string, updates?: CommentTranslationEntry[][]) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        javascriptLanguage,
        commentTranslationView(),
        ...(updates
          ? [
              EditorView.updateListener.of((update) => {
                for (const tr of update.transactions) {
                  for (const effect of tr.effects) {
                    if (effect.is(setCommentTranslations)) {
                      updates.push(effect.value.entries.map((entry) => ({ ...entry })));
                    }
                  }
                }
              }),
            ]
          : []),
      ],
    }),
    parent,
  });
}

function translatingTurn(prefix = '译') {
  return async (prompt: string): Promise<string> => {
    const texts = String(prompt)
      .split('\n')
      .filter((line) => /^\[\d+\] /.test(line))
      .map((line) => line.replace(/^\[\d+\] /, ''));
    return JSON.stringify(texts.map((text) => `${prefix}:${text}`));
  };
}

function renderActions(doc: string, ref: { current: EditorView | null }) {
  return renderHook(() =>
    useCommentTranslateActions({
      filePath: 'a.ts',
      projectId: 'p1',
      editorViewRef: ref,
      agentId: 'opencode',
      content: doc,
    }),
  );
}

/** 用真实翻译路径灌满缓存（不直接构造缓存键）。 */
async function seedCache(doc: string, cache: MemoryCache, prefix = '译'): Promise<void> {
  __setSharedCommentCacheForTests(cache);
  runMock.mockImplementation(translatingTurn(prefix));
  const view = makeView(doc);
  const ref = { current: view };
  const rendered = renderActions(doc, ref);
  await act(async () => {
    await rendered.result.current.start();
  });
  expect(view.state.field(commentTranslationField, false)?.entries.length).toBeGreaterThan(0);
  rendered.unmount();
  view.destroy();
}

function installDeferredCache(base: TranslationCache) {
  const gate = deferred<void>();
  const started = deferred<void>();
  const cache: TranslationCache = {
    get: (key) => base.get(key),
    set: (key, value) => base.set(key, value),
    setMany: (entries) => base.setMany(entries),
    getMany: async (keys) => {
      started.resolve();
      const hits = await base.getMany(keys);
      await gate.promise;
      return hits;
    },
  };
  return { cache, release: () => gate.resolve(), started: started.promise };
}

function entriesOf(view: EditorView): CommentTranslationEntry[] {
  return view.state.field(commentTranslationField, false)?.entries ?? [];
}

beforeEach(() => {
  runMock.mockReset();
  createTurnMock.mockReset();
  __setSharedCommentCacheForTests(new MemoryCache());
});

describe('useCommentTranslateActions / 译文缓存恢复', () => {
  it('视图晚于 hook 创建时自动恢复译文且零模型调用', async () => {
    const cache = new MemoryCache();
    await seedCache(TWO_GROUPS, cache);
    runMock.mockReset();
    createTurnMock.mockReset();

    __setSharedCommentCacheForTests(cache);
    const view = makeView(TWO_GROUPS);
    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderActions(TWO_GROUPS, ref);

    act(() => {
      ref.current = view;
      notifyEditorViewCreated(view);
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(entriesOf(view)).toHaveLength(2);
    expect(entriesOf(view).every((entry) => entry.text.includes('译:'))).toBe(true);
    expect(createTurnMock).not.toHaveBeenCalled();
    expect(runMock).not.toHaveBeenCalled();
    expect(rendered.result.current.state).toMatchObject({
      running: false,
      total: 2,
      done: 2,
      failed: 0,
      cacheHits: 2,
    });
    rendered.unmount();
    view.destroy();
  });

  it('挂载时视图已经就绪也触发恢复', async () => {
    const cache = new MemoryCache();
    await seedCache(TWO_GROUPS, cache);
    runMock.mockReset();
    createTurnMock.mockReset();

    __setSharedCommentCacheForTests(cache);
    const view = makeView(TWO_GROUPS);
    const ref = { current: view };
    const rendered = renderActions(TWO_GROUPS, ref);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(entriesOf(view)).toHaveLength(2);
    expect(createTurnMock).not.toHaveBeenCalled();
    expect(rendered.result.current.state.done).toBe(2);
    rendered.unmount();
    view.destroy();
  });

  it('修改部分注释后重开只恢复未变段，位置按当前文档重算', async () => {
    const cache = new MemoryCache();
    await seedCache(TWO_GROUPS, cache);
    runMock.mockReset();
    createTurnMock.mockReset();

    const edited = [
      'const z = 0;',
      '// first prose CHANGED',
      'const a = 1;',
      '// second prose here',
      'const b = 2;',
      '',
    ].join('\n');
    __setSharedCommentCacheForTests(cache);
    const view = makeView(edited);
    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderActions(edited, ref);

    act(() => {
      ref.current = view;
      notifyEditorViewCreated(view);
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(entriesOf(view)).toHaveLength(1);
    const [entry] = entriesOf(view);
    expect(entry?.text).toContain('译:second prose here');
    expect(entry?.text).not.toContain('first prose');
    // 新文档中第二组在第 4 行（旧位置是第 3 行）
    const line4Start = edited.indexOf('// second prose here');
    expect(entry?.groupKey).toBe(4);
    expect(entry?.from).toBe(line4Start);
    rendered.unmount();
    view.destroy();
  });

  it('部分缓存命中时统计正确，点击翻译只请求缺失段', async () => {
    const cache = new MemoryCache();
    await seedCache('// cached prose here\nconst a = 1;\n', cache);
    runMock.mockReset();
    createTurnMock.mockReset();

    const doc = '// cached prose here\nconst a = 1;\n// new prose here\nconst b = 2;\n';
    __setSharedCommentCacheForTests(cache);
    const view = makeView(doc);
    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderActions(doc, ref);

    act(() => {
      ref.current = view;
      notifyEditorViewCreated(view);
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(entriesOf(view)).toHaveLength(1);
    expect(rendered.result.current.state).toMatchObject({
      total: 2,
      done: 1,
      cacheHits: 1,
      failed: 0,
    });

    runMock.mockImplementation(translatingTurn('新译'));
    await act(async () => {
      await rendered.result.current.start();
    });

    const prompt = runMock.mock.calls.map((call) => String(call[0])).join('\n');
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(prompt).toContain('new prose here');
    expect(prompt).not.toContain('cached prose here');
    const final = entriesOf(view);
    expect(final).toHaveLength(2);
    expect(final.some((entry) => entry.text.includes('译:cached prose here'))).toBe(true);
    expect(final.some((entry) => entry.text.includes('新译:new prose here'))).toBe(true);
    rendered.unmount();
    view.destroy();
  });

  it('恢复在途时用户开始翻译：迟到的恢复结果被代次守卫丢弃', async () => {
    const base = new MemoryCache();
    await seedCache(TWO_GROUPS, base);
    runMock.mockReset();
    createTurnMock.mockReset();

    const deferredCache = installDeferredCache(base);
    __setSharedCommentCacheForTests(deferredCache.cache);
    const view = makeView(TWO_GROUPS);
    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderActions(TWO_GROUPS, ref);

    act(() => {
      ref.current = view;
      notifyEditorViewCreated(view);
    });
    await act(async () => {
      await deferredCache.started;
    });

    // 恢复还卡在缓存读取上时：用户开始翻译（缓存切冷 → 走模型）
    __setSharedCommentCacheForTests(new MemoryCache());
    runMock.mockImplementation(translatingTurn('新译'));
    await act(async () => {
      await rendered.result.current.start();
    });
    expect(entriesOf(view).every((entry) => entry.text.includes('新译:'))).toBe(true);
    const afterStart = entriesOf(view).map((entry) => entry.text);

    await act(async () => {
      deferredCache.release();
      await flushMicrotasks();
    });

    const after = entriesOf(view);
    expect(after).toHaveLength(2);
    expect(after.map((entry) => entry.text)).toEqual(afterStart);
    rendered.unmount();
    view.destroy();
  });

  it('卸载且视图销毁后迟到的恢复结果被丢弃（不 dispatch）', async () => {
    const base = new MemoryCache();
    await seedCache(TWO_GROUPS, base);
    runMock.mockReset();
    createTurnMock.mockReset();

    const deferredCache = installDeferredCache(base);
    __setSharedCommentCacheForTests(deferredCache.cache);
    const updates: CommentTranslationEntry[][] = [];
    const view = makeView(TWO_GROUPS, updates);
    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderActions(TWO_GROUPS, ref);

    act(() => {
      ref.current = view;
      notifyEditorViewCreated(view);
    });
    await act(async () => {
      await deferredCache.started;
    });

    const before = updates.length;
    const dispatchSpy = vi.spyOn(view, 'dispatch');
    rendered.unmount();
    view.destroy();

    await act(async () => {
      deferredCache.release();
      await flushMicrotasks();
    });
    expect(updates).toHaveLength(before);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('只匹配当前视图，重复通知不重复恢复，卸载后不再响应', async () => {
    const cache = new MemoryCache();
    await seedCache(TWO_GROUPS, cache);
    const getManySpy = vi.spyOn(cache, 'getMany');
    __setSharedCommentCacheForTests(cache);

    const viewA = makeView(TWO_GROUPS);
    const viewB = makeView(TWO_GROUPS);
    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderActions(TWO_GROUPS, ref);

    // 当前还没有视图：别的视图创建通知不得触发
    act(() => {
      notifyEditorViewCreated(viewA);
    });
    await flushMicrotasks();
    expect(getManySpy).not.toHaveBeenCalled();

    act(() => {
      ref.current = viewA;
      notifyEditorViewCreated(viewA);
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(entriesOf(viewA)).toHaveLength(2);
    const callsAfterFirst = getManySpy.mock.calls.length;

    // 重复通知 / 其他视图通知不重复恢复
    act(() => {
      notifyEditorViewCreated(viewA);
      notifyEditorViewCreated(viewB);
    });
    await flushMicrotasks();
    expect(getManySpy.mock.calls.length).toBe(callsAfterFirst);

    rendered.unmount();
    // 卸载后通知不再响应
    const newView = makeView(TWO_GROUPS);
    act(() => {
      ref.current = newView;
      notifyEditorViewCreated(newView);
    });
    await flushMicrotasks();
    expect(getManySpy.mock.calls.length).toBe(callsAfterFirst);
    expect(entriesOf(newView)).toHaveLength(0);

    viewA.destroy();
    viewB.destroy();
    newView.destroy();
  });

  it('恢复在途时文档内容变化：清空译文后迟到的恢复结果不再写回', async () => {
    const base = new MemoryCache();
    await seedCache(TWO_GROUPS, base);
    runMock.mockReset();
    createTurnMock.mockReset();

    const deferredCache = installDeferredCache(base);
    __setSharedCommentCacheForTests(deferredCache.cache);
    const view = makeView(TWO_GROUPS);
    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderHook(
      (props: { content: string }) =>
        useCommentTranslateActions({
          filePath: 'a.ts',
          projectId: 'p1',
          editorViewRef: ref,
          agentId: 'opencode',
          content: props.content,
        }),
      { initialProps: { content: TWO_GROUPS } },
    );

    act(() => {
      ref.current = view;
      notifyEditorViewCreated(view);
    });
    await act(async () => {
      await deferredCache.started;
    });

    const edited = '// edited prose here\nconst a = 1;\n';
    rendered.rerender({ content: edited });
    await act(async () => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: edited } });
      await flushMicrotasks();
    });

    await act(async () => {
      deferredCache.release();
      await flushMicrotasks();
    });
    expect(entriesOf(view)).toHaveLength(0);
    rendered.unmount();
    view.destroy();
  });

  it('缓存无命中时不覆盖视图里已有的 entries', async () => {
    const doc = '// cached prose here\nconst a = 1;\n';
    __setSharedCommentCacheForTests(new MemoryCache());
    const view = makeView(doc);
    view.dispatch({
      effects: setCommentTranslations.of({
        mode: 'below',
        entries: [{ from: 0, to: 20, text: '// 已有译文', groupKey: 1 }],
      }),
    });
    const ref = { current: view };
    const rendered = renderActions(doc, ref);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.state.total).toBe(1);
    expect(entriesOf(view)).toHaveLength(1);
    expect(entriesOf(view)[0]?.text).toBe('// 已有译文');
    rendered.unmount();
    view.destroy();
  });

  it('StrictMode 双挂载不重复恢复（幂等）', async () => {
    const cache = new MemoryCache();
    await seedCache(TWO_GROUPS, cache);
    const getManySpy = vi.spyOn(cache, 'getMany');
    __setSharedCommentCacheForTests(cache);

    const view = makeView(TWO_GROUPS);
    const ref = { current: view };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StrictMode, null, children);
    const rendered = renderHook(
      () =>
        useCommentTranslateActions({
          filePath: 'a.ts',
          projectId: 'p1',
          editorViewRef: ref,
          agentId: 'opencode',
          content: TWO_GROUPS,
        }),
      { wrapper },
    );

    await act(async () => {
      await flushMicrotasks();
    });
    expect(entriesOf(view)).toHaveLength(2);
    await flushMicrotasks();
    expect(getManySpy).toHaveBeenCalledTimes(1);
    rendered.unmount();
    view.destroy();
  });
});

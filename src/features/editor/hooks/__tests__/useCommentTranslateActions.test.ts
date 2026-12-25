import { javascriptLanguage } from '@codemirror/lang-javascript';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  commentTranslationField,
  setCommentTranslations,
  type CommentTranslationEntry,
} from '@/features/editor/comment/commentTranslations';
import { commentTranslationView } from '@/features/editor/comment/commentView';
import { MemoryCache } from '@/features/editor/comment/translationCache';
import { commentTranslationControllerFor } from '@/features/editor/hooks/commentTranslationControllerRegistry';
import {
  __setSharedCommentCacheForTests,
  useCommentTranslateActions,
} from '@/features/editor/hooks/useCommentTranslateActions';
import { deferred, flushMicrotasks } from '@/testing/async';

// turn 由 createTauriTurn 提供（内部走 IPC）；测试替换掉它。
const runMock = vi.fn();
const createTurnMock = vi.fn();
vi.mock('@/features/editor/translation/tauriTurn', () => ({
  createTauriTurn: () => {
    createTurnMock();
    return { run: runMock };
  },
}));

/**
 * 注释翻译动作 hook（方案 A 入口）。
 *
 * 关键断言：译文只进 `StateField`（decoration），**文档字节零改动**（AC15）。
 */

function makeView(doc: string) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    state: EditorState.create({
      doc,
      // 真实挂上渲染扩展：单组重试的点击路径要过 `WidgetType.toDOM` + 插件的
      // `eventHandlers`，只挂 field 会让 chip 根本不存在（用例变成空转）。
      extensions: [javascriptLanguage, commentTranslationView()],
    }),
    parent,
  });
}

/**
 * 用 `initialProps` 形式渲染，`rerender({ content })` 才真的能改 `content` prop。
 *
 * 首版写成 `renderHook(() => ...)` 闭包固定 doc —— `rerender(newProps)` 的参数被静默忽略，
 * 「内容变化清空译文」用例因此测的是空转（假绿）。
 */
function setup(doc: string, extra: Partial<Parameters<typeof useCommentTranslateActions>[0]> = {}) {
  const view = makeView(doc);
  const ref = { current: view };
  const rendered = renderHook(
    (props: { content: string }) =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: props.content,
        ...extra,
      }),
    { initialProps: { content: doc } },
  );
  return { view, ref, rendered };
}

describe('useCommentTranslateActions', () => {
  beforeEach(() => {
    runMock.mockReset();
    createTurnMock.mockReset();
    __setSharedCommentCacheForTests(new MemoryCache());
  });

  it('should report supported for a language with comment semantics', () => {
    const { rendered } = setup('// hi\nconst a = 1;');
    expect(rendered.result.current.supported).toBe(true);
  });

  it('should report unsupported for markdown so the entry is hidden', () => {
    const { rendered } = setup('# title', { filePath: 'a.md' } as never);
    expect(rendered.result.current.supported).toBe(false);
  });

  it('should not modify the document when translating (AC15)', async () => {
    const doc = '// Replace the call:\n//   const x = f(a);\n// with cache.\nconst a = 1;';
    runMock.mockResolvedValue(JSON.stringify(['替换调用：', '改为缓存。']));

    const { view, rendered } = setup(doc);
    await act(async () => {
      await rendered.result.current.start();
    });

    // 文档字节零改动
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('should push translations into the StateField (decoration layer)', async () => {
    runMock.mockResolvedValue(JSON.stringify(['替换调用：', '改为缓存。']));
    const { view, rendered } = setup(
      '// Replace the call:\n//   const x = f(a);\n// with cache.\n',
    );

    await act(async () => {
      await rendered.result.current.start();
    });

    const field = view.state.field(commentTranslationField, false);
    expect(field?.entries.length).toBeGreaterThan(0);
    expect(field?.mode).toBe('below');
  });

  it('should never send code segments to the model (U2)', async () => {
    runMock.mockResolvedValue(JSON.stringify(['替换调用：']));
    const { rendered } = setup('// Replace the call:\n//   const x = f(a);\n// with cache.\n');

    await act(async () => {
      await rendered.result.current.start();
    });

    const prompts = runMock.mock.calls.map((call) => String(call[0])).join('\n');
    expect(prompts).not.toContain('const x = f(a)');
  });

  it('should change the display mode without re-running the model', async () => {
    runMock.mockResolvedValue(JSON.stringify(['译文']));
    const { view, rendered } = setup('// some prose here\n');

    await act(async () => {
      await rendered.result.current.start();
    });
    const callsAfterFirst = runMock.mock.calls.length;

    await act(async () => {
      rendered.result.current.setMode('off');
      await Promise.resolve();
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(view.state.field(commentTranslationField, false)?.mode).toBe('off');
    // 切模式不重新请求
    expect(runMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it('should stop an in-flight job by aborting the signal', async () => {
    // 用 deferred 构造「挂起的在飞请求」，不靠真实 50ms 延迟模拟慢响应。
    const gate = deferred<string>();
    runMock.mockImplementation(() => gate.promise);
    const { rendered } = setup('// some prose here\n');

    let startPromise: Promise<void> | undefined;
    act(() => {
      startPromise = rendered.result.current.start();
    });
    act(() => {
      rendered.result.current.stop();
    });
    gate.resolve(JSON.stringify(['x']));
    await act(async () => {
      await startPromise;
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.state.running).toBe(false);
  });

  it('should clear translations when the document content changes', async () => {
    runMock.mockResolvedValue(JSON.stringify(['译文']));
    const doc = '// some prose here\n';
    const { view, rendered, ref } = setup(doc);

    await act(async () => {
      await rendered.result.current.start();
    });
    expect(view.state.field(commentTranslationField, false)?.entries.length).toBeGreaterThan(0);

    // 模拟文档被编辑 → 必须把**新内容**作为 prop 重新渲染，
    // 否则 hook 看不到 `content` 变化（首版只调 `rerender()` 无参数 = 空转，用例假绿）。
    const edited = `${doc}const b = 2;`;
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'const b = 2;' } });
    rendered.rerender({ content: edited });

    await act(async () => {
      await flushMicrotasks();
    });
    const field = ref.current?.state.field(commentTranslationField, false);
    expect(field?.entries ?? []).toHaveLength(0);
  });

  it('should surface the code-segment count in state (U2 可观测性)', async () => {
    runMock.mockResolvedValue(JSON.stringify(['替换调用：', '改为缓存。']));
    // 两行**连续**代码合并成**一个** code 段（这是设计意图：重建时要整体回写）
    const { rendered } = setup(
      '// Replace the call:\n//   const x = f(a);\n//   if (x) { return; }\n// with cache.\n',
    );

    await act(async () => {
      await rendered.result.current.start();
    });

    // 统计单位是「段」而非「行」——两行连续代码 = 1 段
    expect(rendered.result.current.state.codeSegments).toBe(1);
  });

  it('should not start when unsupported', async () => {
    const { rendered } = setup('# title', { filePath: 'a.md' } as never);
    await act(async () => {
      await rendered.result.current.start();
    });
    expect(runMock).not.toHaveBeenCalled();
  });

  it('should keep running=false after a turn failure (no stuck spinner)', async () => {
    runMock.mockRejectedValue(new Error('agent crashed'));
    const { rendered } = setup('// some prose here\n');

    await act(async () => {
      await rendered.result.current.start();
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.state.running).toBe(false);
  });
});

describe('useCommentTranslateActions / 单组重试端到端（R6.6）', () => {
  // 与主 describe 同款清理：不清共享缓存会让「重试真的发了请求」变成缓存命中（假绿）
  beforeEach(() => {
    runMock.mockReset();
    createTurnMock.mockReset();
    __setSharedCommentCacheForTests(new MemoryCache());
  });

  /**
   * 完整链路：**点击真实 chip DOM** → 插件 `eventHandlers` → 注册表 → hook 的 `retryGroup`
   * → 控制器 `onlyGroups` + `previousEntries` 合并 → StateField。
   *
   * 为什么不直接调 `retryGroup(3)`：那样只测到「函数能算对」，测不到「chip 与回调接通」。
   * 这一段是本次需求的核心交互，任何一环断掉（chip 无 `data-` 属性 / 插件没挂
   * `eventHandlers` / hook 没注册 / `ignoreEvent` 挡住事件）都表现为**点了没反应**，
   * 而编译、类型、渲染全绿。
   */
  const DOC =
    '// first prose here\nconst a = 1;\n// the {0} placeholder must survive\nconst b = 2;\n';

  /** 第二段丢占位符 → 校验失败（第一段正常译）。 */
  const failingScript = async (prompt: string): Promise<string> => {
    const texts = String(prompt)
      .split('\n')
      .filter((line) => /^\[\d+\] /.test(line))
      .map((line) => line.replace(/^\[\d+\] /, ''));
    return JSON.stringify(
      texts.map((text) => (text.includes('{0}') ? '丢了占位符' : `译:${text}`)),
    );
  };

  it('should retry only the clicked group and keep the other group translation', async () => {
    runMock.mockImplementation(failingScript);
    const { view, rendered } = setup(DOC);

    await act(async () => {
      await rendered.result.current.start();
    });

    const before = view.state.field(commentTranslationField, false)?.entries ?? [];
    const firstBefore = before.find((entry) => entry.groupKey === 1);
    // 前置断言：真的产出了「一组成功 + 一组失败」，否则下面的点击/合并断言是空转
    expect(before).toHaveLength(2);
    expect(firstBefore?.reason).toBeUndefined();
    expect(before.find((entry) => entry.groupKey === 3)?.reason).toBeTruthy();

    // 第二轮：模型这次能译好（模拟用户重试后成功）
    runMock.mockClear();
    runMock.mockImplementation(async (prompt: string) => {
      const texts = String(prompt)
        .split('\n')
        .filter((line) => /^\[\d+\] /.test(line))
        .map((line) => line.replace(/^\[\d+\] /, ''));
      return JSON.stringify(texts.map((text) => `译:${text}`));
    });

    const chip = view.dom.querySelector('.cm-comment-translation__reason');
    expect(chip).not.toBeNull();

    await act(async () => {
      chip!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      // 点击触发的是 async 流程（hook 内部 void 掉 promise），冲刷微任务等它跑完
      await flushMicrotasks();
    });

    // ① 只请求被重试组
    const prompt = runMock.mock.calls.map((call) => String(call[0])).join('\n');
    expect(runMock.mock.calls.length).toBeGreaterThan(0);
    expect(prompt).toContain('the {0} placeholder must survive');
    expect(prompt).not.toContain('first prose here');

    // ② 合并语义：第一组译文仍在，第二组已修好
    const after = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(after).toHaveLength(2);
    expect(after.find((entry) => entry.groupKey === 1)?.text).toBe(firstBefore?.text);
    expect(after.filter((entry) => entry.groupKey === 3)).toHaveLength(1);
    expect(after.find((entry) => entry.groupKey === 3)?.reason).toBeUndefined();
  });

  it('should keep the whole-file retry (toolbar button) behaviour separate', async () => {
    runMock.mockImplementation(failingScript);
    const { view, rendered } = setup(DOC);
    await act(async () => {
      await rendered.result.current.start();
    });

    runMock.mockClear();
    runMock.mockImplementation(async (prompt: string) => {
      const texts = String(prompt)
        .split('\n')
        .filter((line) => /^\[\d+\] /.test(line))
        .map((line) => line.replace(/^\[\d+\] /, ''));
      return JSON.stringify(texts.map((text) => `译:${text}`));
    });
    // 清空共享缓存：不清的话第一组的成功译文会命中缓存、根本不再请求，
    // 「整文件粒度」与「单组粒度」的差别就被缓存掩盖了（假绿）。
    __setSharedCommentCacheForTests(new MemoryCache());

    await act(async () => {
      await rendered.result.current.retryFailed();
    });

    // 整文件重试会请求**两组** —— 与单组重试的粒度不同
    const prompt = runMock.mock.calls.map((call) => String(call[0])).join('\n');
    expect(prompt).toContain('first prose here');
    expect(prompt).toContain('the {0} placeholder must survive');
    const after = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(after.every((entry) => entry.reason === undefined)).toBe(true);
  });
});

describe('useCommentTranslateActions / 视图晚绑定（注册表存引用而不是视图）', () => {
  beforeEach(() => {
    runMock.mockReset();
    createTurnMock.mockReset();
    __setSharedCommentCacheForTests(new MemoryCache());
  });

  /**
   * 时间顺序上的坑：控制器在**父组件**里挂载时，`editorViewRef.current` 还是 `null`
   * —— 视图由子组件的 ref 回调创建。若「有视图才注册」，就得依赖视图出现后重新渲染；
   * 而祖先被 `React.memo` 挡住（props 全稳定）时不会重渲，注册永远不会发生，
   * chip 点击**静默无反应**（编译 / 类型 / 渲染全绿）。
   *
   * 所以注册表存的是**引用对象**，命中时才读 `current`。本用例先渲染（此时 ref 为 null），
   * 再挂视图、**不重渲**就直接点击 chip。
   */
  it('should still retry when the editor view is attached after mount without a re-render', async () => {
    const doc =
      '// first prose here\nconst a = 1;\n// the {0} placeholder must survive\nconst b = 2;\n';
    runMock.mockImplementation(async (prompt: string) => {
      const texts = String(prompt)
        .split('\n')
        .filter((line) => /^\[\d+\] /.test(line))
        .map((line) => line.replace(/^\[\d+\] /, ''));
      return JSON.stringify(
        texts.map((text) => (text.includes('{0}') ? '丢了占位符' : `译:${text}`)),
      );
    });

    const ref: { current: EditorView | null } = { current: null };
    const rendered = renderHook(() =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: doc,
      }),
    );

    // 挂载后才创建视图（模拟子组件的 ref 回调），且**不触发重渲**
    const view = makeView(doc);
    ref.current = view;

    await act(async () => {
      await rendered.result.current.start();
    });
    expect(view.state.field(commentTranslationField, false)?.entries).toHaveLength(2);

    runMock.mockClear();
    runMock.mockImplementation(async (prompt: string) => {
      const texts = String(prompt)
        .split('\n')
        .filter((line) => /^\[\d+\] /.test(line))
        .map((line) => line.replace(/^\[\d+\] /, ''));
      return JSON.stringify(texts.map((text) => `译:${text}`));
    });

    const chip = view.dom.querySelector('.cm-comment-translation__reason');
    expect(chip).not.toBeNull();
    await act(async () => {
      chip!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flushMicrotasks();
    });

    expect(runMock.mock.calls.length).toBeGreaterThan(0);
    const after = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(after.find((entry) => entry.groupKey === 3)?.reason).toBeUndefined();
  });
});

/** 带增量 payload 捕获的视图：验证渐进翻译真的多次推送了 pending → 最终 entries。 */
function makeViewWithUpdates(doc: string) {
  const updates: CommentTranslationEntry[][] = [];
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        javascriptLanguage,
        commentTranslationView(),
        EditorView.updateListener.of((update) => {
          for (const tr of update.transactions) {
            for (const effect of tr.effects) {
              if (effect.is(setCommentTranslations)) {
                updates.push(effect.value.entries.map((entry) => ({ ...entry })));
              }
            }
          }
        }),
      ],
    }),
    parent,
  });
  return { view, updates };
}

function multiGroupTurn(): (prompt: string) => Promise<string> {
  return async (prompt: string) => {
    const texts = String(prompt)
      .split('\n')
      .filter((line) => /^\[\d+\] /.test(line))
      .map((line) => line.replace(/^\[\d+\] /, ''));
    return JSON.stringify(texts.map((text) => `译:${text}`));
  };
}

describe('useCommentTranslateActions / 渐进、模式与作用域（R1.2/R1.5）', () => {
  const THREE_GROUPS = [
    '// first group prose',
    'const a = 1;',
    '// second group prose',
    'const b = 2;',
    '// third group prose',
    'const c = 3;',
  ].join('\n');

  beforeEach(() => {
    runMock.mockReset();
    createTurnMock.mockReset();
    __setSharedCommentCacheForTests(new MemoryCache());
  });

  it('should push pending entries progressively and finish without pending', async () => {
    runMock.mockImplementation(multiGroupTurn());
    const { view, updates } = makeViewWithUpdates(THREE_GROUPS);
    const ref = { current: view };
    const rendered = renderHook(() =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: THREE_GROUPS,
      }),
    );

    await act(async () => {
      await rendered.result.current.start();
    });

    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates[0]?.every((entry) => entry.pending === true)).toBe(true);
    expect(updates[updates.length - 1]?.some((entry) => entry.pending === true)).toBe(false);
    const final = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(final).toHaveLength(3);
    expect(final.every((entry) => entry.text.includes('译:'))).toBe(true);
    view.destroy();
  });

  it('should keep the mode chosen during a running translation (modeRef)', async () => {
    let resolveTurn!: (value: string) => void;
    const turnPromise = new Promise<string>((resolve) => {
      resolveTurn = resolve;
    });
    runMock.mockImplementation(() => turnPromise);
    const doc = '// some prose here\nconst a = 1;\n';
    const { view } = makeViewWithUpdates(doc);
    const ref = { current: view };
    const rendered = renderHook(() =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: doc,
      }),
    );

    let started: Promise<unknown> | undefined;
    act(() => {
      started = rendered.result.current.start();
    });
    // 等缓存/视图初始化后进入 turn
    await act(async () => {
      await flushMicrotasks();
    });
    expect(runMock).toHaveBeenCalled();
    await act(async () => {
      rendered.result.current.setMode('inline');
    });
    resolveTurn(JSON.stringify(['这里是完整的中文译文内容']));
    await act(async () => {
      await started;
    });

    const field = view.state.field(commentTranslationField, false);
    expect(field?.mode).toBe('inline');
    expect(field?.entries[0]?.text).toContain('这里是完整的中文译文内容');
    view.destroy();
  });

  it('should translate only the range and keep outside translations (runRange)', async () => {
    runMock.mockImplementation(multiGroupTurn());
    const { view } = makeViewWithUpdates(THREE_GROUPS);
    const ref = { current: view };
    const rendered = renderHook(() =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: THREE_GROUPS,
      }),
    );

    await act(async () => {
      await rendered.result.current.start();
    });
    const before = view.state.field(commentTranslationField, false)?.entries ?? [];
    const firstBefore = before.find((entry) => entry.groupKey === 1)?.text;
    const thirdBefore = before.find((entry) => entry.groupKey === 5)?.text;

    // 清空段缓存，确保选区翻译会真的请求模型（否则命中缓存测不到 prompt 范围）
    __setSharedCommentCacheForTests(new MemoryCache());
    runMock.mockClear();
    runMock.mockImplementation(async (prompt: string) => {
      const texts = String(prompt)
        .split('\n')
        .filter((line) => /^\[\d+\] /.test(line))
        .map((line) => line.replace(/^\[\d+\] /, ''));
      return JSON.stringify(texts.map((text) => `新译:${text}`));
    });

    let result: Awaited<ReturnType<typeof rendered.result.current.runRange>> | undefined;
    await act(async () => {
      result = await rendered.result.current.runRange({ startLine: 3, endLine: 3 });
    });

    expect(result?.requestedSegments).toBe(1);
    const prompt = runMock.mock.calls.map((call) => String(call[0])).join('\n');
    expect(prompt).toContain('second group prose');
    expect(prompt).not.toContain('first group prose');
    expect(prompt).not.toContain('third group prose');

    const after = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(after.find((entry) => entry.groupKey === 1)?.text).toBe(firstBefore);
    expect(after.find((entry) => entry.groupKey === 5)?.text).toBe(thirdBefore);
    expect(after.find((entry) => entry.groupKey === 3)?.text).toContain('新译:second group prose');
    view.destroy();
  });

  it('should restore from cache without creating or calling a turn (restoreFromCache)', async () => {
    runMock.mockImplementation(multiGroupTurn());
    const { view } = makeViewWithUpdates(THREE_GROUPS);
    const ref = { current: view };
    const rendered = renderHook(() =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: THREE_GROUPS,
      }),
    );

    await act(async () => {
      await rendered.result.current.start();
    });
    // 清空当前视图里的译文（模拟切 tab 重建视图后的空 StateField）
    view.dispatch({ effects: setCommentTranslations.of({ mode: 'below', entries: [] }) });
    runMock.mockClear();
    createTurnMock.mockClear();

    await act(async () => {
      await rendered.result.current.restoreFromCache();
    });

    expect(createTurnMock).not.toHaveBeenCalled();
    expect(runMock).not.toHaveBeenCalled();
    const restored = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(restored).toHaveLength(3);
    expect(restored.every((entry) => entry.text.includes('译:'))).toBe(true);
    expect(rendered.result.current.state.done).toBe(3);
    expect(rendered.result.current.state.total).toBe(3);
    view.destroy();
  });

  it('should clear pending placeholders when the turn fails', async () => {
    runMock.mockRejectedValue(new Error('agent crashed'));
    const doc = '// some prose here\nconst a = 1;\n';
    const { view } = makeViewWithUpdates(doc);
    const ref = { current: view };
    const rendered = renderHook(() =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: doc,
      }),
    );

    await act(async () => {
      await rendered.result.current.start();
    });
    const entries = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(entries.some((entry) => entry.pending === true)).toBe(false);
    expect(rendered.result.current.state.running).toBe(false);
    view.destroy();
  });
});

describe('useCommentTranslateActions / 选区翻译控制器注册表（R4）', () => {
  beforeEach(() => {
    runMock.mockReset();
    createTurnMock.mockReset();
    __setSharedCommentCacheForTests(new MemoryCache());
  });

  it('应按 view 注册控制器并在卸载时注销', () => {
    const { view, rendered } = setup('// prose here\nconst a = 1;\n');

    const controller = commentTranslationControllerFor(view);
    expect(controller).toBeDefined();
    expect(controller?.supported).toBe(true);
    expect(controller?.isRunning()).toBe(false);

    rendered.unmount();
    expect(commentTranslationControllerFor(view)).toBeUndefined();
    view.destroy();
  });

  it('选区翻译端到端：仅选区内出现 pending、选区外译文保留、段缓存照常写入', async () => {
    const doc = [
      '// first group prose',
      'const a = 1;',
      '// second group prose',
      'const b = 2;',
      '// third group prose',
      'const c = 3;',
    ].join('\n');
    runMock.mockImplementation(multiGroupTurn());
    const { view, updates } = makeViewWithUpdates(doc);
    const ref = { current: view };
    const rendered = renderHook(() =>
      useCommentTranslateActions({
        filePath: 'a.ts',
        projectId: 'p1',
        editorViewRef: ref,
        agentId: 'opencode',
        content: doc,
      }),
    );

    await act(async () => {
      await rendered.result.current.start();
    });
    const before = view.state.field(commentTranslationField, false)?.entries ?? [];
    const firstBefore = before.find((entry) => entry.groupKey === 1)?.text;
    const thirdBefore = before.find((entry) => entry.groupKey === 5)?.text;

    // 清空共享段缓存：否则选区翻译命中缓存，测不到真实请求与缓存写入。
    __setSharedCommentCacheForTests(new MemoryCache());
    runMock.mockClear();
    updates.length = 0;
    runMock.mockImplementation(multiGroupTurn());

    const controller = commentTranslationControllerFor(view)!;
    let result: Awaited<ReturnType<typeof controller.translateRange>> | undefined;
    await act(async () => {
      result = await controller.translateRange({ startLine: 3, endLine: 3 });
    });

    expect(result?.requestedSegments).toBe(1);
    const prompt = runMock.mock.calls.map((call) => String(call[0])).join('\n');
    expect(prompt).toContain('second group prose');
    expect(prompt).not.toContain('first group prose');
    expect(prompt).not.toContain('third group prose');

    // pending 只出现在选区内组（选区外不出现加载动画）
    const pendingUpdates = updates.filter((entries) =>
      entries.some((entry) => entry.pending === true),
    );
    expect(pendingUpdates.length).toBeGreaterThan(0);
    for (const entries of pendingUpdates) {
      expect(entries.filter((entry) => entry.pending === true)).toHaveLength(1);
      expect(entries.find((entry) => entry.pending === true)?.groupKey).toBe(3);
    }

    const after = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(after.find((entry) => entry.groupKey === 1)?.text).toBe(firstBefore);
    expect(after.find((entry) => entry.groupKey === 5)?.text).toBe(thirdBefore);
    expect(after.find((entry) => entry.groupKey === 3)?.text).toContain('译:second group prose');

    // 段缓存照常写入：清空缓存后本次选区翻译命中的段可用缓存恢复（零模型调用）
    runMock.mockClear();
    view.dispatch({ effects: setCommentTranslations.of({ mode: 'below', entries: [] }) });
    await act(async () => {
      await rendered.result.current.restoreFromCache();
    });
    expect(runMock).not.toHaveBeenCalled();
    const restored = view.state.field(commentTranslationField, false)?.entries ?? [];
    expect(restored).toHaveLength(1);
    expect(restored[0]?.text).toContain('译:second group prose');

    rendered.unmount();
    view.destroy();
  });

  it('选区无注释组时零 prompt 并返回 requestedSegments=0', async () => {
    const doc = '// first group prose\nconst a = 1;\n';
    runMock.mockImplementation(multiGroupTurn());
    const { view, rendered } = setup(doc);
    const controller = commentTranslationControllerFor(view)!;

    let result: Awaited<ReturnType<typeof controller.translateRange>> | undefined;
    await act(async () => {
      result = await controller.translateRange({ startLine: 2, endLine: 2 });
    });

    expect(result?.requestedSegments).toBe(0);
    expect(runMock).not.toHaveBeenCalled();
    rendered.unmount();
    view.destroy();
  });

  it('运行中并发调用 translateRange 返回 null 且 isRunning 为 true', async () => {
    const doc = '// some prose here\nconst a = 1;\n';
    let releaseTurn: ((value: string) => void) | null = null;
    runMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          releaseTurn = resolve;
        }),
    );
    const { view, rendered } = setup(doc);
    const controller = commentTranslationControllerFor(view)!;

    let firstPromise: Promise<unknown> | undefined;
    act(() => {
      firstPromise = controller.translateRange({ startLine: 1, endLine: 1 });
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(runMock).toHaveBeenCalled();
    expect(controller.isRunning()).toBe(true);

    let second: Awaited<ReturnType<typeof controller.translateRange>> | undefined;
    await act(async () => {
      second = await controller.translateRange({ startLine: 1, endLine: 1 });
    });
    expect(second).toBeNull();

    await act(async () => {
      releaseTurn?.(JSON.stringify(['译:some prose here']));
      await firstPromise;
    });
    expect(controller.isRunning()).toBe(false);
    rendered.unmount();
    view.destroy();
  });

  it('分屏多编辑器：控制器按 EditorView 区分，注销只影响自身', () => {
    const a = setup('// prose a\nconst a = 1;\n');
    const b = setup('// prose b\nconst b = 2;\n');
    const controllerA = commentTranslationControllerFor(a.view);
    const controllerB = commentTranslationControllerFor(b.view);

    expect(controllerA).toBeDefined();
    expect(controllerB).toBeDefined();
    expect(controllerA).not.toBe(controllerB);

    a.rendered.unmount();
    expect(commentTranslationControllerFor(a.view)).toBeUndefined();
    expect(commentTranslationControllerFor(b.view)).toBe(controllerB);

    b.rendered.unmount();
    a.view.destroy();
    b.view.destroy();
  });
});

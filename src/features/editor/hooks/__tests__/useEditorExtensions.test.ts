import { setDiagnostics } from '@codemirror/lint';
import { EditorState, StateEffect, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { lspDiagnosticsProjection } from '@/features/lsp';
import { flushMicrotasks } from '@/testing/async';

import { useEditorExtensions } from '../useEditorExtensions';

/**
 * 装配层契约：`useEditorExtensions` 产出的 extensions 就是
 * `@uiw/react-codemirror` 的 `extensions` prop。
 *
 * 为何单独钉住这一层：投影模块自身的单测（`lspDiagnosticsProjection.test.ts`）直接构造
 * EditorView，**不经过真实装配段**；而 `FileEditor.compose.test.tsx` 为隔离依赖把门面
 * stub 成 `lspDiagnosticsProjection: () => []`。两处夹击之下，「装配段到底有没有把投影
 * 放进扩展列表」无人断言 —— 一旦该行被删/被重排，全部测试依旧全绿，用户侧波浪线
 * 「出现后消失」的回归会静默复现。
 */
/** 命名不带 `use` 前缀：内部只是 renderHook 包装，不是自定义 Hook。 */
function renderAssembledExtensions() {
  return renderHook(() =>
    useEditorExtensions({
      fontFamily: '',
      fontSize: 14,
      langExtension: null,
      saveKeymap: [],
      viewStateExt: [],
      lspClientExt: [],
      lspKeymap: [],
      quickFixExt: [],
      cmdClickExt: [],
      linkHighlightExt: [],
      bpGutterExt: [],
      gitChangeExt: [],
      docSyncExt: [],
      indentUnit: { kind: 'space', width: 2 },
      fileName: 'a.ts',
      handleLnClick: vi.fn(() => false),
    }),
  );
}

describe('useEditorExtensions — 诊断投影装配契约', () => {
  const views: EditorView[] = [];

  afterEach(() => {
    for (const view of views.splice(0)) view.destroy();
  });

  it('扩展列表包含诊断投影（模块级单例，不引入配置抖动）', () => {
    const { result } = renderAssembledExtensions();

    // 引用相等：投影是模块级单例，重复装配不会产生新的扩展身份。
    expect(result.current.extensions).toContain(lspDiagnosticsProjection());
  });

  it('真实装配段下配置重建后波浪线自愈（端到端回归）', async () => {
    const { result } = renderAssembledExtensions();
    const extensions = result.current.extensions as Extension[];

    const view = new EditorView({
      state: EditorState.create({ doc: 'const value = fmt.Println(1);', extensions }),
      parent: document.body,
    });
    views.push(view);

    view.dispatch(
      setDiagnostics(view.state, [
        { from: 14, to: 17, severity: 'error', message: 'undefined: fmt' },
      ]),
    );
    expect(view.dom.querySelector('.cm-lintRange-error')).not.toBeNull();

    // 模拟 @uiw/react-codemirror 在 extensions 身份变化时的 reconfigure
    view.dispatch({ effects: StateEffect.reconfigure.of([...extensions]) });
    await flushMicrotasks();

    expect(view.dom.querySelector('.cm-lintRange-error')).not.toBeNull();
  });
});

describe('行操作键位护栏（C3）', () => {
  it('Alt+↑↓ 移动行、Shift+Alt+↑↓ 复制行、Shift+Mod+K 删除行仍在装配后的 keymap 中', async () => {
    const { EditorState } = await import('@codemirror/state');
    const { keymap } = await import('@codemirror/view');
    const { copyLineUp, deleteLine, moveLineUp, moveLineDown, copyLineDown } =
      await import('@codemirror/commands');

    const { result } = renderAssembledExtensions();
    const state = EditorState.create({ extensions: result.current.extensions as never });
    const bindings = state.facet(keymap).flat().flat() as Array<{
      key?: string;
      run?: unknown;
      shift?: unknown;
    }>;

    const runOf = (key: string) => bindings.find((b) => b.key === key)?.run;

    expect(runOf('Alt-ArrowUp')).toBe(moveLineUp);
    expect(runOf('Alt-ArrowDown')).toBe(moveLineDown);
    expect(runOf('Shift-Alt-ArrowUp')).toBe(copyLineUp);
    expect(runOf('Shift-Alt-ArrowDown')).toBe(copyLineDown);
    expect(runOf('Shift-Mod-k')).toBe(deleteLine);
  });
});

describe('Tab 键优先级（C3）', () => {
  it('补全接受（acceptCompletion）排在插入缩进之前；Shift+Tab 只绑反缩进', async () => {
    const { EditorState } = await import('@codemirror/state');
    const { keymap } = await import('@codemirror/view');
    const { acceptCompletion } = await import('@codemirror/autocomplete');
    const { indentLess } = await import('@codemirror/commands');

    const { result } = renderAssembledExtensions();
    const state = EditorState.create({ extensions: result.current.extensions as never });
    const bindings = state.facet(keymap).flat().flat() as Array<{
      key?: string;
      run?: unknown;
      shift?: unknown;
    }>;

    const tabBindings = bindings.filter((b) => b.key === 'Tab');
    expect(tabBindings[0]?.run).toBe(acceptCompletion);
    // Shift+Tab 绑定在同一 keymap 条目上（binding.shift 字段）
    expect(tabBindings.some((b) => b.run !== acceptCompletion && b.shift === indentLess)).toBe(
      true,
    );
  });
});

describe('回车缩进装配（C4）', () => {
  it('Enter 绑定排在 defaultKeymap 之前（语法优先 + 结构兜底）', async () => {
    const { EditorState } = await import('@codemirror/state');
    const { keymap } = await import('@codemirror/view');
    const { insertNewlineAndIndent } = await import('@codemirror/commands');
    const { insertNewlineWithStructuralIndent } =
      await import('@/features/editor/indent/enterIndent');

    const { result } = renderAssembledExtensions();
    const state = EditorState.create({ extensions: result.current.extensions as never });
    const bindings = state.facet(keymap).flat().flat() as Array<{ key?: string; run?: unknown }>;

    const enterRuns = bindings.filter((b) => b.key === 'Enter').map((b) => b.run);
    // 补全 keymap 是 Prec.highest（acceptCompletion 在无弹窗时返回 false），
    // 其后的首个非补全 Enter 必须是结构化换行，且排在 defaultKeymap 之前。
    const customIndex = enterRuns.indexOf(insertNewlineWithStructuralIndent);
    expect(customIndex).toBeGreaterThanOrEqual(0);
    expect(customIndex).toBeLessThan(enterRuns.indexOf(insertNewlineAndIndent));
  });
});

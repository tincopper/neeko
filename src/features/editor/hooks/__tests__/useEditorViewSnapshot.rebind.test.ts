/**
 * 文件 Rename（稳定 tab id 不变、`filePath` 变）后的编辑器视图**资源身份重绑**。
 *
 * 契约（任务 `12-14-opened-file-rename-tab-identity` 第 4 批）：
 * `absFilePath` 变化**不是**视图卸载 —— 同一个 `EditorView` 必须从旧 `FileRef` 身份
 * 迁到新身份；不得清 `editorViewRef`、不得注销 insert port、不得改写视图快照。
 * 只有真正的 tab 卸载才走「保存快照 + 注销 + 清 ref」。
 *
 * 旧实现把 `absFilePath` 放进卸载兜底 effect 的依赖里 ⇒ Rename 后 cleanup 执行，
 * `editorViewRef.current` 被清成 null 而 `handleCreateEditor` 不会再跑（视图没重挂），
 * 保存 / LSP / 快照全部失效。下面第 1、2 条用例在旧实现上必须红。
 */
import { EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { editorInsertPortId } from '@/features/editor/api/editorInsertPort';
import {
  editorIdentityOfTab,
  getEditorView,
  unregisterEditorView,
} from '@/features/editor/api/editorViews';
import type { BreakpointEntry } from '@/features/runner/types';
import { portsOf, unregisterInsertPort } from '@/shared/inputs/insertPorts';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { FileTab } from '@/shared/types';
import { __resetForTest, getViewSnapshot, setViewSnapshot } from '@/shared/utils/editorViewState';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { stubLayout } from '@/testing/layout';

import { useEditorViewSnapshot } from '../useEditorViewSnapshot';

const KEY = 'p1';
const TAB_ID = 'tab-a';
const PROJECT_ROOT = '/proj';
const OLD_PATH = '/proj/a.ts';
const NEW_PATH = '/proj/b.ts';

// 身份由 `editorIdentityOfTab` 推导（需要项目根在 store 里）—— 只能在 beforeEach 里算，
// 模块加载时 `useProjectStore` 还没有项目。
let OLD_IDENTITY: string | null = null;
let NEW_IDENTITY: string | null = null;

function fileTab(path: string): FileTab {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return {
    id: TAB_ID,
    workspace: WorkspaceSession.of('p1', null),
    filePath: path,
    fileName: name,
    content: { content: '', is_binary: false, size: 0 },
    isDirty: false,
    savedContent: '',
    contentRevision: 0,
  };
}

interface Harness {
  view: EditorView;
  editorViewRef: { current: EditorView | null };
  hook: ReturnType<
    typeof renderHook<ReturnType<typeof useEditorViewSnapshot>, { absFilePath: string }>
  >;
}

function renderSnapshot(initialPath: string): Harness {
  const view = new EditorView({ state: EditorState.create({ doc: 'const a = 1;\n' }) });
  document.body.appendChild(view.dom);
  const editorViewRef: { current: EditorView | null } = { current: null };
  const lastSyncedBpKeyRef = { current: '' };
  // 生产侧 `bpSyncEffect` 是「entries → StateEffect」的函数（`useBreakpointGutter` 产出）。
  const bpSyncType = StateEffect.define<readonly BreakpointEntry[]>();
  const bpSyncEffect = (entries: readonly BreakpointEntry[]) => bpSyncType.of(entries);
  // 写快照现要求「有布局盒 + 恢复完成（done）」；jsdom 无布局，造布局盒让写入成立。
  stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });

  const hook = renderHook(
    ({ absFilePath }: { absFilePath: string }) =>
      useEditorViewSnapshot({
        tabKey: KEY,
        tabId: TAB_ID,
        tab: fileTab(absFilePath),
        absFilePath,
        bpSyncEffect,
        lastSyncedBpKeyRef,
        setSelectionLines: () => {},
        setToolbarPos: () => {},
        editorViewRef,
        setEditorViewEpoch: () => {},
        consumeOnViewCreate: () => false,
        isActive: true,
      }),
    { initialProps: { absFilePath: initialPath } },
  );

  // CodeMirror 挂载时才创建视图；测试里手动模拟 onCreateEditor。
  act(() => {
    hook.result.current.handleCreateEditor(view);
  });

  return { view, editorViewRef, hook };
}

/** 把注册表清干净（无 reset 出口，按引用计数逐个注销）。 */
function drainIdentity(identity: string | null): void {
  if (!identity) return;
  for (let i = 0; i < 10 && getEditorView(identity); i += 1) unregisterEditorView(identity);
}

beforeEach(() => {
  __resetForTest();
  useProjectStore.setState({ projects: [{ id: 'p1', path: PROJECT_ROOT }] });
  OLD_IDENTITY = editorIdentityOfTab('p1', OLD_PATH);
  NEW_IDENTITY = editorIdentityOfTab('p1', NEW_PATH);
  expect(OLD_IDENTITY).not.toBeNull();
  expect(NEW_IDENTITY).not.toBeNull();
  expect(OLD_IDENTITY).not.toBe(NEW_IDENTITY);
  useEditorStore.setState({
    cursorPosition: null,
    tabs: { [KEY]: { tabs: [] } },
    editorLayout: {},
  });
  drainIdentity(OLD_IDENTITY);
  drainIdentity(NEW_IDENTITY);
  unregisterInsertPort(editorInsertPortId(KEY, TAB_ID));
});

afterEach(() => {
  drainIdentity(OLD_IDENTITY);
  drainIdentity(NEW_IDENTITY);
  unregisterInsertPort(editorInsertPortId(KEY, TAB_ID));
  document.body.innerHTML = '';
});

describe('useEditorViewSnapshot · Rename 后资源身份重绑（不卸载视图）', () => {
  it('Rename 后 editorViewRef 仍是同一个 EditorView 实例（不是 null）', () => {
    const { view, editorViewRef, hook } = renderSnapshot(OLD_PATH);
    expect(editorViewRef.current).toBe(view);

    act(() => {
      hook.rerender({ absFilePath: NEW_PATH });
    });

    expect(editorViewRef.current).toBe(view);
    hook.unmount();
    view.destroy();
  });

  it('Rename 后旧身份注销、新身份指向同一视图（视图不重建）', () => {
    const { view, hook } = renderSnapshot(OLD_PATH);
    expect(getEditorView(OLD_IDENTITY!)).toBe(view);

    act(() => {
      hook.rerender({ absFilePath: NEW_PATH });
    });

    expect(getEditorView(OLD_IDENTITY!)).toBeNull();
    expect(getEditorView(NEW_IDENTITY!)).toBe(view);

    hook.unmount();
    view.destroy();
  });

  it('Rename 后 insert port 仍按 (tabKey, tabId) 可解析', () => {
    const { view, hook } = renderSnapshot(OLD_PATH);
    const portId = editorInsertPortId(KEY, TAB_ID);
    expect(portsOf(KEY, 'code-editor').some((p) => p.id === portId)).toBe(true);

    act(() => {
      hook.rerender({ absFilePath: NEW_PATH });
    });

    expect(portsOf(KEY, 'code-editor').some((p) => p.id === portId)).toBe(true);

    hook.unmount();
    view.destroy();
  });

  it('Rename 不改写视图快照（快照槽位仍是同一 (tabKey, tabId) 的既有内容）', () => {
    const { view, hook } = renderSnapshot(OLD_PATH);
    // 标记一个与当前视图状态不同的快照：Rename 若走了「卸载兜底保存」会覆盖它。
    setViewSnapshot(KEY, TAB_ID, 'editor', {
      scrollTop: 777,
      selection: { ranges: [{ anchor: 3, head: 3 }], main: 0 },
    });

    act(() => {
      hook.rerender({ absFilePath: NEW_PATH });
    });

    expect(getViewSnapshot(KEY, TAB_ID, 'editor')).toEqual({
      scrollTop: 777,
      selection: { ranges: [{ anchor: 3, head: 3 }], main: 0 },
    });

    hook.unmount();
    view.destroy();
  });

  it('真正卸载：按最新身份注销、保存一次快照、清空 ref', () => {
    const { view, editorViewRef, hook } = renderSnapshot(OLD_PATH);

    act(() => {
      hook.rerender({ absFilePath: NEW_PATH });
    });
    act(() => {
      view.dispatch({ selection: { anchor: 4 } });
    });

    act(() => {
      hook.unmount();
    });

    // 旧身份（Rename 时已迁走）与新身份都不得残留。
    expect(getEditorView(OLD_IDENTITY!)).toBeNull();
    expect(getEditorView(NEW_IDENTITY!)).toBeNull();
    expect(editorViewRef.current).toBeNull();
    // 卸载兜底保存：快照反映卸载前的真实视图状态。
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')?.selection?.ranges[0]?.anchor).toBe(4);

    view.destroy();
  });

  it('同一路径重复渲染不产生注销 / 重登记抖动（引用计数不膨胀）', () => {
    const { view, hook } = renderSnapshot(OLD_PATH);

    act(() => {
      hook.rerender({ absFilePath: OLD_PATH });
    });
    act(() => {
      hook.rerender({ absFilePath: OLD_PATH });
    });

    // 只登记过一次：注销一次即应摘除（若计数膨胀则仍能解析到视图）。
    unregisterEditorView(OLD_IDENTITY!);
    expect(getEditorView(OLD_IDENTITY!)).toBeNull();

    hook.unmount();
    view.destroy();
  });
});

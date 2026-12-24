// @vitest-environment node
/**
 * editorViews 注册表（与 aiActionRegistry 同构）：同文件多 tab 共用同一身份时，
 * 卸载必须引用计数 —— 先卸载的 tab 不得摘掉存活页的视图。
 */
import type { EditorView } from '@codemirror/view';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getEditorView,
  notifyEditorViewCreated,
  registerEditorView,
  subscribeEditorViewCreated,
  unregisterEditorView,
} from '../editorViews';

const IDENTITY = 'test-identity';
const viewA = {} as EditorView;
const viewB = {} as EditorView;

describe('editorViews · 同身份多视图引用计数', () => {
  beforeEach(() => {
    unregisterEditorView(IDENTITY);
    unregisterEditorView(IDENTITY);
  });

  it('注册两个同身份视图 → 注销一个仍可解析；注销全部才返回 null', () => {
    registerEditorView(IDENTITY, viewA);
    registerEditorView(IDENTITY, viewB);

    unregisterEditorView(IDENTITY);
    expect(getEditorView(IDENTITY)).not.toBeNull();

    unregisterEditorView(IDENTITY);
    expect(getEditorView(IDENTITY)).toBeNull();
  });

  it('未登记的注销是 no-op', () => {
    expect(() => unregisterEditorView('missing-identity')).not.toThrow();
    expect(getEditorView('missing-identity')).toBeNull();
  });
});

describe('editorViews · 视图创建通知（生命周期事件，不是资源镜像）', () => {
  it('通知所有订阅者同一视图；单个退订不影响其他订阅者', () => {
    const receivedA: EditorView[] = [];
    const receivedB: EditorView[] = [];
    const offA = subscribeEditorViewCreated((view) => receivedA.push(view));
    const offB = subscribeEditorViewCreated((view) => receivedB.push(view));

    notifyEditorViewCreated(viewA);
    expect(receivedA).toEqual([viewA]);
    expect(receivedB).toEqual([viewA]);

    offA();
    notifyEditorViewCreated(viewB);
    expect(receivedA).toEqual([viewA]);
    expect(receivedB).toEqual([viewA, viewB]);

    offB();
    notifyEditorViewCreated(viewA);
    expect(receivedB).toEqual([viewA, viewB]);
  });

  it('通知不改变注册表状态（不是注册/注销）', () => {
    notifyEditorViewCreated(viewA);
    expect(getEditorView('notify-only')).toBeNull();
  });
});

// @vitest-environment node
import type { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

import {
  commentTranslationControllerFor,
  registerCommentTranslationController,
  type CommentTranslationController,
} from '../commentTranslationControllerRegistry';

function makeView(): EditorView {
  return { id: Math.random() } as unknown as EditorView;
}

function makeController(overrides: Partial<CommentTranslationController> = {}) {
  return {
    supported: true,
    isRunning: () => false,
    translateRange: vi.fn(async () => null),
    ...overrides,
  } satisfies CommentTranslationController;
}

describe('commentTranslationControllerRegistry', () => {
  it('按 view 匹配已注册控制器', () => {
    const view = makeView();
    const controller = makeController();
    const target = { current: view };
    const dispose = registerCommentTranslationController(target, controller);

    expect(commentTranslationControllerFor(view)).toBe(controller);
    expect(commentTranslationControllerFor(makeView())).toBeUndefined();
    dispose();
  });

  it('分屏多编辑器互不串：各自只命中自己的控制器', () => {
    const viewA = makeView();
    const viewB = makeView();
    const controllerA = makeController();
    const controllerB = makeController();
    const disposeA = registerCommentTranslationController({ current: viewA }, controllerA);
    const disposeB = registerCommentTranslationController({ current: viewB }, controllerB);

    expect(commentTranslationControllerFor(viewA)).toBe(controllerA);
    expect(commentTranslationControllerFor(viewB)).toBe(controllerB);
    disposeA();
    disposeB();
  });

  it('注销后不再命中', () => {
    const view = makeView();
    const dispose = registerCommentTranslationController({ current: view }, makeController());
    dispose();

    expect(commentTranslationControllerFor(view)).toBeUndefined();
  });

  it('晚绑定：注册时 view 为 null，之后视图出现仍可命中（引用对象而非视图）', () => {
    const target: { current: EditorView | null } = { current: null };
    const controller = makeController();
    const dispose = registerCommentTranslationController(target, controller);

    expect(commentTranslationControllerFor(null as unknown as EditorView)).toBeUndefined();
    const view = makeView();
    target.current = view;

    expect(commentTranslationControllerFor(view)).toBe(controller);
    dispose();
  });

  it('重复注册取最后一次（每次提交重注册时 cleanup 旧项）', () => {
    const view = makeView();
    const target = { current: view };
    const first = makeController();
    const second = makeController();
    const disposeFirst = registerCommentTranslationController(target, first);
    const disposeSecond = registerCommentTranslationController(target, second);

    expect(commentTranslationControllerFor(view)).toBe(second);
    disposeFirst();
    expect(commentTranslationControllerFor(view)).toBe(second);
    disposeSecond();
  });
});

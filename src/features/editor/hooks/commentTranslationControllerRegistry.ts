/**
 * 选区翻译 → 注释翻译控制器的**模块级注册表**（单一翻译状态机）。
 *
 * 头部按钮与选区工具条必须共享同一个 `useCommentTranslateActions` 实例：配置 / 目标语言 /
 * running / entries 都只有一份。选区工具条在 `FileEditorView` 里，拿不到头部组件内的 hook
 * 闭包；把回调塞进 `extensions` 会触发 reconfigure（禁止模式 10），所以沿用
 * `commentRetryBridge` 的模式：注册表按 **EditorView 引用** 匹配，分屏多编辑器互不串。
 *
 * 存的是 `{current}` 引用而不是视图本身：视图由子组件的 ref 回调创建，挂载时还是 `null`；
 * 视图出现不保证触发重渲染（祖先被 `React.memo` 挡住时 props 全稳定）。命中时才读 `current`。
 */
import type { EditorView } from '@codemirror/view';

import type { LineRange } from '../comment/commentTypes';
import type { CommentTranslationResult } from '../comment/useCommentTranslation';

/** 选区工具条可消费的注释翻译控制器端口。 */
export interface CommentTranslationController {
  supported: boolean;
  isRunning: () => boolean;
  translateRange: (range: LineRange) => Promise<CommentTranslationResult | null>;
}

/** 「持有一个 `EditorView` 的引用」而**不是**视图本身 —— 注册时视图可能还不存在。 */
interface ControllerTargetRef {
  readonly current: EditorView | null;
}

interface ControllerRegistration {
  target: ControllerTargetRef;
  controller: CommentTranslationController;
}

const registrations = new Set<ControllerRegistration>();

/** 注册控制器，返回注销函数（在 hook 的 effect cleanup 里调）。 */
export function registerCommentTranslationController(
  target: ControllerTargetRef,
  controller: CommentTranslationController,
): () => void {
  const registration: ControllerRegistration = { target, controller };
  registrations.add(registration);
  return () => {
    registrations.delete(registration);
  };
}

/** 找到与当前编辑器视图匹配的控制器（分屏时按引用匹配，不串窗格）。 */
export function commentTranslationControllerFor(
  view: EditorView | null,
): CommentTranslationController | undefined {
  if (view === null) return undefined;
  let match: CommentTranslationController | undefined;
  for (const registration of registrations) {
    if (registration.target.current === view) match = registration.controller;
  }
  return match;
}

/**
 * 编辑器选中 AI 的快捷键（PRD R2 / D2）。
 *
 * `Mod` 由 CodeMirror 归一：macOS = ⌘，其余平台 = Ctrl。
 *
 * 为什么走 ref 而不是把回调塞进 `useEditorExtensions` 的依赖：那棵 memo 是
 * 「配置纯净」的 —— 依赖变化会 `reconfigure` 整个扩展世界。快捷键处理器随
 * `selectionLines` 每次变化，若直接进依赖就会在每次选区变动时重建扩展。
 * ref 的身份恒定，处理器在 effect 里更新（`FileEditor` 内）。
 */
export const ASK_AI_KEY = 'Mod-k';

export interface AskSelectionHandlerRef {
  current: () => boolean;
}

/**
 * 绑定对象本体。返回一个普通对象（不是 Extension）以便单测直接断言：
 * **空选区必须返回 `false`**，否则 CodeMirror 会把 ⌘K 吞掉，用户失去默认行为。
 */
export function askSelectionKeyBinding(ref: AskSelectionHandlerRef): {
  key: string;
  run: () => boolean;
} {
  return {
    key: ASK_AI_KEY,
    run: () => ref.current(),
  };
}

/** 模块级兜底处理器：没有注入时永远不拦截。 */
export const NO_ASK_SELECTION: AskSelectionHandlerRef = { current: () => false };

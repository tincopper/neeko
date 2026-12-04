import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, crosshairCursor, rectangularSelection } from '@codemirror/view';

/**
 * 多光标 / 列选择（C3），键位对齐 VSCode：
 * - `Alt/Option + 点击` 加光标 —— 刻意**不用** ⌘+点击：那个已被「跳定义」占用
 *   （`useCmdClickGoToDefinition`），CM 默认的 macOS ⌘ 加光标会与它冲突；
 * - `Alt/Option + 拖动` 矩形选择（十字光标提示正在列选）；
 * - `Mod+D` 选中下一个相同词由 `searchKeymap` 的 `selectNextOccurrence` 提供，
 *   不在这里重复绑定。
 *
 * 与 `mouseClickGuard()`（`EditorView.mouseSelectionStyle`）共存：矩形选择的
 * `eventFilter` 只认 Alt，普通点击/拖动仍走 guard 的滚动修复。装配时本扩展必须排在
 * guard **之前**（同一 facet 先注册者优先），见 `useEditorExtensions`。
 */
export function multiCursorExtension(): Extension {
  return [
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((event) => event.altKey),
    rectangularSelection({ eventFilter: (event) => event.altKey }),
    crosshairCursor(),
  ];
}

/**
 * 候选列表的目标行预览读取器：**只读已打开**的编辑器文档。
 *
 * 为什么抽成共享模块：同一条层级结果的展示有两个入口 —— 键位（`useLspHierarchyNavigation`）
 * 与 gutter lens / 状态栏提示（`useHierarchyLens`）。各写一份的后果是「一个入口的候选列表
 * 有行文本、另一个只有 `文件:行`」，而两处都实现成了「读视图」，看不出谁缺了 `previewOf`。
 *
 * 语义层（`lsp/hierarchy/relations.ts`）只接受注入的读取器，不读盘：未打开的 tab 返回
 * `null`（候选列表退化为 `文件:行`），为列表去读盘会把展示变成 I/O 路径。
 */
import { resolveEditorViewFromUri } from '../api/editorViews';

/**
 * `uri + line`（0-based）→ 目标行文本；未打开的文档 / 越界 → `null`。
 *
 * **必须是稳定引用**（模块级函数）：它会进入查询回调的依赖，不稳定的引用会让键位扩展
 * 每次渲染重建（见 `useLspImplementation` 的参数注释）。
 */
export function previewOfOpenDocument(uri: string, line: number): string | null {
  const view = resolveEditorViewFromUri(uri);
  if (!view) return null;
  const doc = view.state.doc;
  if (line < 0 || line >= doc.lines) return null;
  return doc.line(line + 1).text;
}

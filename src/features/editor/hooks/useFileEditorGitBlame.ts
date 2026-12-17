/**
 * 文件编辑器 × 行尾 Git blame 的组合缝：把「何时该有归属注释」的门控与传输 hook 合成一处。
 *
 * 为什么门控不放进 `useGitBlameEditor`：那是**产品规则**，不是数据职责 —— blame 行号是
 * **磁盘已提交文件**的行号，未保存编辑（`isDirty`）或外部修改待决（`externallyModified`）
 * 时 CodeMirror 缓冲区行号会与之错位，隐藏比贴错行诚实。规则住这里，传输 hook 只执行
 * `enabled`。
 *
 * **不要用 `previewMode === 'source'` 当判据**（2026-12-13 实测踩中）：`useFileEditorState`
 * 的 `previewMode` 是「记住的偏好」，默认 `'preview'`（只有 JSON 默认 `'source'`）；
 * 代码文件是否真的渲染预览由 `isMd/isHtml/isSvg/isJson` 再判一次。用偏好当「当前是不是
 * 源码视图」，会让**所有普通代码文件的 blame 永远不启用**。预览 / 译文模式下 CodeMirror
 * 本就没有挂载（`editorViewRef.current === null`），`useGitBlameEditor` 的 effect 天然
 * 不拉取，无需在这里再判一次。
 *
 * 为什么单独一个文件：`FileEditor` 是组合根，受 300 行结构红线约束；把「规则 + 接线」
 * 抽出来既守住红线，也让这条规则只有一个落点。
 */
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useGitBlameEditor } from './useGitBlameEditor';

interface UseFileEditorGitBlameParams {
  projectId: ProjectId | null;
  filePath: string;
  projectRoot?: string | null;
  /** store 的脏标记（唯一脏事实源：不在这里另算「内容是否变化」）。 */
  isDirty: boolean;
  worktreePath?: string | null;
  /** 编辑器可显示源码（只读 / 二进制 / 超大已由调用方折算）。 */
  canEdit: boolean;
  externallyModified: boolean;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  editorViewEpoch: number;
  /** 本 tab 是否活动（隐藏 tab 不拉取 blame，T3）。 */
  isActive?: boolean;
}

/** 行尾 blame 扩展（仅当前行）；任一前提不成立时返回 `[]`（完全卸载）。 */
export function useFileEditorGitBlame({
  projectId,
  filePath,
  projectRoot,
  isDirty,
  worktreePath,
  canEdit,
  externallyModified,
  editorViewRef,
  editorViewEpoch,
  isActive = true,
}: UseFileEditorGitBlameParams): Extension[] {
  return useGitBlameEditor({
    enabled: canEdit && !isDirty && !externallyModified,
    projectId,
    filePath,
    projectRoot,
    worktreePath,
    editorViewRef,
    editorViewEpoch,
    isActive,
  });
}

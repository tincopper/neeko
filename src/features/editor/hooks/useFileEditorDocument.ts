import type { EditorView } from '@codemirror/view';
import { useEffect, type RefObject } from 'react';

import { INDENT_COMPARTMENT, indentConfigOf } from '@/features/editor/indent/indentExtension';
import type { FileTab } from '@/shared/types';

import { useEditorDocSync } from './useEditorDocSync';
import { useEditorIndent } from './useEditorIndent';

interface Params {
  tab: FileTab;
  tabKey: string;
  tabId: string;
  editorViewRef: RefObject<EditorView | null>;
  viewEpoch: number;
}

/**
 * 文件编辑器的文档装配：
 * - C2：非受控文档同步（回写 / 脏翻转 / 外部写入推入）；
 * - C3：缩进单位（检测 + 语言兜底）与 compartment 局部重配。
 *
 * 抽出的目的是让 `FileEditor` 只做组合，不展开这些参数（组件体积护栏）。
 */
export function useFileEditorDocument({ tab, tabKey, tabId, editorViewRef, viewEpoch }: Params) {
  const indentUnit = useEditorIndent(tab.filePath, tab.content.content);

  // 单位变化 / 视图重建 → 只重配缩进段，不重建整个扩展世界（lint 等惰性扩展不丢）。
  // 视图创建时的初始单位已由 `useEditorExtensions` 装好，这里重复一次代价可忽略。
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view) return;
    view.dispatch({ effects: INDENT_COMPARTMENT.reconfigure(indentConfigOf(indentUnit)) });
  }, [indentUnit, viewEpoch, editorViewRef]);

  const docSync = useEditorDocSync({
    tabKey,
    tabId,
    editorViewRef,
    viewEpoch,
    contentRevision: tab.contentRevision,
    snapshot: tab.content.content,
    isDirty: tab.isDirty,
  });

  return { ...docSync, indentUnit };
}

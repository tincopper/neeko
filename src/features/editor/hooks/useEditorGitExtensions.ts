import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useFileEditorGitBlame } from './useFileEditorGitBlame';
import { useGitChangeEditor } from './useGitChangeEditor';

interface UseEditorGitExtensionsParams {
  projectId: ProjectId | null;
  filePath: string;
  projectRoot: string | null;
  worktreePath?: string | null;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  editorViewEpoch: number;
  editorGitChangeHighlight: boolean;
  isDirty: boolean;
  canEdit: boolean;
  externallyModified: boolean;
}

/**
 * 两个 Git 扩展（变更高亮 / 行尾 blame）的共同目标（项目 / 文件 / worktree / 视图）：
 * 唯一构造点，差异只在各自门控。
 */
export function useEditorGitExtensions({
  projectId,
  filePath,
  projectRoot,
  worktreePath,
  editorViewRef,
  editorViewEpoch,
  editorGitChangeHighlight,
  isDirty,
  canEdit,
  externallyModified,
}: UseEditorGitExtensionsParams): { gitChangeExt: Extension[]; gitBlameExt: Extension[] } {
  const gitTarget = {
    projectId,
    filePath,
    projectRoot,
    worktreePath,
    editorViewRef,
    editorViewEpoch,
  };
  const gitChangeExt = useGitChangeEditor({ enabled: editorGitChangeHighlight, ...gitTarget });
  const gitBlameExt = useFileEditorGitBlame({
    ...gitTarget,
    isDirty,
    canEdit,
    externallyModified,
  });
  return { gitChangeExt, gitBlameExt };
}

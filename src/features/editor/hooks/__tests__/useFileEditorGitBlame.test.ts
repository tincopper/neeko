/**
 * `useFileEditorGitBlame` 的门控契约（产品规则，不是数据职责）。
 *
 * 这里断言的是**合成后的 `enabled`**：任一前提不成立都必须为 false。判据错一处的后果
 * 不是视觉瑕疵 —— 未保存编辑时 blame 行号与缓冲区错位，会把作者贴到别的代码行上。
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useFileEditorGitBlame } from '../useFileEditorGitBlame';

const mocks = vi.hoisted(() => ({
  /** 传给传输 hook 的入参（本用例只关心 `enabled` 与身份透传）。 */
  params: null as Record<string, unknown> | null,
}));

vi.mock('../useGitBlameEditor', () => ({
  useGitBlameEditor: (params: Record<string, unknown>) => {
    mocks.params = params;
    return [];
  },
}));

const BASE = {
  projectId: 'p1',
  filePath: 'src/a.ts',
  projectRoot: '/repo',
  worktreePath: null,
  isDirty: false,
  canEdit: true,
  externallyModified: false,
  editorViewRef: { current: null },
  editorViewEpoch: 1,
};

function enabledOf(overrides: Partial<typeof BASE> = {}): boolean {
  renderHook(() => useFileEditorGitBlame({ ...BASE, ...overrides }) as never);
  return mocks.params?.enabled === true;
}

describe('useFileEditorGitBlame', () => {
  beforeEach(() => {
    mocks.params = null;
  });

  it('should_enable_blame_for_a_clean_source_view', () => {
    expect(enabledOf()).toBe(true);
  });

  it.each([
    ['dirty buffer', { isDirty: true }],
    ['externally modified file', { externallyModified: true }],
    ['non-source editor (binary / oversized / readonly)', { canEdit: false }],
  ])('should_disable_blame_when_%s', (_label, overrides) => {
    expect(enabledOf(overrides)).toBe(false);
  });

  it('should_not_consult_the_remembered_preview_preference', () => {
    // 回归（2026-12-13）：`previewMode` 是「记住的偏好」，代码文件默认就是 'preview'，
    // 用它当「当前是否源码视图」会让所有普通代码文件永远不显示 blame。
    // 预览 / 译文下 CodeMirror 未挂载，视图为空天然不拉取 —— 不需要额外判据。
    expect(enabledOf()).toBe(true);
  });

  it('should_pass_the_workspace_target_through_unchanged', () => {
    enabledOf();
    expect(mocks.params).toEqual(
      expect.objectContaining({
        projectId: 'p1',
        filePath: 'src/a.ts',
        projectRoot: '/repo',
        worktreePath: null,
        editorViewEpoch: 1,
      }),
    );
  });
});

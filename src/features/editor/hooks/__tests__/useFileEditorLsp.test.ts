/**
 * `useFileEditorLsp` 的装配契约。
 *
 * 为什么单独建文件：`getLanguageId`（`useFileEditorLsp.ts` 的内联回调）只在**执行代码动作**时
 * 才被调用，而组合冒烟测试（`FileEditor.compose.test.tsx`）刻意把 `lspQuickFix` stub 成空数组
 * （它只验证接线），于是这条路径在全量覆盖率里恒为未覆盖 —— 而 vitest.config 把该文件钉在 100%。
 * 这里补的就是那一处判据：uri 就绪 ⇒ 返回语言 id；uri 缺失 ⇒ 返回 null（扩展入口拿 null 会安静返回）。
 *
 * 层级 lens 的装配与投影归属**不在本 hook**（已上移到组合根 / `useHierarchyActivation`），
 * 这里只钉「交出导航能力」这条契约。
 *
 * Mock 边界：只替换被装配的 hook 与外部功能，`useFileEditorLsp` 本体保持真实。
 */
import type { EditorView } from '@codemirror/view';
import { renderHook } from '@testing-library/react';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileTab } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { useFileEditorLsp } from '../useFileEditorLsp';

const mocks = vi.hoisted(() => ({
  lspQuickFix: vi.fn(),
  useLspClient: vi.fn(),
  useLspNavigation: vi.fn(),
  navigateToLocation: vi.fn(),
  cmdHeld: false,
}));

vi.mock('@/features/lsp', () => ({
  useCmdHeld: () => mocks.cmdHeld,
  lspQuickFix: mocks.lspQuickFix,
  fromFileUri: (uri: string) => uri.replace('file://', ''),
  getLspLanguageId: (path: string) => (path.endsWith('.go') ? 'go' : null),
}));

vi.mock('../useLspClient', () => ({ useLspClient: mocks.useLspClient }));
vi.mock('../useLspNavigation', () => ({ useLspNavigation: mocks.useLspNavigation }));
vi.mock('../useJdtLinkNavigation', () => ({
  useJdtLinkNavigation: () => ({ onOpenJdtLink: vi.fn(), bind: () => vi.fn() }),
}));

const TAB = {
  filePath: '/repo/main.go',
  workspace: WorkspaceSession.of('p1', null),
} as unknown as FileTab;
const EDITOR_VIEW_REF = { current: null } as React.MutableRefObject<EditorView | null>;
const LANGUAGE_REF = { current: 'go' } as React.MutableRefObject<string | null>;

function renderWith(fileUri: string | null) {
  mocks.useLspClient.mockReturnValue({
    fileUri,
    // 渲染期语言 id：层级 lens 的装配门控要它（ref 只给晚绑定回调）。
    lspLanguageId: 'go',
    lspLanguageIdRef: LANGUAGE_REF,
    lspClientExt: ['client-ext'],
    linkHighlightExt: ['link-ext'],
  });
  return renderHook(() =>
    useFileEditorLsp({
      tab: TAB,
      tabKey: 'tab-1',
      projectPath: '/repo',
      editorViewRef: EDITOR_VIEW_REF,
    }),
  );
}

beforeEach(() => {
  mocks.lspQuickFix.mockReset().mockReturnValue(['quickfix-ext']);
  mocks.useLspNavigation.mockReset().mockReturnValue({
    lspKeymap: ['keymap'],
    cmdClickExt: ['cmd-ext'],
    navigateToLocation: mocks.navigateToLocation,
  });
});

describe('useFileEditorLsp 的 quickfix 装配', () => {
  it('uri 就绪时，getLanguageId 由该 uri 推导出语言 id', () => {
    renderWith('file:///repo/main.go');

    const options = mocks.lspQuickFix.mock.calls[0][0];
    expect(options.uri).toBe('file:///repo/main.go');
    expect(options.getLanguageId()).toBe('go');
  });

  it('uri 未就绪时，getLanguageId 返回 null（三条入口安静返回）', () => {
    renderWith(null);

    const options = mocks.lspQuickFix.mock.calls[0][0];
    expect(options.uri).toBeNull();
    expect(options.getLanguageId()).toBeNull();
  });

  it('把装配结果原样透出（client / keymap / quickfix / 交互态样式）', () => {
    const { result } = renderWith('file:///repo/main.go');

    expect(result.current.lspClientExt).toEqual(['client-ext']);
    expect(result.current.linkHighlightExt).toEqual(['link-ext']);
    expect(result.current.lspKeymap).toEqual(['keymap']);
    expect(result.current.cmdClickExt).toEqual(['cmd-ext']);
    expect(result.current.quickFixExt).toEqual(['quickfix-ext']);
    expect(result.current.cmClassName).toBe('h-full overflow-hidden');
  });
});

describe('useFileEditorLsp 交出的导航能力（层级 lens 在组合根消费）', () => {
  it('fileUri / languageId / lspLanguageIdRef / navigateToLocation 原样透出', () => {
    const { result } = renderWith('file:///repo/main.go');

    expect(result.current.fileUri).toBe('file:///repo/main.go');
    expect(result.current.languageId).toBe('go');
    expect(result.current.lspLanguageIdRef).toBe(LANGUAGE_REF);
    expect(result.current.navigateToLocation).toBe(mocks.navigateToLocation);
  });

  it('uri 未就绪 → fileUri 归一为 null（不是空串 / undefined）', () => {
    const { result } = renderWith(null);
    expect(result.current.fileUri).toBeNull();
  });
});

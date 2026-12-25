import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  acquire: vi.fn(() => ({ extension: [], release: vi.fn() })),
  withJdtLinkHandler: vi.fn((ext: unknown) => ext),
  linkHighlight: vi.fn(() => []),
  claim: vi.fn(),
  release: vi.fn(),
}));

vi.mock('@/features/lsp', () => ({
  acquireLspPlugin: h.acquire,
  withJdtLinkHandler: h.withJdtLinkHandler,
  useLspLinkHighlightExtension: h.linkHighlight,
}));

vi.mock('@/features/lsp/api/documentOwnership', () => ({
  claimDocumentOwnership: h.claim,
  releaseDocumentOwnership: h.release,
}));

vi.mock('@/features/lsp/api/languageMap', () => ({
  getLspLanguageId: () => 'java',
  resolveLspLanguageId: async () => null,
  toFileUri: (_base: string, p: string) => `file://${p}`,
}));

import { flushMicrotasks } from '@/testing/async';

import { useLspClient } from '../useLspClient';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useLspClient — LSP 文档 URI 门控', () => {
  it('rawless jdt:/ 展示身份：不 acquire client / 不 claim / 不建 link probe', async () => {
    const { result } = renderHook(() =>
      useLspClient({
        projectPath: '/repo',
        filePath: 'jdt:/java.base/java/lang/String.java',
      }),
    );

    expect(result.current.fileUri).toBe('');
    await act(async () => {
      await flushMicrotasks();
    });
    // 语言 id 解析完成（异步收紧）后仍不得建立 client
    expect(result.current.lspLanguageId).toBe('java');
    expect(h.acquire).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.linkHighlight).toHaveBeenCalledWith('/repo', null, '');
  });

  it('原始 jdt:// uri：原样作为文档 uri 并 acquire / claim', async () => {
    const virtualUri = 'jdt://contents/java.base/java.lang/String.class?=q';
    const { result } = renderHook(() =>
      useLspClient({
        projectPath: '/repo',
        filePath: 'jdt:/java.base/java/lang/String.java',
        virtualUri,
      }),
    );

    expect(result.current.fileUri).toBe(virtualUri);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(h.acquire).toHaveBeenCalledWith('/repo', 'java', virtualUri);
    expect(h.claim).toHaveBeenCalledWith('/repo', 'java', virtualUri);
    expect(h.linkHighlight).toHaveBeenCalledWith('/repo', 'java', virtualUri);
  });

  it('普通文件：file:// 文档 uri（语义不变）', () => {
    const { result } = renderHook(() =>
      useLspClient({ projectPath: '/repo', filePath: '/repo/src/A.java' }),
    );
    expect(result.current.fileUri).toBe('file:///repo/src/A.java');
  });
});

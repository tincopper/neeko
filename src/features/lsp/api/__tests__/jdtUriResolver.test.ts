// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { symbolsMock } = vi.hoisted(() => ({ symbolsMock: vi.fn() }));

vi.mock('../lspApi', () => ({ lspWorkspaceSymbols: symbolsMock }));

import { resolveJdtUriForSource } from '../jdtUriResolver';

const JDK_CACHE = '/home/u/.neeko/java-src-cache/jdk-src-21/java.base/java/lang/String.java';
const MAVEN_CACHE = '/home/u/.neeko/java-src-cache/hutool-core/cn/hutool/core/StrUtil.java';

function symbol(uri: string, name = 'String') {
  return {
    name,
    kind: 5,
    uri,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
  };
}

beforeEach(() => {
  symbolsMock.mockReset();
});

describe('resolveJdtUriForSource — JDK 源码 → 权威 jdt URI', () => {
  it('唯一精确匹配 → 返回该 jdt uri', async () => {
    symbolsMock.mockResolvedValue({
      symbols: [
        symbol('jdt://contents/java.base/java.lang/String.class?=q'),
        symbol('jdt://contents/java.base/java.lang/System.class?=q', 'System'),
      ],
      truncated: false,
    });

    const uri = await resolveJdtUriForSource({
      projectPath: '/repo',
      languageId: 'java',
      sourcePath: JDK_CACHE,
    });

    expect(uri).toBe('jdt://contents/java.base/java.lang/String.class?=q');
    // 查询名来自类名（不含扩展名）
    expect(symbolsMock).toHaveBeenCalledWith('/repo', 'java', 'String');
  });

  it('零匹配 → null（不伪造 URI）', async () => {
    symbolsMock.mockResolvedValue({
      symbols: [symbol('jdt://contents/java.base/java.lang/System.class?=q', 'System')],
      truncated: false,
    });

    const uri = await resolveJdtUriForSource({
      projectPath: '/repo',
      languageId: 'java',
      sourcePath: JDK_CACHE,
    });

    expect(uri).toBeNull();
  });

  it('多义（同 FileRef 的多个 uri）→ null，避免跳到同名类', async () => {
    symbolsMock.mockResolvedValue({
      symbols: [
        symbol('jdt://contents/java.base/java.lang/String.class?a'),
        symbol('jdt://contents/java.base/java.lang/String.class?b'),
      ],
      truncated: false,
    });

    const uri = await resolveJdtUriForSource({
      projectPath: '/repo',
      languageId: 'java',
      sourcePath: JDK_CACHE,
    });

    expect(uri).toBeNull();
  });

  it('非 JDK 缓存（Maven 源码）→ null 且不发起查询', async () => {
    const uri = await resolveJdtUriForSource({
      projectPath: '/repo',
      languageId: 'java',
      sourcePath: MAVEN_CACHE,
    });

    expect(uri).toBeNull();
    expect(symbolsMock).not.toHaveBeenCalled();
  });

  it('查询失败 → null（不阻塞只读打开）', async () => {
    symbolsMock.mockRejectedValue(new Error('lsp down'));

    const uri = await resolveJdtUriForSource({
      projectPath: '/repo',
      languageId: 'java',
      sourcePath: JDK_CACHE,
    });

    expect(uri).toBeNull();
  });
});

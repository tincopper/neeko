// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { resolveLspDocumentUri } from '../lspDocumentUri';

describe('resolveLspDocumentUri — 三态单点', () => {
  it('原始虚拟 uri 优先（定义跳转打开的 JDT tab）', () => {
    expect(
      resolveLspDocumentUri({
        projectPath: '/repo',
        filePath: 'jdt:/java.base/java/lang/String.java',
        virtualUri: 'jdt://contents/java.base/java.lang/String.class?=q',
      }),
    ).toBe('jdt://contents/java.base/java.lang/String.class?=q');
  });

  it('rawless jdt 展示身份 → null（不得拼 file://）', () => {
    expect(
      resolveLspDocumentUri({
        projectPath: '/repo',
        filePath: 'jdt:/java.base/java/lang/String.java',
      }),
    ).toBeNull();
  });

  it('普通文件 → file:// 文档', () => {
    expect(resolveLspDocumentUri({ projectPath: '/repo', filePath: '/repo/src/a.ts' })).toBe(
      'file:///repo/src/a.ts',
    );
  });

  it('缺 projectPath 且非虚拟 → null', () => {
    expect(resolveLspDocumentUri({ filePath: '/repo/src/a.ts' })).toBeNull();
  });
});

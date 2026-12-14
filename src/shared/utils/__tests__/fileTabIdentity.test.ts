// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { createFileTabId, findFileTabByPath, type FileTabPathLike } from '../fileTabIdentity';

/** 最小 file tab 形状（只带身份查找需要的字段）。 */
function fileTab(id: string, filePath: string): FileTabPathLike {
  return { id, data: { kind: 'file', filePath } };
}

describe('createFileTabId — 稳定 tab 实例身份（opaque，不编码路径）', () => {
  it('带 file-tab: 前缀（与路径编码的旧 tab id 可区分）', () => {
    const id = createFileTabId();
    expect(id.startsWith('file-tab:')).toBe(true);
    expect(id.length).toBeGreaterThan('file-tab:'.length);
  });

  it('每次调用唯一（身份不得碰撞）', () => {
    const ids = new Set(Array.from({ length: 500 }, () => createFileTabId()));
    expect(ids.size).toBe(500);
  });

  it('不含路径分隔符：id 不是文件路径的编码', () => {
    const id = createFileTabId();
    expect(id).not.toContain('/');
    expect(id).not.toContain('\\');
  });
});

describe('findFileTabByPath — 按 FileRef 查找已打开 file tab', () => {
  const ROOT = '/repo';

  it('命中同一 FileRef 的不同路径形态（相对 / 绝对 / 反斜杠 / 尾斜杠）', () => {
    const tabs = [fileTab('file-tab:1', '/repo/src/a.ts')];
    expect(findFileTabByPath(tabs, ROOT, '/repo/src/a.ts')?.id).toBe('file-tab:1');
    expect(findFileTabByPath(tabs, ROOT, 'src/a.ts')?.id).toBe('file-tab:1');
    expect(findFileTabByPath(tabs, ROOT, 'src\\a.ts')?.id).toBe('file-tab:1');
    expect(findFileTabByPath(tabs, ROOT, '/repo//src/a.ts')?.id).toBe('file-tab:1');
    // 反向：tab 存相对形态，查询给绝对形态
    const relTabs = [fileTab('file-tab:2', 'src/a.ts')];
    expect(findFileTabByPath(relTabs, ROOT, '/repo/src/a.ts')?.id).toBe('file-tab:2');
  });

  it('跳过非 file tab（即便它带 filePath 字段）', () => {
    const tabs: FileTabPathLike[] = [
      { id: 'diff:1', data: { kind: 'diff', filePath: '/repo/src/a.ts' } },
      { id: 'html:1', data: { kind: 'html-preview', filePath: '/repo/src/a.ts' } },
      fileTab('file-tab:3', '/repo/src/a.ts'),
    ];
    expect(findFileTabByPath(tabs, ROOT, '/repo/src/a.ts')?.id).toBe('file-tab:3');
    expect(findFileTabByPath(tabs.slice(0, 2), ROOT, '/repo/src/a.ts')).toBeUndefined();
  });

  it('未命中 → undefined（相邻前缀 / 别的目录同名文件都不算）', () => {
    const tabs = [fileTab('file-tab:4', '/repo/src/a.ts')];
    expect(findFileTabByPath(tabs, ROOT, '/repo/src/a.tsx')).toBeUndefined();
    expect(findFileTabByPath(tabs, ROOT, '/repo/src/ab/a.ts')).toBeUndefined();
    expect(findFileTabByPath(tabs, ROOT, '/other/src/a.ts')).toBeUndefined();
    expect(findFileTabByPath([], ROOT, '/repo/src/a.ts')).toBeUndefined();
    expect(findFileTabByPath(tabs, ROOT, '')).toBeUndefined();
  });

  it('jdt 身份按 FileRef 命中（不做字符串等值 / 后缀匹配）', () => {
    const tabs = [fileTab('file-tab:5', 'jdt:/java.base/java/lang/System.java')];
    expect(findFileTabByPath(tabs, ROOT, 'jdt:/java.base/java/lang/System.java')?.id).toBe(
      'file-tab:5',
    );
    expect(findFileTabByPath(tabs, ROOT, 'jdt:/java.base/java/lang/List.java')).toBeUndefined();
    // jdt 身份不得与同名 fs 路径混为一谈
    expect(findFileTabByPath(tabs, ROOT, '/repo/System.java')).toBeUndefined();
  });

  it('重复资源（防御性：同 FileRef 两个 tab）返回注册表中的第一个', () => {
    const tabs = [fileTab('file-tab:6', '/repo/src/a.ts'), fileTab('file-tab:7', 'src/a.ts')];
    expect(findFileTabByPath(tabs, ROOT, '/repo/src/a.ts')?.id).toBe('file-tab:6');
  });
});

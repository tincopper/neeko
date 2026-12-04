/**
 * C3：缩进单位只在文件身份 / 打开内容确定，不随回写快照抖动。
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useEditorIndent } from '@/features/editor/hooks/useEditorIndent';

const sp = (n: number) => ' '.repeat(n);

describe('useEditorIndent（C3）', () => {
  it('按打开内容检测文件缩进', () => {
    const text = ['class A {', `${sp(4)}void f() {`, `${sp(8)}int x;`, `${sp(4)}}`, '}'].join('\n');
    const { result } = renderHook(() => useEditorIndent('/a/B.java', text));
    expect(result.current).toEqual({ kind: 'space', width: 4 });
  });

  it('快照后续变化不重算（引用稳定）', () => {
    const initial = ['x', `${sp(2)}a`, `${sp(4)}b`, `${sp(2)}c`].join('\n');
    const { result, rerender } = renderHook(
      ({ snapshot }: { snapshot: string }) => useEditorIndent('/a/a.ts', snapshot),
      { initialProps: { snapshot: initial } },
    );
    const first = result.current;

    rerender({ snapshot: `${initial}\n${sp(4)}edited` });

    expect(result.current).toBe(first);
  });

  it('外部写入（快照变化）⇒ 用新内容重新检测', () => {
    const initial = 'const a = 1;\n';
    const reformatted = ['x', `${sp(4)}a`, `${sp(8)}b`, `${sp(4)}c`].join('\n');
    const { result, rerender } = renderHook(
      ({ snapshot }: { snapshot: string }) => useEditorIndent('/a/a.ts', snapshot),
      { initialProps: { snapshot: initial } },
    );
    expect(result.current).toEqual({ kind: 'space', width: 2 });

    rerender({ snapshot: reformatted });

    expect(result.current).toEqual({ kind: 'space', width: 4 });
  });

  it('文件身份变化 ⇒ 按新文件重新检测', () => {
    const { result, rerender } = renderHook(
      ({ path }: { path: string }) => useEditorIndent(path, ''),
      { initialProps: { path: '/a/a.ts' } },
    );
    expect(result.current).toEqual({ kind: 'space', width: 2 });

    rerender({ path: '/a/B.java' });
    expect(result.current).toEqual({ kind: 'space', width: 4 });
  });

  it('空文件 → 语言兜底', () => {
    const { result } = renderHook(() => useEditorIndent('/a/main.go', ''));
    expect(result.current).toEqual({ kind: 'tab' });
  });
});

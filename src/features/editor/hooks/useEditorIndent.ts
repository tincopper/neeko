import { useMemo } from 'react';

import type { IndentUnit } from '@/features/editor/indent/detectIndent';
import { indentUnitOf } from '@/features/editor/indent/languageIndent';

/**
 * 缩进单位的**稳定引用表**：检测结果只有这 4 种（`nearestCandidate` 归一到 2/4/8，
 * 兜底只产出 2/4/tab）。返回同一引用，`useEditorExtensions` 的 memo 才不会被击穿。
 */
const INDENT_UNITS: Readonly<Record<string, IndentUnit>> = {
  tab: { kind: 'tab' },
  'space:2': { kind: 'space', width: 2 },
  'space:4': { kind: 'space', width: 4 },
  'space:8': { kind: 'space', width: 8 },
};

/**
 * 文件的缩进单位（C3）：检测优先，检测不出用语言兜底。
 *
 * 每次快照变化都会重新检测（只扫前 1000 行，微秒级），但**结果相同就返回同一引用** ——
 * 因此防抖回写不会让 extensions 重建 / compartment 重配，只有真正换了缩进风格才重配。
 * 外部写入（重载 / LSP 改写）也会经快照变化自然重检。
 */
export function useEditorIndent(filePath: string, snapshot: string): IndentUnit {
  const key = useMemo(() => {
    const unit = indentUnitOf(filePath, snapshot);
    return unit.kind === 'tab' ? 'tab' : `space:${unit.width}`;
  }, [filePath, snapshot]);

  return INDENT_UNITS[key] ?? { kind: 'space', width: 2 };
}

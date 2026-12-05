import {
  hierarchyGlyph,
  hierarchyTitle,
  useHierarchyCursorStore,
} from '@/features/editor/store/hierarchyCursorStore';

/**
 * 右簇：光标行的层级关系提示（1.4）。
 *
 * 数据来自 2.1 的 overlay 投影（`useHierarchyCursorStore`）——**零额外请求**，
 * 与 gutter 的 `⤓N` 共用 `hierarchyGlyph` / `hierarchyTitle` 两个纯函数，
 * 因此「提示计数与图标计数不一致」在实现上不可能发生（PRD R5 的验收点）。
 *
 * 无条目 → `return null`（不渲染空壳；status-bar 的可见性由组件自守卫表达）。
 */
export function HierarchyCursorItem() {
  const entry = useHierarchyCursorStore((s) => s.entry);
  const activate = useHierarchyCursorStore((s) => s.activate);

  if (!entry) return null;

  return (
    <button
      type="button"
      className="flex items-center gap-1 hover:text-text-primary cursor-pointer"
      title={hierarchyTitle(entry.role, entry.count)}
      onClick={() => activate?.(entry)}
    >
      {hierarchyGlyph(entry.role, entry.count)}
    </button>
  );
}

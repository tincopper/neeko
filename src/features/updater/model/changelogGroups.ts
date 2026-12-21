import type { Changelog, ChangelogCategory } from '../types';

/** 分组内一条条目（附带来源版本号，UI 据此渲染版本角标）。 */
export interface ChangelogGroupEntry {
  text: string;
  version: string;
}

/** 按类别聚合后的更新内容分组。 */
export interface ChangelogGroup {
  category: ChangelogCategory;
  entries: ChangelogGroupEntry[];
}

/** 类别的固定展示顺序（UI 标题与分组共用）。 */
export const CHANGELOG_CATEGORY_ORDER: readonly ChangelogCategory[] = [
  'feature',
  'improvement',
  'fix',
];

/** 类别 → 分组标题（新增类别时编译器强制补齐）。 */
export const CHANGELOG_CATEGORY_LABELS: Record<ChangelogCategory, string> = {
  feature: 'Features',
  improvement: 'Improvements',
  fix: 'Fixes',
};

/**
 * 把 `(current, latest]` 区间的 changelog 跨版本摊平并按类别分组。
 *
 * - 类别按 `feature → improvement → fix` 固定顺序输出，空类别不产出；
 * - 组内保持输入顺序（后端 `releases` 已按版本倒序，因此即为 `新 → 旧`）；
 * - `null` 入参返回空数组（未加载 / 不可用）。
 */
export function groupChangelog(changelog: Changelog | null): ChangelogGroup[] {
  if (!changelog) return [];
  const buckets: Record<ChangelogCategory, ChangelogGroupEntry[]> = {
    feature: [],
    improvement: [],
    fix: [],
  };
  for (const release of changelog.releases) {
    for (const entry of release.entries) {
      buckets[entry.category].push({ text: entry.text, version: release.version });
    }
  }
  return CHANGELOG_CATEGORY_ORDER.map((category) => ({
    category,
    entries: buckets[category],
  })).filter((group) => group.entries.length > 0);
}

/** 更新卡片的展示格式化（纯函数）。 */

import type { Changelog } from '../types';

const MEGABYTE = 1_000_000;

/** 字节数 → 人类可读（保留 1 位小数，MB 起步）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / MEGABYTE).toFixed(1)} MB`;
}

/** Unix 秒 → 本地日期（`2026-12-03`）；缺失或非法返回 `null`。 */
export function formatReleaseDate(unixSeconds: number | null): string | null {
  if (unixSeconds === null || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

/** 汇总行字段：总版本数 / 已显示版本数 / 最旧与最新展示版本（带 `v` 前缀）。 */
export interface ChangelogRange {
  total: number;
  shown: number;
  from: string | null;
  to: string | null;
}

export function formatChangelogRange(changelog: Changelog | null): ChangelogRange {
  if (!changelog) return { total: 0, shown: 0, from: null, to: null };
  const shown = changelog.releases.length;
  if (shown === 0) {
    return { total: changelog.totalVersions, shown: 0, from: null, to: null };
  }
  const newest = changelog.releases[0].version;
  const oldest = changelog.releases[shown - 1].version;
  return {
    total: changelog.totalVersions,
    shown,
    from: `v${oldest}`,
    to: `v${newest}`,
  };
}

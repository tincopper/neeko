/**
 * 更新域类型（与 `src-tauri/src/updater/types.rs` 的 serde 输出逐字段对齐）。
 *
 * `UpdateStatus` 以后端为唯一权威：前端只做整体替换与渲染，不派生第二份状态（红线 17）。
 */

/** 当前安装形态能否原地升级。 */
export type InstallMode = 'inPlace' | 'manual';

/** 一次检查命中的远端发布信息。 */
export interface ReleaseInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
  pubDateUnix: number | null;
  releaseUrl: string;
}

/** 后端更新状态快照。 */
export type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'upToDate' }
  | { kind: 'unsupported' }
  | { kind: 'available'; release: ReleaseInfo; installMode: InstallMode }
  | { kind: 'downloading'; release: ReleaseInfo; downloaded: number; total: number | null }
  | { kind: 'ready'; release: ReleaseInfo }
  | { kind: 'installing' }
  | { kind: 'failed'; message: string; retryable: boolean };

/** 一条更新内容条目的类别。 */
export type ChangelogCategory = 'feature' | 'improvement' | 'fix';

/** 一条更新内容条目（`text` 已去除 markdown bullet 前缀）。 */
export interface ChangelogEntry {
  category: ChangelogCategory;
  text: string;
}

/** 某个版本聚合后的更新内容。 */
export interface ChangelogRelease {
  version: string;
  pubDateUnix: number | null;
  entries: ChangelogEntry[];
}

/** changelog 数据来源（远端发布列表聚合 / 仅 `latest.json` 的 notes）。 */
export type ChangelogSource = 'releases' | 'latestNotes';

/** 弹窗展示用的聚合 changelog（`(currentVersion, latestVersion]` 区间）。 */
export interface Changelog {
  currentVersion: string;
  latestVersion: string;
  totalVersions: number;
  releases: ChangelogRelease[];
  source: ChangelogSource;
}

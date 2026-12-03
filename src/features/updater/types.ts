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

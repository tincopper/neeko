/**
 * 更新提示的**展示策略**（纯函数）。
 *
 * 后端只提供机制（状态），「是否打扰用户」由这里决定：跳过某版本后不再亮入口，
 * 但更新的版本出现时重新提示；下载中与就绪是用户主动发起的动作，始终可见。
 */

import type { ReleaseInfo, UpdateStatus } from '../types';

/**
 * 顶部栏更新入口是否出现。
 *
 * @param status 后端快照
 * @param skippedVersion 用户选择跳过的版本（`null` = 未跳过）
 */
export function shouldShowIndicator(status: UpdateStatus, skippedVersion: string | null): boolean {
  switch (status.kind) {
    case 'available':
      return status.release.version !== skippedVersion;
    case 'downloading':
    case 'ready':
      return true;
    default:
      return false;
  }
}

/** 取出当前可操作的发布信息（可用 / 下载中 / 已就绪），其余状态返回 `null`。 */
export function releaseOf(status: UpdateStatus): ReleaseInfo | null {
  switch (status.kind) {
    case 'available':
    case 'downloading':
    case 'ready':
      return status.release;
    default:
      return null;
  }
}

/** 下载百分比（0–100）；总量未知时返回 `null`（UI 显示不确定进度）。 */
export function downloadPercent(status: UpdateStatus): number | null {
  if (status.kind !== 'downloading' || !status.total) return null;
  return Math.min(100, Math.floor((status.downloaded / status.total) * 100));
}

/** 是否处于「已发起、未结束」的操作中（用于禁用重复点击）。 */
export function isBusy(status: UpdateStatus): boolean {
  return (
    status.kind === 'checking' || status.kind === 'downloading' || status.kind === 'installing'
  );
}

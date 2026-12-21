/**
 * 状态 → 文案（纯函数）。
 *
 * 「说什么」与「怎么排版」分开：组件只负责渲染，改文案不必碰 JSX。
 */

import type { UpdateStatus } from '../types';

import { releaseOf } from './notifyPolicy';

/** 更新详情弹窗标题。 */
export function dialogTitleOf(status: UpdateStatus): string {
  const release = releaseOf(status);
  if (release) return `Update to v${release.version}`;
  if (status.kind === 'installing') return 'Installing update';
  if (status.kind === 'failed') return 'Update incomplete';
  return 'Check for updates';
}

/** 更新详情弹窗副标题。 */
export function dialogSubtitleOf(status: UpdateStatus): string {
  const release = releaseOf(status);
  if (release) return `What's new since v${release.currentVersion}`;
  if (status.kind === 'installing')
    return 'Neeko will restart automatically once installation completes';
  if (status.kind === 'failed') return 'See the error details below';
  return 'Waiting for update status';
}

/** 顶部栏更新入口的 tooltip / aria-label。 */
export function titleButtonTooltipOf(status: UpdateStatus): string {
  switch (status.kind) {
    case 'available':
      return `Update available · v${status.release.version}`;
    case 'downloading':
      return `Downloading v${status.release.version}`;
    case 'ready':
      return `v${status.release.version} ready · Restart to update`;
    case 'installing':
      return 'Installing update…';
    default:
      return 'Update';
  }
}

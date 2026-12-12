import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import type { GitBranchRef } from '@/shared/types';
import { branchRefLabel, isCurrentBranch } from '@/shared/utils';

/** 构建分支右键菜单所需的数据与回调（纯数据，不读 store、不发请求）。 */
export interface BranchContextMenuContext {
  /** 右键点中的结构化分支 ref。 */
  branch: GitBranchRef;
  /** 当前 checkout 的 local 分支名（决定 `Checkout` 是否可点）。 */
  currentBranch: string;
  onCheckout: (branch: GitBranchRef) => void;
  onClose: () => void;
  /**
   * 复制分支名。复制失败由 `useCopyToClipboard` 兜底 toast，调用方不额外反馈
   * （静默豁免）。
   */
  onCopyName: (branch: string) => void;
}

/**
 * 分支右键菜单的**声明式**项表（纯函数，可单测）。
 *
 * 从 `BranchSwitcherPanel` 抽出来的两个理由：
 * 1. 面板文件已接近行数上限，菜单项是边界清晰的一块数据；
 * 2. 菜单项是「数据」而不是「交互」—— 抽成纯函数后，「哪些项禁用」这类判据可以直测，
 *    不必渲染整张列表。
 *
 * 未实现的项一律 `disabled`（`ContextMenuItem` 的类型保证禁用项**不带**动作）：
 * 「点了没反应」在数据层面就不成立。
 */
export function buildBranchContextMenuItems(ctx: BranchContextMenuContext): ContextMenuItem[] {
  const { branch, currentBranch, onCheckout, onClose, onCopyName } = ctx;
  const label = branchRefLabel(branch);
  return [
    isCurrentBranch(branch, currentBranch)
      ? { label: 'Checkout', disabled: true }
      : {
          label: 'Checkout',
          action: () => {
            onCheckout(branch);
            onClose();
          },
        },
    { separator: true },
    { label: 'Compare with Current', disabled: true },
    { label: 'Merge into Current', disabled: true },
    { label: 'Rebase onto Current', disabled: true },
    { separator: true },
    { label: 'Delete', disabled: true },
    { separator: true },
    { label: 'Copy Name', action: () => onCopyName(label) },
  ];
}

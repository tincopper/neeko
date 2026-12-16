import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import type { GitBranchRef } from '@/shared/types';
import { branchRefLabel, isCurrentBranch } from '@/shared/utils';

/**
 * 宿主注入的分支菜单动作面（全部可选）。
 *
 * 字段缺席 = 宿主无此能力（如状态栏无凭据/console 基建）→ 对应项禁用，
 * 不摆死按钮。沿用面板既有 `onNewBranch?` 约定，不新造门控机制。
 */
export interface BranchMenuActions {
  /** 打开「Check Out in New Worktree」对话框（面板本地渲染）。 */
  onCheckoutInNewWorktree?: (branch: GitBranchRef) => void;
  /** 打开「New Branch from This Branch...」对话框（面板本地渲染）。 */
  onNewBranchFrom?: (branch: GitBranchRef) => void;
  /** 拉取当前分支（仅当前分支行启用；宿主为 Git 面板的凭据/console 流）。 */
  onPullCurrent?: () => void;
  /** 推送指定 local 分支（当前分支走既有 push，非当前走 push_branch）。 */
  onPushBranch?: (branch: GitBranchRef) => void;
  /** 直接执行：把右键分支合并进当前分支。 */
  onMergeBranch?: (branch: GitBranchRef) => void;
  /** 直接执行：把当前分支变基到右键分支之上。 */
  onRebaseBranch?: (branch: GitBranchRef) => void;
  /** 打开「Rename Branch...」对话框（面板本地渲染）。 */
  onRenameBranch?: (branch: GitBranchRef) => void;
  /** 打开「Delete Branch」确认框（面板本地渲染）。 */
  onDeleteBranch?: (branch: GitBranchRef) => void;
}

/** 构建分支右键菜单所需的数据与回调（纯数据，不读 store、不发请求）。 */
export interface BranchContextMenuContext {
  /** 右键点中的结构化分支 ref。 */
  branch: GitBranchRef;
  /** 当前 checkout 的 local 分支名（为空 = detached HEAD）。 */
  currentBranch: string;
  /** 缺席 = 宿主无 commands（Checkout 一并禁用，仅剩 Copy）；面板宿主恒传入。 */
  onCheckout?: (branch: GitBranchRef) => void;
  onClose: () => void;
  /**
   * 复制分支名。复制失败由 `useCopyToClipboard` 兜底 toast，调用方不额外反馈
   * （静默豁免）。
   */
  onCopyName: (branch: string) => void;
  /** 宿主能力面；缺席或字段缺席时对应项禁用（降级为仅 Check Out / Copy）。 */
  actions?: BranchMenuActions;
}

/**
 * 分支右键菜单的声明式项表（纯函数，可单测）。顺序/分组/标签对齐 IDEA 截图：
 * A=[Check Out…Compare] B=[Pull/Push] C=[Merge/Rebase] D=[Rename/Copy/Delete]。
 *
 * 禁用项一律不带 `action`（`ContextMenuItem` 类型保证）——「点了没反应」
 * 在数据层面不成立。Compare 本期恒禁用（双 ref 对比另开任务）。
 */
export function buildBranchContextMenuItems(ctx: BranchContextMenuContext): ContextMenuItem[] {
  const { branch, currentBranch, onCheckout, onClose, onCopyName, actions } = ctx;
  const label = branchRefLabel(branch);
  const isCurrent = isCurrentBranch(branch, currentBranch);
  const isLocal = branch.kind === 'local';
  const hasCurrent = currentBranch.length > 0;

  const checkout: ContextMenuItem =
    isCurrent || !onCheckout
      ? { label: 'Check Out', disabled: true }
      : {
          label: 'Check Out',
          action: () => {
            onCheckout(branch);
            onClose();
          },
        };

  const checkoutInNewWorktree: ContextMenuItem =
    isLocal && !isCurrent && actions?.onCheckoutInNewWorktree
      ? {
          label: 'Check Out in New Worktree',
          action: () => actions.onCheckoutInNewWorktree?.(branch),
        }
      : { label: 'Check Out in New Worktree', disabled: true };

  const newBranchFrom: ContextMenuItem = actions?.onNewBranchFrom
    ? {
        label: 'New Branch from This Branch...',
        action: () => actions.onNewBranchFrom?.(branch),
      }
    : { label: 'New Branch from This Branch...', disabled: true };

  const pull: ContextMenuItem =
    isCurrent && actions?.onPullCurrent
      ? { label: 'Pull', action: () => actions.onPullCurrent?.() }
      : { label: 'Pull', disabled: true };

  const push: ContextMenuItem =
    isLocal && actions?.onPushBranch
      ? { label: 'Push', action: () => actions.onPushBranch?.(branch) }
      : { label: 'Push', disabled: true };

  const merge: ContextMenuItem =
    !isCurrent && hasCurrent && actions?.onMergeBranch
      ? {
          label: 'Merge into Current Branch',
          action: () => actions.onMergeBranch?.(branch),
        }
      : { label: 'Merge into Current Branch', disabled: true };

  const rebase: ContextMenuItem =
    !isCurrent && hasCurrent && actions?.onRebaseBranch
      ? {
          label: 'Rebase Current Branch onto This Branch',
          action: () => actions.onRebaseBranch?.(branch),
        }
      : { label: 'Rebase Current Branch onto This Branch', disabled: true };

  const rename: ContextMenuItem =
    isLocal && actions?.onRenameBranch
      ? { label: 'Rename Branch...', action: () => actions.onRenameBranch?.(branch) }
      : { label: 'Rename Branch...', disabled: true };

  const deleteBranch: ContextMenuItem =
    isLocal && !isCurrent && actions?.onDeleteBranch
      ? { label: 'Delete Branch', action: () => actions.onDeleteBranch?.(branch) }
      : { label: 'Delete Branch', disabled: true };

  return [
    checkout,
    checkoutInNewWorktree,
    newBranchFrom,
    { label: 'Compare with Current Branch', disabled: true },
    { separator: true },
    pull,
    push,
    { separator: true },
    merge,
    rebase,
    { separator: true },
    rename,
    { label: 'Copy Branch Name', action: () => onCopyName(label) },
    deleteBranch,
  ];
}

export type BranchDialogKind = 'checkout-worktree' | 'new-branch-from' | 'rename' | 'delete';

/**
 * 面板本地组装 effective actions：对话框类回调在有 handlers 时开本地 dialog，
 * 否则透传宿主 menuActions；Merge/Rebase 优先宿主面、回退 handlers 直接执行面。
 */
export function buildEffectiveBranchMenuActions(args: {
  hasHandlers: boolean;
  menuActions?: BranchMenuActions;
  handlersMerge?: BranchMenuActions['onMergeBranch'];
  handlersRebase?: BranchMenuActions['onRebaseBranch'];
  openDialog: (kind: BranchDialogKind, branch: GitBranchRef) => void;
}): BranchMenuActions {
  const { hasHandlers, menuActions, handlersMerge, handlersRebase, openDialog } = args;
  const dialog =
    (kind: BranchDialogKind) =>
    (branch: GitBranchRef): void =>
      openDialog(kind, branch);
  return {
    onCheckoutInNewWorktree: hasHandlers
      ? dialog('checkout-worktree')
      : menuActions?.onCheckoutInNewWorktree,
    onNewBranchFrom: hasHandlers ? dialog('new-branch-from') : menuActions?.onNewBranchFrom,
    onRenameBranch: hasHandlers ? dialog('rename') : menuActions?.onRenameBranch,
    onDeleteBranch: hasHandlers ? dialog('delete') : menuActions?.onDeleteBranch,
    onPullCurrent: menuActions?.onPullCurrent,
    onPushBranch: menuActions?.onPushBranch,
    onMergeBranch: menuActions?.onMergeBranch ?? handlersMerge,
    onRebaseBranch: menuActions?.onRebaseBranch ?? handlersRebase,
  };
}

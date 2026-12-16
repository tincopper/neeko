import React, { useState } from 'react';

import type { GitBranchRef } from '@/shared/types';
import { branchRefLabel } from '@/shared/utils';
import { Button } from '@/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/Dialog';
import { Input } from '@/ui/Input';

import type { BranchMenuActionHandlers } from '../hooks/useBranchMenuActions';

export type BranchActionDialogState =
  | { kind: 'new-branch-from'; branch: GitBranchRef }
  | { kind: 'rename'; branch: GitBranchRef }
  | { kind: 'delete'; branch: GitBranchRef }
  | { kind: 'checkout-worktree'; branch: GitBranchRef };

interface BranchActionDialogsProps {
  dialog: BranchActionDialogState | null;
  onClose: () => void;
  handlers: BranchMenuActionHandlers;
}

/** 受控弹窗：open=false 时 Radix 卸载内容，表单本地状态随挂载重置。 */
function DialogShell({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent>{children}</DialogContent>
    </Dialog>
  );
}

interface TextFormProps {
  title: string;
  description: React.ReactNode;
  label: string;
  inputId: string;
  initialValue?: string;
  placeholder?: string;
  submitLabel: string;
  /** 额外启用判据（在 trim 非空之上）；不传 = 非空即可。 */
  isEnabled?: (trimmed: string) => boolean;
  onCancel: () => void;
  onSubmit: (trimmed: string) => Promise<boolean>;
}

/** 单输入对话框骨架（New Branch from / Rename / Checkout Worktree 共用）。 */
function TextDialogForm({
  title,
  description,
  label,
  inputId,
  initialValue = '',
  placeholder,
  submitLabel,
  isEnabled,
  onCancel,
  onSubmit,
}: TextFormProps) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const trimmed = value.trim();
  const canSubmit = trimmed.length > 0 && (isEnabled ? isEnabled(trimmed) : true) && !busy;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    try {
      if (await onSubmit(trimmed)) onCancel();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="text-[13px]">{description}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-[13px] text-text-secondary">
          {label}
        </label>
        <Input
          id={inputId}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
        />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!canSubmit}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

function DeleteForm({
  branch,
  onCancel,
  onSubmit,
}: {
  branch: GitBranchRef;
  onCancel: () => void;
  onSubmit: BranchMenuActionHandlers['submitDelete'];
}) {
  const name = branch.kind === 'local' ? branch.name : branchRefLabel(branch);
  const [forceRequired, setForceRequired] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const result = await onSubmit(branch, forceRequired);
      if (result === 'ok') onCancel();
      else if (result === 'unmerged') setForceRequired(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>Delete Branch</DialogTitle>
        <DialogDescription className="text-[13px]">
          Delete branch &apos;<span className="font-mono">{name}</span>&apos;?
          {forceRequired && (
            <span className="mt-2 block">该分支尚未合并，强制删除将丢失未合并的提交。</span>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="destructive" disabled={busy}>
          {forceRequired ? 'Force Delete' : 'Delete'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function BranchLabel({ branch }: { branch: GitBranchRef }) {
  return <span className="font-mono">{branchRefLabel(branch)}</span>;
}

/**
 * Dialogs opened from the branch context menu (New Branch from / Rename /
 * Delete / Check Out in New Worktree).
 *
 * Presentational only: submission goes through `handlers` (owned by
 * `useBranchMenuActions`), which refreshes + notifies on failure — a failed
 * submit leaves the dialog open; delete `unmerged` switches to force phase.
 */
export function BranchActionDialogs({ dialog, onClose, handlers }: BranchActionDialogsProps) {
  const branch = dialog?.branch ?? null;
  const localName = branch?.kind === 'local' ? branch.name : branch ? branchRefLabel(branch) : '';

  return (
    <>
      <DialogShell open={dialog?.kind === 'new-branch-from'} onClose={onClose}>
        {branch ? (
          <TextDialogForm
            title="New Branch from This Branch"
            description={
              <>
                Create a new branch starting from <BranchLabel branch={branch} />.
              </>
            }
            label="Branch name"
            inputId="branch-menu-new-branch-name"
            placeholder="feature/my-branch"
            submitLabel="Create Branch"
            onCancel={onClose}
            onSubmit={(name) => handlers.submitNewBranchFrom(branch, name)}
          />
        ) : null}
      </DialogShell>
      <DialogShell open={dialog?.kind === 'rename'} onClose={onClose}>
        {branch ? (
          <TextDialogForm
            title="Rename Branch"
            description={
              <>
                Rename branch <BranchLabel branch={branch} />.
              </>
            }
            label="New branch name"
            inputId="branch-menu-rename-name"
            initialValue={localName}
            submitLabel="Rename Branch"
            isEnabled={(trimmed) => trimmed !== localName}
            onCancel={onClose}
            onSubmit={(name) => handlers.submitRename(branch, name)}
          />
        ) : null}
      </DialogShell>
      <DialogShell open={dialog?.kind === 'delete'} onClose={onClose}>
        {branch ? (
          <DeleteForm branch={branch} onCancel={onClose} onSubmit={handlers.submitDelete} />
        ) : null}
      </DialogShell>
      <DialogShell open={dialog?.kind === 'checkout-worktree'} onClose={onClose}>
        {branch ? (
          <TextDialogForm
            title="Check Out in New Worktree"
            description={
              <>
                Check out branch <BranchLabel branch={branch} /> in a new worktree.
              </>
            }
            label="Worktree path"
            inputId="branch-menu-worktree-path"
            placeholder="/path/to/new-worktree"
            submitLabel="Check Out in New Worktree"
            onCancel={onClose}
            onSubmit={(path) => handlers.submitCheckoutInNewWorktree(branch, path)}
          />
        ) : null}
      </DialogShell>
    </>
  );
}

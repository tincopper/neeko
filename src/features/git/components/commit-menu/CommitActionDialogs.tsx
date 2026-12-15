import React, { useState } from 'react';

import type { ResetMode } from '@/features/git/types';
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
import { Radio } from '@/ui/Radio';

import type { CommitActionDialogState } from './types';

interface CommitActionDialogsProps {
  dialog: CommitActionDialogState | null;
  onClose: () => void;
  onSubmitNewBranch: (name: string) => Promise<boolean>;
  onSubmitNewTag: (name: string, message: string) => Promise<boolean>;
  onSubmitReset: (mode: ResetMode) => Promise<boolean>;
}

const RESET_MODES: { value: ResetMode; label: string; description: string }[] = [
  {
    value: 'soft',
    label: 'Soft',
    description: 'Move HEAD only. Changes stay staged in the index.',
  },
  {
    value: 'mixed',
    label: 'Mixed',
    description: 'Move HEAD and reset the index. Changes stay in the working tree.',
  },
  {
    value: 'hard',
    label: 'Hard',
    description: 'Discard all changes after this commit (index and working tree).',
  },
];

interface FormProps {
  onCancel: () => void;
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

function NewBranchForm({
  onCancel,
  onSubmit,
}: FormProps & { onSubmit: (name: string) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSubmit(trimmed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>New Branch</DialogTitle>
        <DialogDescription className="text-[13px]">
          Create a branch starting at this commit.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="commit-menu-branch-name" className="text-[13px] text-text-secondary">
          Branch name
        </label>
        <Input
          id="commit-menu-branch-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="feature/my-branch"
        />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!trimmed || busy}>
          Create Branch
        </Button>
      </DialogFooter>
    </form>
  );
}

function NewTagForm({
  onCancel,
  onSubmit,
}: FormProps & { onSubmit: (name: string, message: string) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSubmit(trimmed, message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>New Tag</DialogTitle>
        <DialogDescription className="text-[13px]">
          Create an annotated tag pointing at this commit.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="commit-menu-tag-name" className="text-[13px] text-text-secondary">
            Tag name
          </label>
          <Input
            id="commit-menu-tag-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="v1.0.0"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="commit-menu-tag-message" className="text-[13px] text-text-secondary">
            Tag message
          </label>
          <Input
            id="commit-menu-tag-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Release notes (optional)"
          />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!trimmed || busy}>
          Create Tag
        </Button>
      </DialogFooter>
    </form>
  );
}

function ResetForm({
  onCancel,
  onSubmit,
}: FormProps & { onSubmit: (mode: ResetMode) => Promise<boolean> }) {
  const [mode, setMode] = useState<ResetMode>('mixed');
  const [busy, setBusy] = useState(false);
  const isHard = mode === 'hard';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await onSubmit(mode);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>Reset Current Branch to Here</DialogTitle>
        <DialogDescription className="text-[13px]">
          Move the current branch to this commit. Choose how index and working tree should follow.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2.5" role="radiogroup" aria-label="Reset mode">
        {RESET_MODES.map((option) => (
          <div key={option.value} className="flex flex-col gap-0.5">
            <Radio
              name="commit-menu-reset-mode"
              checked={mode === option.value}
              onChange={() => setMode(option.value)}
            >
              {option.label}
            </Radio>
            <span className="pl-6 text-[calc(var(--font-size)-2px)] text-text-muted">
              {option.description}
            </span>
          </div>
        ))}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant={isHard ? 'destructive' : 'primary'} disabled={busy}>
          Reset
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Dialogs opened from the commit context menu (New Branch / New Tag / Reset).
 *
 * Presentational only: submission goes through the callbacks (owned by
 * `useCommitContextMenu`), which close the dialog on success and `notify` the
 * error on failure — a failed submit leaves the dialog open for correction.
 */
export function CommitActionDialogs({
  dialog,
  onClose,
  onSubmitNewBranch,
  onSubmitNewTag,
  onSubmitReset,
}: CommitActionDialogsProps) {
  const target = dialog?.commit ?? null;

  return (
    <>
      <DialogShell open={dialog?.kind === 'new-branch'} onClose={onClose}>
        {target ? <NewBranchForm onCancel={onClose} onSubmit={onSubmitNewBranch} /> : null}
      </DialogShell>
      <DialogShell open={dialog?.kind === 'new-tag'} onClose={onClose}>
        {target ? <NewTagForm onCancel={onClose} onSubmit={onSubmitNewTag} /> : null}
      </DialogShell>
      <DialogShell open={dialog?.kind === 'reset'} onClose={onClose}>
        {target ? <ResetForm onCancel={onClose} onSubmit={onSubmitReset} /> : null}
      </DialogShell>
    </>
  );
}

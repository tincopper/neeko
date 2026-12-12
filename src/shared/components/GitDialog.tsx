import { homeDir } from '@tauri-apps/api/path';
import React, { useState, useEffect } from 'react';

import { cn } from '@/lib/utils';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';
import { Button } from '@/ui/Button';
import { Checkbox } from '@/ui/Checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/ui/Dialog';
import { Input } from '@/ui/Input';

// eslint-disable-next-line import/no-restricted-paths -- GitDialog needs WSL home dir resolution; shared component depends on connection feature API
import { getWslHomeDir } from '../../features/connection/api/connectionApi';
// eslint-disable-next-line import/no-restricted-paths -- GitDialog needs git API for branch/worktree operations
import { createBranch, createWorktree } from '../../features/git/api/gitApi';

export type DialogType = 'new-branch' | 'new-worktree';
export interface DialogState {
  type: DialogType;
  projectId: ProjectId;
  branches: string[];
  projectPath?: string;
  source?: {
    type: 'wsl' | 'remote';
    distro?: string;
    entryId?: string;
    projectPath: string;
    projectId: ProjectId;
  };
}
interface GitDialogProps {
  dialog: DialogState;
  onClose: () => void;
  onRefreshGit: (projectId: ProjectId) => void;
  onRefreshAfterWslSsh?: () => void;
  remoteHomeDir?: string;
}

function ErrorMessage({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-accent-red bg-accent-red/10 border border-accent-red rounded-md p-3 mt-3 text-[13px]">
      {children}
    </p>
  );
}

const GitDialog: React.FC<GitDialogProps> = ({
  dialog,
  onClose,
  onRefreshGit,
  onRefreshAfterWslSsh,
  remoteHomeDir,
}) => {
  const [branchName, setBranchName] = useState('');
  const [worktreePath, setWorktreePath] = useState('');
  const [worktreeBranch, setWorktreeBranch] = useState('');
  const [newBranch, setNewBranch] = useState(false);
  const [customMode, setCustomMode] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [homeDirPath, setHomeDirPath] = useState('');
  useEffect(() => {
    if (dialog.type === 'new-worktree' && dialog.source?.type === 'remote' && remoteHomeDir) {
      // Defer to avoid sync setState in effect
      Promise.resolve().then(() => setHomeDirPath(remoteHomeDir));
    }
  }, [dialog.type, dialog.source?.type, remoteHomeDir]);

  useEffect(() => {
    if (dialog.type !== 'new-worktree') return;
    const src = dialog.source;
    if (src?.type === 'wsl' && src.distro) {
      getWslHomeDir(src.distro)
        .then(setHomeDirPath)
        .catch((err) => reportFrontendError('git.wslHomeDir', err));
    } else if (src?.type !== 'remote') {
      homeDir()
        .then(setHomeDirPath)
        .catch((err) => reportFrontendError('git.homeDir', err));
    }
    // Remote case handled during render above — no sync setState in effect
  }, [dialog, remoteHomeDir]);

  const handleCreateBranch = async () => {
    if (!branchName.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const src = dialog.source;
      if (src?.type === 'wsl') {
        await createBranch(WorkspaceSession.of(src.projectId, null), branchName.trim());
        onRefreshAfterWslSsh?.();
      } else if (src?.type === 'remote') {
        setError('SSH branch creation not yet supported');
        setSubmitting(false);
        return;
      } else {
        await createBranch(WorkspaceSession.of(dialog.projectId, null), branchName.trim());
        onRefreshGit(dialog.projectId);
      }
      onClose();
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateQuickWorktree = async () => {
    if (!quickName.trim()) return;
    const name = quickName.trim();
    const computedPath = `${homeDirPath}/.neeko/worktrees/${name}`;
    setSubmitting(true);
    setError(null);
    try {
      const src = dialog.source;
      if (src?.type === 'wsl') {
        await createWorktree(src.projectId, computedPath, name, true);
        onRefreshAfterWslSsh?.();
      } else if (src?.type === 'remote') {
        setError('SSH worktree creation not yet supported');
        setSubmitting(false);
        return;
      } else {
        await createWorktree(dialog.projectId, computedPath, name, true);
        onRefreshGit(dialog.projectId);
      }
      onClose();
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateWorktree = async () => {
    if (!worktreePath.trim() || !worktreeBranch.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const src = dialog.source;
      if (src?.type === 'wsl') {
        await createWorktree(src.projectId, worktreePath.trim(), worktreeBranch.trim(), newBranch);
        onRefreshAfterWslSsh?.();
      } else if (src?.type === 'remote') {
        setError('SSH worktree creation not yet supported');
        setSubmitting(false);
        return;
      } else {
        const localProjectId = dialog.projectId;
        if (!localProjectId) {
          setError('No project context for worktree creation');
          setSubmitting(false);
          return;
        }
        await createWorktree(localProjectId, worktreePath.trim(), worktreeBranch.trim(), newBranch);
        onRefreshGit(localProjectId);
      }
      onClose();
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[500px]">
        {dialog.type === 'new-branch' ? (
          <>
            <DialogHeader>
              <DialogTitle>New Branch</DialogTitle>
            </DialogHeader>
            <Input
              placeholder="Branch name"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCreateBranch()}
            />
            {error && <ErrorMessage>{error}</ErrorMessage>}
            <DialogFooter>
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={handleCreateBranch}
                disabled={!branchName.trim() || submitting}
              >
                {submitting ? 'Creating...' : 'Create Branch'}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>New Worktree</DialogTitle>
            </DialogHeader>
            {dialog.projectId && !dialog.source && (
              <div className="flex items-center gap-2 mb-3.5">
                <span
                  className={cn(
                    'text-xs text-text-muted font-medium uppercase tracking-[0.3px] transition-colors duration-150',
                    !customMode && 'text-text-primary',
                  )}
                >
                  Quick
                </span>
                <button
                  className="relative w-[34px] h-[18px] bg-bg-tertiary border border-border rounded-[9px] cursor-pointer p-0 outline-none transition-background duration-200 hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-accent-blue focus-visible:outline-offset-[1px]"
                  onClick={() => setCustomMode(!customMode)}
                  title={customMode ? 'Switch to Quick mode' : 'Switch to Custom mode'}
                  aria-label={customMode ? 'Switch to Quick mode' : 'Switch to Custom mode'}
                >
                  <span
                    className={cn(
                      // accent 实底上的滑块 → text-on-accent（原 bg-text-secondary：dark 1.19 / claude 1.41，几乎同色）
                      'absolute top-0.5 left-0.5 w-3 h-3 bg-text-primary rounded-full transition-all duration-200',
                      customMode && 'translate-x-4 bg-text-on-accent',
                    )}
                  />
                </button>
                <span
                  className={cn(
                    'text-xs text-text-muted font-medium uppercase tracking-[0.3px] transition-colors duration-150',
                    customMode && 'text-text-primary',
                  )}
                >
                  Custom
                </span>
              </div>
            )}
            {customMode || !dialog.projectId || dialog.source ? (
              <>
                <label
                  htmlFor="worktree-path"
                  className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
                >
                  Worktree path
                </label>
                <Input
                  id="worktree-path"
                  placeholder="../my-feature"
                  value={worktreePath}
                  onChange={(e) => setWorktreePath(e.target.value)}
                />
                <label
                  htmlFor="worktree-branch"
                  className="block text-xs font-medium text-text-secondary mb-1.5 mt-3 uppercase tracking-wide"
                >
                  Branch
                </label>
                <Input
                  id="worktree-branch"
                  placeholder="Branch name"
                  value={worktreeBranch}
                  onChange={(e) => setWorktreeBranch(e.target.value)}
                  list={`branches-${dialog.projectId}`}
                />
                <datalist id={`branches-${dialog.projectId}`}>
                  {dialog.branches.map((branch) => (
                    <option key={branch} value={branch} />
                  ))}
                </datalist>
                <div className="mt-2.5">
                  <Checkbox
                    checked={newBranch}
                    onCheckedChange={(checked) => setNewBranch(!!checked)}
                    label="Create new branch"
                  />
                </div>
                {error && <ErrorMessage>{error}</ErrorMessage>}
                <DialogFooter>
                  <Button variant="secondary" onClick={onClose}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleCreateWorktree}
                    disabled={!worktreePath.trim() || !worktreeBranch.trim() || submitting}
                  >
                    {submitting ? 'Creating...' : 'Create Worktree'}
                  </Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <label
                  htmlFor="worktree-name"
                  className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
                >
                  Worktree name
                </label>
                <Input
                  id="worktree-name"
                  placeholder="feature-x"
                  value={quickName}
                  onChange={(e) => setQuickName(e.target.value)}
                  onKeyDown={(e) =>
                    e.key === 'Enter' && quickName.trim() && handleCreateQuickWorktree()
                  }
                />
                <div className="mt-1.5 text-[11px] text-text-muted font-mono break-all leading-[1.4]">
                  {homeDirPath && quickName.trim()
                    ? `${homeDirPath}/.neeko/worktrees/${quickName.trim()}`
                    : 'Path: <home>/.neeko/worktrees/<name>'}
                </div>
                {error && <ErrorMessage>{error}</ErrorMessage>}
                <DialogFooter>
                  <Button variant="secondary" onClick={onClose}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleCreateQuickWorktree}
                    disabled={!quickName.trim() || submitting}
                  >
                    {submitting ? 'Creating...' : 'Create Worktree'}
                  </Button>
                </DialogFooter>
              </>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default React.memo(GitDialog);

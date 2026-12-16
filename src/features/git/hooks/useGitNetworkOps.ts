import { useCallback, useState } from 'react';

import type { PushOutcome } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import {
  GIT_BUSY_MESSAGE,
  SSH_AUTH_FAILED_MESSAGE,
  isAuthRequired,
  runGitConsoleOp,
} from '../api/gitConsoleRun';
import { formatGitHost } from '../formatGitHost';

export interface CredentialDialogState {
  open: boolean;
  host: string;
  usernameHint: string | null;
  setUpstream: boolean;
  /** 非当前分支 push 的凭据重试目标；缺席 = 当前分支普通 push。 */
  branchName?: string;
}

const CREDENTIAL_DIALOG_CLOSED: CredentialDialogState = {
  open: false,
  host: '',
  usernameHint: null,
  setUpstream: false,
};

export interface UseGitNetworkOpsParams {
  commands: ProjectCommands;
  projectId: ProjectId;
  projectPath: string;
  onRefreshGit: () => Promise<void>;
  onShowToast?: (message: string, type?: 'info' | 'error') => void;
  onSelectedFilesClear: () => void;
  onCommitMessageClear: () => void;
  setLoading: (loading: boolean) => void;
}

/**
 * fetch/pull/push 的网络操作编排：Console run 单飞、AuthRequired 分流到
 * 凭据对话框、凭据重试（普通 push 与分支 push 分流）、成功刷新与 toast。
 * 从 `useGitActions` 拆出（行为零漂移，只是子 hook 化）。
 */
export function useGitNetworkOps({
  commands,
  projectId,
  projectPath,
  onRefreshGit,
  onShowToast,
  onSelectedFilesClear,
  onCommitMessageClear,
  setLoading,
}: UseGitNetworkOpsParams) {
  const [credentialDialog, setCredentialDialog] =
    useState<CredentialDialogState>(CREDENTIAL_DIALOG_CLOSED);

  /** Handle the result of push/pull/fetch. Returns true if caller should stop further processing. */
  const handlePushOutcome = useCallback(
    (outcome: PushOutcome, _opName: string, setUpstream = false, branchName?: string): boolean => {
      if (!isAuthRequired(outcome)) return false; // Success
      const { remote_url, ssh, username_hint } = outcome.AuthRequired;
      if (ssh) onShowToast?.(SSH_AUTH_FAILED_MESSAGE, 'error');
      else
        setCredentialDialog({
          open: true,
          host: formatGitHost(remote_url),
          usernameHint: username_hint,
          setUpstream,
          branchName,
        });
      return true; // caller should stop / not treat as success
    },
    [onShowToast],
  );

  const handleCredentialSubmit = useCallback(
    async (username: string, password: string) => {
      const setUpstream = credentialDialog.setUpstream;
      const branchName = credentialDialog.branchName;
      setCredentialDialog((prev) => ({ ...prev, open: false }));
      setLoading(true);
      try {
        const result = await runGitConsoleOp({
          header: 'git push',
          projectId,
          projectPath,
          run: (runId) =>
            branchName
              ? commands.pushBranchWithCredentials(branchName, username, password, runId)
              : commands.pushWithCredentials(setUpstream, username, password, runId),
          isAuthRequired,
        });
        if (result.status === 'busy') {
          onShowToast?.(GIT_BUSY_MESSAGE, 'error');
          return;
        }
        if (result.status === 'stopped') return; // 用户取消
        if (!handlePushOutcome(result.value, 'push', setUpstream, branchName)) {
          await onRefreshGit();
          // 分支 push 的凭据重试不消费 commit 草稿/选择集（与 commit-and-push 路径区分）。
          if (!branchName) {
            onSelectedFilesClear();
            onCommitMessageClear();
          }
          onShowToast?.('Pushed successfully', 'info');
        }
      } catch (e: unknown) {
        onShowToast?.(String(e), 'error');
      } finally {
        setLoading(false);
      }
    },
    [
      commands,
      projectId,
      projectPath,
      onRefreshGit,
      onShowToast,
      handlePushOutcome,
      credentialDialog.setUpstream,
      credentialDialog.branchName,
      onSelectedFilesClear,
      onCommitMessageClear,
      setLoading,
    ],
  );

  const runNetworkOp = useCallback(
    async (
      opName: string,
      op: (consoleRunId: string) => Promise<PushOutcome>,
      successMessage: string,
      branchName?: string,
    ): Promise<void> => {
      setLoading(true);
      try {
        const result = await runGitConsoleOp({
          header: `git ${opName}`,
          projectId,
          projectPath,
          run: op,
          isAuthRequired,
        });
        if (result.status === 'busy') {
          onShowToast?.(GIT_BUSY_MESSAGE, 'error');
          return;
        }
        if (result.status === 'stopped') return; // 用户取消
        if (handlePushOutcome(result.value, opName, false, branchName)) return; // 凭据对话接管
        await onRefreshGit();
        onShowToast?.(successMessage, 'info');
      } catch (e: unknown) {
        onShowToast?.(String(e), 'error');
      } finally {
        setLoading(false);
      }
    },
    [projectId, projectPath, handlePushOutcome, onRefreshGit, onShowToast, setLoading],
  );

  return {
    credentialDialog,
    setCredentialDialog,
    handleCredentialSubmit,
    handlePushOutcome,
    runNetworkOp,
  };
}

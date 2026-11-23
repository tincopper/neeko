import React, { createContext, useContext } from 'react';

import type { AuthMethod, RemoteEntrySession, WSLEntrySession } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

// ── WSL-specific types ────────────────────────────────────────────────────

export interface WslContextValue {
  wslEntries: WSLEntrySession[];
  wslOpenSessions: Set<string>;
  activeWslCheckoutPath: string | null;
  wslDiffState: { distro: string; projectPath: string; filePath: string } | null;
  setWslOpenSessions: (updater: (prev: Set<string>) => Set<string>) => void;
  onCloseWslProject: (entryId: string, projectId: ProjectId) => void;
  onRemoveWslProject: (entryId: string, projectId: ProjectId) => void;
  onRemoveWslEntry: (entryId: string) => void;
  onAddWslProject: (entryId: string) => void;
  onSelectWslFile?: (distro: string, projectPath: string, filePath: string) => void;
  onRefreshWslGit?: (distro: string, projectId: ProjectId, projectPath: string) => void;
  onOpenWslIde?: (distro: string, projectPath: string, ide: string) => void;
  onOpenWslWorktreeTerminal?: (distro: string, worktreePath: string, branch: string) => void;
  onWslDiffBack: () => void;
  onWslDragEnd?: (entryId: string, draggedId: string, targetId: string) => void;
}

// ── Remote-specific types ─────────────────────────────────────────────────

export interface RemoteContextValue {
  remoteEntries: RemoteEntrySession[];
  remoteOpenSessions: Set<string>;
  activeRemoteCheckoutPath: string | null;
  remoteAuthStore: Map<string, AuthMethod>;
  setRemoteOpenSessions: (updater: (prev: Set<string>) => Set<string>) => void;
  onCloseRemoteProject: (entryId: string, projectId: ProjectId) => void;
  onRemoveRemoteProject: (entryId: string, projectId: ProjectId) => void;
  onRemoveRemoteEntry: (entryId: string) => void;
  onAddRemoteProject: (entryId: string) => void;
  onRefreshRemoteGit?: (entryId: string, projectId: ProjectId, projectPath: string) => void;
  onOpenRemoteIde?: (entryId: string, projectPath: string, ide: string) => void;
  onOpenRemoteWorktreeTerminal?: (entryId: string, worktreePath: string, branch: string) => void;
  invokeRemoteGit?: (
    command: string,
    entryId: string,
    extra: Record<string, unknown>,
  ) => Promise<unknown>;
  onRemoteDragEnd?: (entryId: string, draggedId: string, targetId: string) => void;
  setPendingAuthEntry: React.Dispatch<React.SetStateAction<RemoteEntrySession | null>>;
}

// ── Unified context value (combines WSL + Remote) ─────────────────────────

export interface ConnectionProjectContextValue extends WslContextValue, RemoteContextValue {}

// ── Context ───────────────────────────────────────────────────────────────

/**
 * 刻意**不导出**：消费侧一律走 `useConnectionProjectContext`（必在守卫）。
 *
 * 曾经为了让「只读一份派生事实」的 hook 能在无 Provider 下也跑起来而导出过原始 context，
 * 代价是「必须有 Provider」这条不变量对所有消费方失效 —— 空表兜底会让远程项目恒判成
 * 「未鉴权」，静默且无处报错。生产上 AppCenter 恒在 `AppProviders` 的 Provider 内，
 * 兜底本就是死代码；测试要省包装，应该在测试里包 Provider，而不是把不变量降级。
 */
const ConnectionProjectContext = createContext<ConnectionProjectContextValue | null>(null);

export function ConnectionProjectProvider({
  value,
  children,
}: {
  value: ConnectionProjectContextValue;
  children?: React.ReactNode;
}) {
  return (
    <ConnectionProjectContext.Provider value={value}>{children}</ConnectionProjectContext.Provider>
  );
}

export function useConnectionProjectContext() {
  const ctx = useContext(ConnectionProjectContext);
  if (!ctx) {
    throw new Error('useConnectionProjectContext must be used within ConnectionProjectProvider');
  }
  return ctx;
}

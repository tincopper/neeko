/**
 * `useLinearIssues`：Linear 账户级工作项的可用性 + 列表。
 *
 * # 触发条件比 GitLab 窄
 *
 * GitLab 需要「当前单元确实是 GitLab 仓库」；Linear 不看仓库，但**需要密钥已配置**。
 * 探测顺序因此是：读状态（`linear_status`）→ 只有 `connected` 才拉列表。
 * 未配置时直接返回空列表 + 原因，不产生任何网络请求。
 *
 * # 为什么槽位是常量而不是 Workspace key
 *
 * Linear 的 issue 挂在 team/project 上，与 Git 仓库无关 —— 换 worktree 不该换列表。所以它
 * 的「身份槽位」是账户本身（连接状态非空即同一个账户），而不是 `WorkspaceSession#key`。
 * 这不是省略，是**结构差异**：给它塞一个 workspace 会让「换 worktree 就换 issue 列表」
 * 这种不成立的行为看起来成立。
 *
 * # 为什么状态探测与列表分成两段
 *
 * `linear_status` 会验证 keychain 里的密钥（一次 viewer 查询）。把它和列表合并成一次调用，
 * 会让「设置页显示已连接、Tasks 却说未配置」这种分叉无法排查 —— 两处各自读同一份状态，
 * 而不是各存一份。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { linearStatus } from '@/shared/api/integrationsApi';
import { useVisible } from '@/shared/contexts';
import type { IntegrationState } from '@/shared/types';
import { invokeErrorMessage } from '@/shared/utils/invokeError';

import { fetchLinearIssues } from '../providers/linearIssues';
import type { TaskItem } from '../viewModel';

import { useProviderFeed } from './useProviderFeed';

/** 账户级身份槽位：Linear 不看 Workspace，连接成功后始终是同一个槽。 */
const ACCOUNT_SLOT = 'linear:account';

const FALLBACK_ERROR = 'Failed to load Linear issues';

export interface UseLinearIssuesResult {
  /** keychain 里是否有可用密钥（只有 `connected` 才拉列表）。 */
  connected: boolean;
  /** 未连接 / 失败的可读原因（`null` = 正常）。 */
  blockedReason: string | null;
  items: TaskItem[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/** `IntegrationState` → 可读原因（connected 返回 null）。
 *
 * 入参故意收宽：命令未注册（旧后端 / 未 mock 的测试）时 IPC 可能给出 `undefined`。
 * 那种情况下必须渲染「未连接」，而不是在 `undefined.kind` 上抛错把整个面板打白。
 */
function reasonOf(state: IntegrationState | null | undefined): string | null {
  if (state === null || state === undefined) return 'Checking the Linear connection…';
  switch (state.kind) {
    case 'connected':
      return null;
    case 'notConfigured':
      return 'Linear is not connected. Add an API key in Settings → Integrations.';
    case 'invalid':
    case 'error':
      return state.message;
    default:
      return 'Linear connection state is unavailable';
  }
}

export function useLinearIssues(): UseLinearIssuesResult {
  const [state, setState] = useState<IntegrationState | null>(null);
  const [epoch, setEpoch] = useState(0);
  const visible = useVisible();

  useEffect(() => {
    let cancelled = false;
    // 与 Settings 同一份状态命令；`Promise.resolve` 兜住「命令未注册」的测试/旧后端环境。
    Promise.resolve(linearStatus())
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          kind: 'error',
          message: invokeErrorMessage(err, 'Could not read the Linear connection'),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [epoch]);

  const connected = state?.kind === 'connected';

  const fetchPage = useCallback(() => fetchLinearIssues(), []);

  const feed = useProviderFeed<TaskItem>({
    // 未连接时槽位为空 ⇒ 骨架直接早退，不会发请求（与后端「不发匿名请求」同一语义）。
    slot: connected ? ACCOUNT_SLOT : null,
    ready: connected,
    visible,
    fetch: fetchPage,
    fallbackError: FALLBACK_ERROR,
    describeError: invokeErrorMessage,
  });

  const refresh = useCallback(() => setEpoch((current) => current + 1), []);

  /**
   * 刷新同时做两件事：重读连接状态（`epoch`）**并**重拉列表（`feed.refresh`）。
   *
   * 只重拉列表的话，用户在设置页刚连上（或刚断开）时，这里的状态仍是旧的 —— 那正是
   * 「设置页说已连接、Tasks 说未配置」的分叉来源。
   */
  const refreshAll = useCallback(() => {
    refresh();
    feed.refresh();
  }, [refresh, feed]);

  const blockedReason = reasonOf(state);

  return useMemo(
    () => ({
      connected,
      blockedReason,
      items: feed.items,
      loading: feed.loading,
      error: feed.error,
      refresh: refreshAll,
    }),
    [connected, blockedReason, feed, refreshAll],
  );
}

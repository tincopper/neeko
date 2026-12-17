import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { loadFileLineChanges } from '@/features/git/api/fileLineChange';
import { GIT_CHANGED_EVENT } from '@/shared/events';
import { useFileChangedEvent } from '@/shared/hooks/useFileChangedEvent';
import type {
  FileChangedEvent,
  FileLineChange,
  GitChangedEvent,
  GitStatusSnapshot,
} from '@/shared/types';
import { fileRefFromTabPath, pathsContainFile, relativeToRootOrNull } from '@/shared/utils/fileRef';
import { subscribeGitStatusSnapshot } from '@/shared/utils/gitStatusSnapshotBus';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';
import { ProjectId, WorkspaceSession, workspaceRootOf } from '@/shared/utils/workspaceRef';

import { createGitChangeExtensions, setFileLineChangesEffect } from '../git-change';
import { createTrailingDebounce, GIT_REFRESH_DEBOUNCE_MS } from '../utils/trailingDebounce';

interface UseGitChangeEditorParams {
  enabled: boolean;
  projectId: ProjectId | null;
  /** tab.filePath（canonical 绝对或虚拟身份）；fetch 前剥根为仓库相对路径。 */
  filePath: string;
  /** 项目根：剥根基准（worktree 未激活时）+ file-changed 相对路径身份基准。 */
  projectRoot?: string | null;
  /** worktree 路径：激活时优先作剥根基准，且原样透传 get_file_diff。 */
  worktreePath?: string | null;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /** EditorView 挂载 epoch：首拉时 view 尚未创建，epoch 变更后补派发。 */
  editorViewEpoch: number;
  /**
   * 本 tab 是否活动（`FileViewer` 非活动 tab 仍常驻 EditorView）。
   * 隐藏态不拉取、不订阅事件（T3 可见性门）。
   */
  isActive?: boolean;
}

/**
 * tab 身份 → `get_file_diff` 仓库相对路径；不可下发（虚拟身份 / 无根绝对路径 /
 * 不在根下）返回 null（调用方跳过 fetch）。
 *
 * `workspaceRoot` 是**该 tab 所属Workspace的工作树根**（主仓 = 项目根，worktree = 其路径）：
 * 唯一派生点是 `workspaceRootOf(workspace_key, projectRoot)`，调用方不得手写
 * `worktreePath ?? projectRoot` 的等价形态（第二派生点必然漂移）。
 *
 * 身份解析走 `fileRefFromTabPath`（禁止自造字符串归一）；剥根走 `relativeToRootOrNull`
 * （SSOT：是否「在根下」的判定集中在 fileRef，杜绝消费侧另立绝对路径正则）。
 */
function resolveWorkspaceRelativePath(workspaceRoot: string, filePath: string): string | null {
  if (!filePath) return null;
  const ref = fileRefFromTabPath(workspaceRoot, filePath);
  if (ref.kind !== 'fs') return null;
  return relativeToRootOrNull(workspaceRoot, ref.path);
}

/** 主/事件两条路径共用的拉取：失败返回 `[]`（静默），stale 时返回 `null` 表示丢弃。 */
async function loadChanges(
  projectId: ProjectId,
  filePath: string,
  worktreePath: string | null | undefined,
  isStale: () => boolean,
): Promise<readonly FileLineChange[] | null> {
  try {
    const changes = await loadFileLineChanges(
      WorkspaceSession.of(projectId, worktreePath ?? null),
      filePath,
    );
    if (isStale()) return null;
    return changes;
  } catch {
    if (isStale()) return null;
    return [];
  }
}

function buildKey(
  projectId: ProjectId,
  filePath: string,
  worktreePath: string | null | undefined,
  eventTick: number,
): string {
  return `${projectId}|${filePath}|${worktreePath ?? ''}|${eventTick}`;
}

/**
 * Git 行级变更高亮装配：拉取 `get_file_diff`（collapse=false）→ 纯函数推导
 * `FileLineChange[]` → 经 `setFileLineChangesEffect` 写入常驻 StateField。
 *
 * 扩展数组 memo 仅依赖 `enabled`（引用终身稳定）；数据更新一律走 effect，
 * 禁止把行映射数据本身接进 extensions memo（防 reconfigure）。
 *
 * 事件刷新：`git-status-snapshot` / `git-changed` 直接 listen + 去抖重拉；
 * `file-changed` 走共享 `useFileChangedEvent`（单 IPC 订阅 + refcount），
 * `pathsContainFile` 身份命中后汇入同一去抖窗口；卸载解除监听并取消 pending 调度。
 */
export function useGitChangeEditor({
  enabled,
  projectId,
  filePath,
  projectRoot,
  worktreePath,
  editorViewRef,
  editorViewEpoch,
  isActive = true,
}: UseGitChangeEditorParams): Extension[] {
  // 配置级依赖：enabled 翻转才换扩展集（false → [] 完全卸载）
  const extensions = useMemo(() => createGitChangeExtensions(enabled), [enabled]);

  // 最近一次成功拉取：view 晚挂载时按 epoch 补派发，避免首拉丢数据
  const lastChangesRef = useRef<readonly FileLineChange[]>([]);
  const lastKeyRef = useRef<string | null>(null);
  /** 事件去抖后的强制重拉信号（进 main effect key，不进 extensions memo）。 */
  const eventTickRef = useRef(0);
  /**
   * 仅归主拉取 effect：参数/epoch 变更后，in-flight fetch 不得再写缓存。
   * 事件订阅 effect 不得 bump（否则会误杀主路径 in-flight，导致同 key 重拉）。
   */
  const generationRef = useRef(0);
  /** git-events effect 注册的去抖入口；file-changed 共享订阅经此汇入同一窗口。 */
  const scheduleRefreshRef = useRef<() => void>(() => {});

  /**
   * 本 tab 所属**Workspace**的身份：VCS 事件（snapshot / git-changed / file-changed）
   * 一律按 `workspace_key` 定址 —— 同一项目的 worktree 与主仓是两套 HEAD/index/workdir，
   * 只比 `project_id` 会让主仓快照触发 worktree 编辑器的重拉（反之亦然）。
   */
  const workspaceKey = projectId ? WorkspaceSession.of(projectId, worktreePath ?? null).key : null;

  // 单元相对路径的基准（= 该单元工作树根）。唯一派生点：`workspaceRootOf`。
  const workspaceRoot = workspaceKey
    ? workspaceRootOf(workspaceKey, projectRoot ?? '')
    : (projectRoot ?? '');

  // 剥根结果进 deps（原始 filePath / workspaceRoot 的派生），避免两侧各算一套
  const repoRelPath = useMemo(
    () => resolveWorkspaceRelativePath(workspaceRoot, filePath),
    [workspaceRoot, filePath],
  );

  // 主拉取/补派发路径
  useEffect(() => {
    if (!enabled || !projectId || !repoRelPath) {
      lastChangesRef.current = [];
      lastKeyRef.current = null;
      return;
    }
    // 可见性门（T3）：隐藏 tab 不拉取（缓存保留，切回时按同 key 直接补派发）。
    if (!isActive) return;

    const gen = ++generationRef.current;
    const isStale = () => generationRef.current !== gen;
    const key = buildKey(projectId, repoRelPath, worktreePath, eventTickRef.current);

    const dispatch = (changes: readonly FileLineChange[]) => {
      if (isStale()) return;
      editorViewRef.current?.dispatch({
        effects: setFileLineChangesEffect.of(changes),
      });
    };

    void (async () => {
      // 同 key 且 view 刚 epoch 变更 → 只补派发缓存，不重复 fetch
      if (lastKeyRef.current === key) {
        if (editorViewRef.current) dispatch(lastChangesRef.current);
        return;
      }
      const changes = await loadChanges(projectId, repoRelPath, worktreePath, isStale);
      if (changes === null || isStale()) return;
      lastChangesRef.current = changes;
      lastKeyRef.current = key;
      dispatch(changes);
    })();
  }, [enabled, projectId, repoRelPath, worktreePath, editorViewEpoch, editorViewRef, isActive]);

  // git 事件订阅：去抖后重拉并写 field（独立 active 生命周期，不碰 generationRef）
  useEffect(() => {
    if (!enabled || !projectId || !repoRelPath) {
      scheduleRefreshRef.current = () => {};
      return;
    }
    // 可见性门（T3）：隐藏 tab 不订阅 git 事件（切回激活时重建 effect → 重新订阅 + 拉取）。
    if (!isActive) {
      scheduleRefreshRef.current = () => {};
      return;
    }

    let active = true;
    const unlisteners: Array<() => void> = [];

    const forceRefresh = () => {
      if (!active) return;
      void (async () => {
        const changes = await loadChanges(projectId, repoRelPath, worktreePath, () => !active);
        if (changes === null || !active) return;
        lastChangesRef.current = changes;
        // 写入主 effect 同构 key：后续 epoch 补派发命中缓存，不二次 fetch
        lastKeyRef.current = buildKey(projectId, repoRelPath, worktreePath, eventTickRef.current);
        editorViewRef.current?.dispatch({
          effects: setFileLineChangesEffect.of(changes),
        });
      })();
    };

    const debounce = createTrailingDebounce(GIT_REFRESH_DEBOUNCE_MS, () => {
      if (!active) return;
      eventTickRef.current += 1;
      forceRefresh();
    });
    const scheduleRefresh = () => {
      if (!active) return;
      debounce.schedule();
    };
    scheduleRefreshRef.current = scheduleRefresh;

    const onSnapshot = (snapshot: GitStatusSnapshot) => {
      if (snapshot.workspace_key !== workspaceKey) return;
      scheduleRefresh();
    };
    const onGitChanged = (event: { payload: GitChangedEvent }) => {
      if (event.payload.workspace_key !== workspaceKey) return;
      scheduleRefresh();
    };

    const track = (p: Promise<UnlistenFn>) => {
      void p.then((un) => {
        if (!active) {
          safeUnlisten(un)();
          return;
        }
        unlisteners.push(safeUnlisten(un));
      });
    };

    unlisteners.push(subscribeGitStatusSnapshot(onSnapshot));
    track(listen<GitChangedEvent>(GIT_CHANGED_EVENT, onGitChanged));

    return () => {
      active = false;
      scheduleRefreshRef.current = () => {};
      debounce.cancel();
      for (const un of unlisteners) un();
      unlisteners.length = 0;
    };
  }, [enabled, projectId, worktreePath, workspaceKey, repoRelPath, editorViewRef, isActive]);

  // file-changed：共享单 IPC 订阅；按 workspace_key 定址到本单元后汇入 git-events 同一去抖窗口
  const onFileChanged = useCallback(
    (payload: FileChangedEvent) => {
      if (!isActive) return;
      if (!enabled || !projectId || !repoRelPath) return;
      if (payload.workspace_key !== workspaceKey) return;
      // 相对/绝对混合形态由身份所有者归一（watcher 正常发**单元**相对，strip_prefix 失败回退绝对）
      if (!pathsContainFile(workspaceRoot, payload.paths, filePath)) return;
      scheduleRefreshRef.current();
    },
    [isActive, enabled, projectId, workspaceKey, repoRelPath, workspaceRoot, filePath],
  );
  useFileChangedEvent(onFileChanged);

  return extensions;
}

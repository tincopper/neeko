/**
 * Git blame 行尾注释的装配层（数据拉取 + 失效刷新 + 陈旧响应屏障）。
 *
 * ## 门控由组合根表达
 *
 * `enabled` 不在本 hook 里推导：它由 `FileEditor` 用「源码视图 + 文件干净 +
 * 无待决外部修改」合成（见 `design.md` §5）。原因：blame 行号是**磁盘已提交文件**
 * 的行号，dirty 期间缓冲区行号与之错位 —— 隐藏比贴错行诚实。
 *
 * ## 配置纯净
 *
 * 扩展数组只依赖 `enabled`（`createGitBlameExtensions`），数据一律经
 * `setGitBlameEffect` 派发。**禁止**把 `GitBlameLine[]` 接进 extensions memo：
 * 那会触发 `StateEffect.reconfigure` 重建整个扩展世界（丢 lint 等惰性扩展）。
 *
 * ## 刷新口径
 *
 * - 装配 / 光标视图重建（`editorViewEpoch`）/ 文件或 Workspace 变化 → 拉一次；
 * - `git-changed`（commit / checkout / stash 等写操作）命中同一 `workspace_key` → 重拉；
 * - 保存后 `isDirty` 翻转 → 组合根重新 `enabled`，本 hook 重新拉取。
 *
 * 不新增事件名（红线 5）；`git-changed` 是既有常量。
 */
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { useEffect, useMemo, useRef } from 'react';

import { getFileBlame } from '@/features/git/api/gitApi';
import { GIT_CHANGED_EVENT } from '@/shared/events';
import type { GitBlameLine, GitChangedEvent } from '@/shared/types';
import { fileRefFromTabPath, relativeToRootOrNull } from '@/shared/utils/fileRef';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';
import { ProjectId, WorkspaceSession, workspaceRootOf } from '@/shared/utils/workspaceRef';

import { createGitBlameExtensions, setGitBlameEffect } from '../git-blame';
import { createTrailingDebounce, GIT_REFRESH_DEBOUNCE_MS } from '../utils/trailingDebounce';

interface UseGitBlameEditorParams {
  /** 源码视图 + 干净基线 + 无待决外部修改（唯一判据由组合根合成）。 */
  enabled: boolean;
  projectId: ProjectId | null;
  /** tab.filePath（canonical 绝对或虚拟身份）；拉取前剥根为仓库相对路径。 */
  filePath: string;
  /** 项目根：剥根基准（worktree 未激活时）。 */
  projectRoot?: string | null;
  /** worktree 路径：激活时优先作剥根基准，且原样透传命令。 */
  worktreePath?: string | null;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /** EditorView 挂载 epoch：首拉时 view 尚未创建，epoch 变更后补跑。 */
  editorViewEpoch: number;
  /**
   * 本 tab 是否活动（`FileViewer` 非活动 tab 仍常驻 EditorView）。
   * 隐藏态不拉取、不订阅 git 事件（T3 可见性门）；切回激活重新拉一次。
   */
  isActive?: boolean;
}

/**
 * tab 身份 → `get_file_blame` 的仓库相对路径；不可下发返回 null。
 *
 * 剥根走 `fileRefFromTabPath` + `relativeToRootOrNull`（身份判定唯一落点，红线 12）；
 * 基准是**该 tab 所属 Workspace 的工作树根**（`workspaceRootOf` 是唯一派生点）。
 */
function resolveWorkspaceRelativePath(workspaceRoot: string, filePath: string): string | null {
  if (!filePath) return null;
  const ref = fileRefFromTabPath(workspaceRoot, filePath);
  if (ref.kind !== 'fs') return null;
  return relativeToRootOrNull(workspaceRoot, ref.path);
}

/**
 * 取一个文件的 blame；失败 = 空结果（隐藏注释）。
 *
 * **不做**陈旧判定：那只有一个判据，在派发前读世代令牌（见下方两个 effect）。
 * 在这里再判一次会让「判据被删」无法被测试发现（两处互为依据 = 假绿）。
 */
async function loadBlame(
  projectId: ProjectId,
  filePath: string,
  worktreePath: string | null | undefined,
): Promise<readonly GitBlameLine[]> {
  try {
    return await getFileBlame(WorkspaceSession.of(projectId, worktreePath ?? null), filePath);
  } catch {
    return [];
  }
}

export function useGitBlameEditor({
  enabled,
  projectId,
  filePath,
  projectRoot,
  worktreePath,
  editorViewRef,
  editorViewEpoch,
  isActive = true,
}: UseGitBlameEditorParams): Extension[] {
  // 配置级依赖：enabled 翻转才换扩展集（false → [] 完全卸载，widget 随之消失）。
  const extensions = useMemo(() => createGitBlameExtensions(enabled), [enabled]);

  /**
   * 世代令牌：参数 / 门控 / 视图变化后，in-flight 响应不得再写视图。
   * 主拉取与事件刷新共用一个令牌 —— 谁更新谁作废对方，避免「dirty 前的响应
   * 在保存后又贴回来」。
   */
  const generationRef = useRef(0);

  /** 本 tab 所属 Workspace 的身份（事件按它定址，不按裸 projectId）。 */
  const workspaceKey = projectId ? WorkspaceSession.of(projectId, worktreePath ?? null).key : null;

  const workspaceRoot = workspaceKey
    ? workspaceRootOf(workspaceKey, projectRoot ?? '')
    : (projectRoot ?? '');

  const repoRelPath = useMemo(
    () => resolveWorkspaceRelativePath(workspaceRoot, filePath),
    [workspaceRoot, filePath],
  );

  // 主拉取：enabled / 文件 / Workspace / 视图挂载变化时重拉。
  useEffect(() => {
    if (!enabled || !projectId || !repoRelPath || !workspaceKey || editorViewEpoch === 0) {
      return;
    }
    // 可见性门（T3）：隐藏 tab 不拉取（切回激活时由本 effect 重新拉一次）。
    if (!isActive) return;
    const view = editorViewRef.current;
    if (!view) return;

    const gen = ++generationRef.current;
    const isStale = () => generationRef.current !== gen;
    void (async () => {
      const rows = await loadBlame(projectId, repoRelPath, worktreePath);
      if (isStale()) return;
      editorViewRef.current?.dispatch({ effects: setGitBlameEffect.of(rows) });
    })();

    return () => {
      // 门控翻转 / 卸载：作废 in-flight，旧响应不再落到新状态上。
      generationRef.current += 1;
    };
  }, [
    enabled,
    projectId,
    repoRelPath,
    worktreePath,
    workspaceKey,
    editorViewEpoch,
    editorViewRef,
    isActive,
  ]);

  // 写操作后重拉：commit / checkout / stash 会移动 HEAD 或 index，归属随之变化。
  useEffect(() => {
    if (!enabled || !projectId || !repoRelPath || !workspaceKey) return;
    // 可见性门（T3）：隐藏 tab 不订阅 git 事件（切回激活时重新订阅 + 主拉取 effect 重拉）。
    if (!isActive) return;

    let active = true;
    const unlisteners: Array<() => void> = [];

    const refresh = () => {
      if (!active) return;
      const view = editorViewRef.current;
      if (!view) return;
      const gen = ++generationRef.current;
      const isStale = () => !active || generationRef.current !== gen;
      void (async () => {
        const rows = await loadBlame(projectId, repoRelPath, worktreePath);
        if (isStale()) return;
        editorViewRef.current?.dispatch({ effects: setGitBlameEffect.of(rows) });
      })();
    };

    // `git-changed` 在 build / agent 写文件期间高频爆发：与 diff 刷新同一防抖窗
    // （T3：原来每次事件立刻 loadBlame 整文件 blame）。
    const debounce = createTrailingDebounce(GIT_REFRESH_DEBOUNCE_MS, refresh);

    void listen<GitChangedEvent>(GIT_CHANGED_EVENT, (event) => {
      if (event.payload.workspace_key !== workspaceKey) return;
      debounce.schedule();
    }).then((unlisten: UnlistenFn) => {
      if (!active) {
        safeUnlisten(unlisten)();
        return;
      }
      unlisteners.push(safeUnlisten(unlisten));
    });

    return () => {
      active = false;
      generationRef.current += 1;
      debounce.cancel();
      for (const un of unlisteners) un();
      unlisteners.length = 0;
    };
  }, [enabled, projectId, repoRelPath, worktreePath, workspaceKey, editorViewRef, isActive]);

  return extensions;
}

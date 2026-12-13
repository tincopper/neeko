import { useMemo } from 'react';

import { sessionsByUnit } from '@/shared/selectors/liveSessionSelectors';
import { useEditorStore } from '@/shared/store/editorStore';
import {
  parseSessionRefsKey,
  selectDockedOnlySessionRefsKey,
} from '@/shared/store/editorTabSelectors';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import type { SessionView } from '@/shared/types/liveSessions';

/**
 * 按单元分组的会话表（`workspaceKey → 会话列表`）。
 *
 * 侧栏每个项目行 / worktree 行 / 会话子列表都要「本单元的会话」：一次性 O(n) 分组供
 * 所有行共用，避免每行各扫一遍全表（`sessions.filter(...)` 在 N 个单元 × M 条会话下
 * 是 N×M）。分组口径只有 `sessionsByUnit` 一处实现。
 *
 * `useMemo` 的依赖是**快照数组本身**：store 的 `apply` 只在版本前进时替换它，于是同一份
 * 快照下所有订阅者拿到同一个 `Map`，行组件的 memo 才有效。
 *
 * # 为什么还要订阅 editor 布局
 *
 * 「左侧列不列这条会话」不只取决于 live 快照：右侧 dock 里的 Agent Chat / Terminal 是
 * 主会话的辅助工作面，不该在左侧重复出现。这条判据来自 `editorLayout`（tab 在中心还是
 * dock），所以布局变化（把 tab 移进 / 移出侧区）必须让分组重算 —— 只订阅快照的话，
 * 拖动 tab 之后左侧列表会停在旧结果，且**没有任何后端事件**会来纠正它。
 *
 * 订阅的是**原始值字符串**（`selectDockedOnlySessionRefsKey`）：布局对象在无关变更
 * （分屏比例、前台切换）时也会被替换，直接订阅会让每次布局变动都重建 Map。
 */
export function useSessionsByUnit(): Map<string, SessionView[]> {
  const sessions = useLiveSessionsStore((s) => s.sessions);
  const dockedOnlyKey = useEditorStore((s) => selectDockedOnlySessionRefsKey(s));
  return useMemo(
    () => sessionsByUnit(sessions, parseSessionRefsKey(dockedOnlyKey)),
    [sessions, dockedOnlyKey],
  );
}

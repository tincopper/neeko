import { useMemo } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';
import {
  parseActiveSessionRefsKey,
  selectActiveSessionRefsKey,
} from '@/shared/store/editorTabSelectors';
import { useProjectStore } from '@/shared/store/projectStore';
import { useActiveWorkspaceKey } from '@/shared/store/workspaceStore';
import type { SessionRef } from '@/shared/types/liveSessions';

/** 无当前单元（或当前单元没有前台会话）时的共享空结果：重渲染不换引用，行组件 memo 才有效。 */
const NO_ACTIVE_SESSION_REFS: readonly SessionRef[] = [];

/**
 * 「当前前台会话」的**全局唯一派生点**（R8）。
 *
 * `editorStore.editorLayout[tabKey].activeTabId` 是按单元分槽的**局部**事实（切回该单元要
 * 恢复上次前台 tab）。把局部状态直接当「当前」会让切项目 / 切 worktree 之后的旧单元继续
 * 亮着；区分两者的唯一派生点是 `useActiveWorkspaceKey(activeProjectId)`（激活态单源），
 * 热集合恒为 1 个元素（见 `useVisibleWorkspaces`）。
 *
 * 父行让出选中底（`useUnitsWithActiveSession`）与子行 `row-current`（`UnitSessionList`）
 * 都必须消费**这一份** refs，禁止各自再判一次 `workspaceKey === activeKey` —— 那会造出
 * 第二份「当前」判据（R8.2 / 红线 17：不建影子状态）。
 *
 * 订阅面是 `selectActiveSessionRefsKey` 产出的**原始值字符串**（C1）：文件内容回写会替换
 * tab 对象，但会话身份不变 —— 用字符串订阅，编辑器按键不会让侧边栏重算。refs 数组由键
 * 还原，只在身份真的变化时才换引用。
 */
export function useActiveSessionRefs(): readonly SessionRef[] {
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const activeWorkspaceKey = useActiveWorkspaceKey(activeProjectId);
  const refsKey = useEditorStore((s) => selectActiveSessionRefsKey(s, activeWorkspaceKey));

  return useMemo(() => {
    const refs = parseActiveSessionRefsKey(refsKey);
    return refs.length > 0 ? refs : NO_ACTIVE_SESSION_REFS;
  }, [refsKey]);
}

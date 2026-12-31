import type { Tab } from '@/shared/types';
import type { FileTabData } from '@/shared/types/tab';
import {
  fileRefFromTabPath,
  rewriteFilePath,
  sameFile,
  type FileRef,
} from '@/shared/utils/fileRef';
import { savedBaselineOf } from '@/shared/utils/fileTabBaseline';
import { getFileName } from '@/shared/utils/fileTree';

import { dropNavigateGoalFor } from './navigation';
import { runTabCleanup } from './tabCleanup';
import { bumpFileRevision, mergeTabData, replaceFileData } from './tabData';
import type { EditorSliceCreator, EditorStoreState, FileTabMigrationResult } from './types';

function findFileTab(
  state: EditorStoreState,
  projectId: string,
  tabId: string,
): { existing: EditorStoreState['tabs'][string]; target: Tab & { data: FileTabData } } | null {
  const existing = state.tabs[projectId];
  const target = existing?.tabs.find((t) => t.id === tabId);
  if (!existing || !target || target.data.kind !== 'file') return null;
  return { existing, target: target as Tab & { data: FileTabData } };
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

export const createTabDataSlice: EditorSliceCreator<
  Pick<
    EditorStoreState,
    | 'updateTab'
    | 'syncEditorContent'
    | 'markEditorDirty'
    | 'commitSavedContent'
    | 'migrateFileTabPaths'
    | 'clearProjectTabs'
  >
> = (set, get) => ({
  updateTab: (projectId, tabId, partial) =>
    set((state) => {
      const existing = state.tabs[projectId];
      if (!existing) return state;

      const target = existing.tabs.find((t) => t.id === tabId);
      if (!target) return state;

      const updatedData = mergeTabData(target.data, partial);
      // C2：file 内容的写入来自外部（打开 / 重载 / LSP / 保存）—— 递增 revision 让已挂载
      // 编辑器把新文本推入视图。编辑器回写走 syncEditorContent，不经过这里。
      const withRevision = bumpFileRevision(target.data, updatedData, partial);
      const updatedTab: Tab = {
        ...target,
        data: withRevision,
        title: partial.title !== undefined ? partial.title : target.title,
      };

      return {
        tabs: {
          ...state.tabs,
          [projectId]: {
            ...existing,
            tabs: existing.tabs.map((t) => (t.id === tabId ? updatedTab : t)),
          },
        },
      };
    }),

  syncEditorContent: (projectId, tabId, content) =>
    set((state) => {
      const found = findFileTab(state, projectId, tabId);
      if (!found) return state;
      const { existing, target } = found;
      const data = target.data;
      if (data.content.content === content) return state;
      // 首次回写先把「打开即基线」落成具体值：否则后续每次回写都会把上一次内容当基线，
      // 撤销回原样永远判脏。
      const baseline = savedBaselineOf(data);
      const updated: FileTabData = {
        ...data,
        content: { ...data.content, content, size: content.length },
        isDirty: content !== baseline,
        savedContent: baseline,
      };
      return replaceFileData(state, projectId, existing, tabId, updated);
    }),

  markEditorDirty: (projectId, tabId) =>
    set((state) => {
      const found = findFileTab(state, projectId, tabId);
      if (!found || found.target.data.isDirty) return state;
      const { existing, target } = found;
      return replaceFileData(state, projectId, existing, tabId, {
        ...target.data,
        isDirty: true,
      });
    }),

  commitSavedContent: (projectId, tabId, content) =>
    set((state) => {
      const found = findFileTab(state, projectId, tabId);
      if (!found) return state;
      const { existing, target } = found;
      const data = target.data;
      const snapshot = data.content.content;
      // 写盘是一次异步动作：内容为 `content`，但用户在写盘期间可能又输入（快照更新）。
      // 此时**不得**把快照回退成 `content` —— 保留更新后的快照，只把基线推进到 `content`，
      // 脏标记按 R2.3 重新判定。正常路径（快照 == 保存内容）仍然清脏。
      const nextDirty = snapshot !== content;
      if (data.savedContent === content && !nextDirty && snapshot === content) return state;
      return replaceFileData(state, projectId, existing, tabId, {
        ...data,
        // 快照比保存内容新时保持原样（含 size），否则接受保存内容。
        content: nextDirty ? data.content : { ...data.content, content, size: content.length },
        savedContent: content,
        isDirty: nextDirty,
      });
    }),

  migrateFileTabPaths: (tabKey, plan, options) => {
    let result: FileTabMigrationResult = { ok: false, reason: 'no-space' };

    set((state) => {
      const existing = state.tabs[tabKey];
      if (!existing) {
        result = { ok: false, reason: 'no-space' };
        return state;
      }

      // 1a. 路径计划命中的 tab → 新地址（未命中的 tab 一个字段都不碰）。
      //     改写规则唯一：`rewriteFilePath`（段边界 + 形态保持 + 虚拟 FileRef 不参与）。
      //     空地址 tab 不参与路径匹配：`''` 不是任何文件的地址，计划无法选中它。
      const rewrites = new Map<string, string>();
      for (const tab of existing.tabs) {
        if (tab.data.kind !== 'file' || !tab.data.filePath) continue;
        const nextPath = rewriteFilePath(plan, tab.data.filePath);
        if (nextPath === null || nextPath === tab.data.filePath) continue;
        rewrites.set(tab.id, nextPath);
      }

      // 1b. 首次赋址（untitled → Save As）：只有调用方**点名**的无地址 tab 命中 ——
      //     多条 untitled tab 的空地址彼此不可区分，靠路径计划选目标必然选错 / 撞车。
      //     计划本身必须声明「无旧地址」（`oldPath` 为空），否则是普通 Rename，不参与赋址。
      if (options?.assignTabId && !plan.oldPath) {
        const target = existing.tabs.find((tab) => tab.id === options.assignTabId);
        if (target?.data.kind === 'file' && !target.data.filePath) {
          const nextPath = rewriteFilePath(plan, '');
          if (nextPath !== null) rewrites.set(target.id, nextPath);
        }
      }

      if (rewrites.size === 0) {
        result = { ok: true, migrated: 0 };
        return state;
      }

      // 2. 冲突预检（写入前全量判定）：新地址不得与「未受影响 tab」或「另一个受影响 tab」
      //    指向同一文件 —— 否则同一个 FileRef 会被两条 tab 同时代表（重复身份）。
      //    判定走 `sameFile`：相对/绝对/反斜杠形态在此收敛，不做字符串比较。
      const claimed: FileRef[] = [];
      for (const tab of existing.tabs) {
        if (tab.data.kind !== 'file' || rewrites.has(tab.id)) continue;
        // 空地址（untitled 尚无资源地址）不占用任何身份。
        if (!tab.data.filePath) continue;
        claimed.push(fileRefFromTabPath(plan.root, tab.data.filePath));
      }
      for (const nextPath of rewrites.values()) {
        const nextRef = fileRefFromTabPath(plan.root, nextPath);
        if (claimed.some((ref) => sameFile(ref, nextRef))) {
          result = { ok: false, reason: 'conflict' };
          return state;
        }
        claimed.push(nextRef);
      }

      // 3. 单次提交：只改地址与展示字段，id / 布局 / 内容 / 脏状态 / revision 原样。
      const tabs = existing.tabs.map((tab) => {
        const nextPath = rewrites.get(tab.id);
        if (nextPath === undefined || tab.data.kind !== 'file') return tab;
        const fileName = getFileName(nextPath);
        return { ...tab, title: fileName, data: { ...tab.data, filePath: nextPath, fileName } };
      });

      result = { ok: true, migrated: rewrites.size };
      return { tabs: { ...state.tabs, [tabKey]: { ...existing, tabs } } };
    });

    return result;
  },

  clearProjectTabs: (projectId) => {
    const existing = get().tabs[projectId];

    set((state) => {
      const existingTabs = state.tabs[projectId];
      if (!existingTabs) return state;

      return {
        tabs: omitKey(state.tabs, projectId),
        editorLayout: omitKey(state.editorLayout, projectId),
        // 整项目 tab 空间被移除：该项目键下的 goal 一并清除（不限 tabId）。
        ...dropNavigateGoalFor(state, projectId),
      };
    });

    if (existing) {
      for (const tab of existing.tabs) {
        // 整片 tab 空间被拆除：surface 已不存在（布局随空间一起移除）。按中心区
        // 处理 = **保留**会话，由调用方（删单元 / 删项目）按自己的顺序结束进程；
        // 反向（在此结束）会破坏「先关 tab，再删条目」的唯一顺序。
        runTabCleanup(projectId, tab, { surface: 'center' });
      }
    }
  },
});

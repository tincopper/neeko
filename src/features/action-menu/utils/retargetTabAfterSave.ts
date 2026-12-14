import { closeEditorTab } from '@/features/terminal';
import { useEditorStore } from '@/shared/store/editorStore';
import type { FileContent } from '@/shared/types';
import { canonicalFsPath } from '@/shared/utils/fileRef';
import { findFileTabByPath } from '@/shared/utils/fileTabIdentity';

/** Save As 落盘后 tab 身份迁移所需的最小输入。 */
export interface RetargetTabAfterSaveArgs {
  /** 源 tab 空间（主仓 tab space 或 worktree tab space）。 */
  tabKey: string;
  /** 源 tab id（通常是 untitled tab）。 */
  tabId: string;
  /** 保存目标根目录（worktree 激活时为该工作树根，否则项目根）。 */
  saveRoot: string;
  /** `saveNewFile` 返回的仓库相对路径。 */
  relPath: string;
  /** 文件内容：写回 tab 缓存，避免保存后再读一次盘。 */
  content: string;
  /** 关闭确认触发的 Save As：保存成功即关 tab（untitled「保存后关闭」闭环）。 */
  closeAfterSave: boolean | undefined;
}

/**
 * Save As 落盘后，把 tab 的**文件资源地址**迁移到新路径（tab 实例 id 不变）。
 *
 * 为什么三件事必须在**一处**发生（拆开会产生「磁盘已写、tab 地址半新半旧」的中间态）：
 * 1. 目标 FileRef 已作为 tab 打开 → 磁盘已被新内容覆盖，再迁移只会得到同一文件两条 tab
 *    ⇒ 关源 tab、激活既有目标 tab；
 * 2. 否则先写内容语义（`updateTab`），再用**唯一的资源迁移原语**
 *    `migrateFileTabPaths` 迁移地址与标题 —— untitled tab 没有旧地址，`plan.oldPath` 为空
 *    即「首次赋址」，同一原语同时覆盖两种情形；
 * 3. `closeAfterSave` 时保存成功即关 tab（id 稳定，仍用源 `tabId`）。
 *
 * 只依赖 `useEditorStore` 的命令式读取（`getState()`），不绑 React 生命周期 ——
 * Save As 是一次性动作，没有可订阅的渲染状态。
 */
export function retargetTabAfterSave(args: RetargetTabAfterSaveArgs): void {
  const { tabKey, tabId, saveRoot, relPath, content, closeAfterSave } = args;
  const store = useEditorStore.getState();
  const source = store.tabs[tabKey]?.tabs.find((tab) => tab.id === tabId);
  // 没有可迁移的源 tab（已被关闭 / 空间已换）：Save As 的前置条件不成立，静默不动。
  if (!source || source.data.kind !== 'file') return;

  // 新地址恒为 canonical 绝对路径：Save As 根与 saveNewFile 的 Workspace 寻址同源
  const canonicalPath = canonicalFsPath(saveRoot, relPath);

  const target = findFileTabByPath(store.tabs[tabKey]?.tabs ?? [], saveRoot, canonicalPath);
  if (target && target.id !== tabId) {
    closeEditorTab(tabKey, tabId);
    store.activateTab(tabKey, target.id);
    return;
  }

  // 内容语义（Save As 既有行为）：新内容即基线、脱离 untitled、按显式模式展示。
  store.updateTab(tabKey, tabId, {
    isDirty: false,
    isUntitled: false,
    initialPreviewMode: undefined,
    content: {
      path: canonicalPath,
      content,
      size: content.length,
      is_binary: false,
    } satisfies FileContent,
  });

  // 地址迁移走唯一原语（不改 tab.id / 布局）：untitled tab 没有旧地址，
  // 由 `assignTabId` 点名首次赋址（空地址无法被路径计划区分，见 store 注释）。
  const migration = store.migrateFileTabPaths(
    tabKey,
    {
      root: saveRoot,
      oldPath: source.data.filePath,
      newPath: canonicalPath,
      recursive: false,
    },
    { assignTabId: tabId },
  );
  if (!migration.ok) {
    // 目标冲突已在上方按 FileRef 预检过，这里只可能是并发 stale 状态；
    // 地址写入只有 `migrateFileTabPaths` 一个入口，不在此处补写（不造第二份归一）。
    console.warn(
      `[retargetTabAfterSave] file resource migration failed (${migration.reason}); tab=${tabId}`,
    );
  }

  if (closeAfterSave) {
    // 经 terminal 门面关闭，保证 PTY 回收等清理与其它关闭路径一致。
    closeEditorTab(tabKey, tabId);
  } else {
    store.activateTab(tabKey, tabId);
  }
}

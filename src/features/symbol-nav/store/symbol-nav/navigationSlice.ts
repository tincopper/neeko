import {
  loadDefinitionTargetContent,
  showNavigationFailure,
} from '@/features/lsp/api/definitionTarget';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
import { openExternalReadOnlyFile, openProjectFile } from '@/features/quick-open';
import { useProjectStore } from '@/shared/store/projectStore';
import { relativeToRootOrNull } from '@/shared/utils/fileRef';
import { isJdtUri } from '@/shared/utils/jdt';

import type { SymbolNavSliceCreator, SymbolNavState } from './types';

export const createNavigationSlice: SymbolNavSliceCreator<
  Pick<SymbolNavState, 'moveSelection' | 'confirm'>
> = (set, get) => ({
  moveSelection: (delta) => {
    const { items, selectedIndex } = get();
    if (items.length === 0) return;
    const next = (selectedIndex + delta + items.length) % items.length;
    set({ selectedIndex: next });
  },

  confirm: async () => {
    const {
      items,
      selectedIndex,
      projectId,
      open,
      mode,
      navigateTarget,
      navigateLocation,
      languageId,
    } = get();
    if (!open || !projectId || items.length === 0) {
      get().close();
      return;
    }
    const item = items[selectedIndex];
    if (!item) return;
    get().close();
    // workspaceSymbols 模式：项目内/外/JDT 目标一律走注入的 editor 导航端口
    //（统一处理 FileRef 身份、只读、origin 与 JDT virtualUri）；缺端口时不退回读盘路径。
    if (mode === 'workspaceSymbols') {
      if (item.location && navigateLocation) {
        await navigateLocation(item.location);
      } else {
        showNavigationFailure('read-failed');
      }
      return;
    }
    // implementations 模式：目标可能是项目外只读文件 / `jdt://` 虚拟文档，
    // 走注入的 NavigateGoal 通道（不新建导航通道，也不退回读盘式打开）。
    if (navigateTarget && item.target) {
      await navigateTarget(item.target);
      return;
    }
    // findUsages 模式：项目内仍走 openProjectFile（既有行为）；项目外 / `jdt://`
    // 目标走注入的导航端口（editor 域统一打开：只读 + origin + preauth 兜底读）。
    if (item.location) {
      const projectPath =
        useProjectStore.getState().projects.find((p) => p.id === projectId)?.path ?? '';
      const inProject =
        !isJdtUri(item.location.uri) && relativeToRootOrNull(projectPath, item.filePath) !== null;
      if (!inProject) {
        if (navigateLocation) {
          await navigateLocation(item.location);
          return;
        }
        // 无注入端口时的兜底（测试 / 其他调用方）：走 loadDefinitionTargetContent 外部只读通道。
        const lid = languageId ?? '';
        const loaded = await loadDefinitionTargetContent(
          projectId,
          projectPath,
          lid,
          item.location.uri,
        );
        if (loaded.kind === 'unavailable') {
          await useExternalRootsStore.getState().ensure(projectPath, lid);
          const hint = useExternalRootsStore.getState().unavailableHint(projectPath, lid);
          if (hint) showNavigationFailure(loaded.reason, hint);
          else showNavigationFailure(loaded.reason);
          return;
        }
        if (loaded.kind === 'external-readonly') {
          if (isJdtUri(item.location.uri)) {
            // jdt 虚拟目标只有导航端口建得对（readOnly + virtualUri）；无端口时不误走读盘。
            showNavigationFailure('read-failed');
            return;
          }
          const origin =
            useExternalRootsStore.getState().classify(projectPath, lid, item.filePath) ?? undefined;
          await openExternalReadOnlyFile({
            projectId,
            filePath: item.filePath,
            line: item.line,
            column: item.column,
            origin,
          });
          return;
        }
      }
    }
    await openProjectFile({
      projectId,
      filePath: item.filePath,
      line: item.line,
      column: item.column,
    });
  },
});

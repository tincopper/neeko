import { useEffect } from 'react';

import { useAppViewStore } from '@/shared/store/appViewStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import {
  serializeOpenPagesSnapshot,
  writeOpenPagesSnapshot,
} from '@/shared/utils/openPagesSnapshot';

/**
 * 页面快照的**唯一写者**：订阅编辑器布局与中心路由，防抖后写 localStorage。
 *
 * # 只在恢复完成之后安装
 *
 * 启动期的 store 是空的。如果这里在恢复之前就开始订阅并写盘，一次无关的状态变化就会用
 * 空快照覆盖用户上次的页面。`enabled` 由 `useOpenPagesRestore` 的 `restored` 给出。
 *
 * # 只保存「页面结构」
 *
 * 序列化在 `openPagesSnapshot.ts`：它按 tab kind 裁剪字段，内容 / 脏标记 / 一次性恢复目标
 * 全部丢弃。因此这里不需要、也不允许自己拼 DTO。
 *
 * # 去重
 *
 * 只有序列化结果与**上次成功写入**的字符串不同才写。文件内容回写会高频触发订阅，
 * 但快照结构往往没变 —— 少写一次就少一次主线程 JSON 编码与 localStorage 同步 IO。
 */
const PERSIST_DEBOUNCE_MS = 500;

export interface UseOpenPagesPersistenceOptions {
  /** 恢复流程已结束（含无快照 / 降级）。 */
  enabled: boolean;
}

export function useOpenPagesPersistence({ enabled }: UseOpenPagesPersistenceOptions): void {
  useEffect(() => {
    if (!enabled) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastWritten: string | null = null;

    const flush = () => {
      timer = null;
      const editor = useEditorStore.getState();
      let json: string;
      try {
        json = JSON.stringify(
          serializeOpenPagesSnapshot({
            tabs: editor.tabs,
            editorLayout: editor.editorLayout,
            appView: useAppViewStore.getState().appView,
          }),
        );
      } catch (error) {
        reportFrontendError('openPages.serialize', error);
        return;
      }
      if (json === lastWritten) return;
      // storage 边界自己会吞错，但这里再包一层：写入发生在定时器回调里，
      // 抛出去就是未捕获异常（而一次快照没存上不该有任何用户可见后果）。
      try {
        if (writeOpenPagesSnapshot(json)) lastWritten = json;
      } catch (error) {
        reportFrontendError('openPages.write', error);
      }
    };

    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, PERSIST_DEBOUNCE_MS);
    };

    const unsubscribeEditor = useEditorStore.subscribe(schedule);
    const unsubscribeAppView = useAppViewStore.subscribe(schedule);

    return () => {
      unsubscribeEditor();
      unsubscribeAppView();
      if (timer) clearTimeout(timer);
      timer = null;
    };
  }, [enabled]);
}

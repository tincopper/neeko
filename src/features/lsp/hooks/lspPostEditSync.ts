/**
 * LSP `didChange` 同步的停顿调度（T3，2026-12-16）。
 *
 * 之前由 `@codemirror/lsp-client` 的 `autoSync` 插件自持 500ms `setTimeout`：与
 * 语法派生（300ms）、hierarchy 查询（400ms）各自独立醒来，一次编辑 3 个窗口。
 * 现在改为登记进 per-view 的 `postEditScheduler`（统一 `POST_EDIT_WINDOW_MS` 窗口，
 * 最低优先级 `10`：LSP 同步 → 语法派生 → hierarchy 查询），并沿用 IME 组字延后语义
 * （组字中文本未确认，`didChange` 无稳定语义；settle 后补一次）。
 */
import { LSPPlugin } from '@codemirror/lsp-client';
import type { Extension } from '@codemirror/state';
import { type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import {
  isEditorCompositionActive,
  isEditorCompositionUpdate,
  onEditorCompositionSettled,
} from '@/features/editor/api/editorComposition';
import { postEditSchedulerFor } from '@/shared/utils/postEditScheduler';

/** 本任务优先级：最低数值 → 编辑停顿后最先跑（hierarchy 查询要靠它先把文档送到服务器）。 */
export const LSP_SYNC_TASK_PRIORITY = 10;

let lspSyncTaskSeq = 0;

/**
 * 编辑停顿后触发 `plugin.client.sync()`（→ `textDocument/didChange`）。
 * 替换 lsp-client 的 `autoSync`（见 `lspServerDiagnostics` 的 `editorExtension` 覆盖）。
 */
export function lspPostEditSync(): Extension {
  const taskId = `lsp-sync:${++lspSyncTaskSeq}`;
  return ViewPlugin.fromClass(
    class {
      private readonly unregister: () => void;
      private readonly unsubscribeSettle: () => void;
      private pendingComposition = false;

      constructor(private readonly view: EditorView) {
        const scheduler = postEditSchedulerFor(view);
        this.unregister = scheduler.register({
          id: taskId,
          priority: LSP_SYNC_TASK_PRIORITY,
          run: () => {
            const plugin = LSPPlugin.get(this.view);
            if (!plugin) return;
            try {
              plugin.client.sync();
            } catch {
              // 视图销毁竞态：忽略。
            }
          },
        });
        this.unsubscribeSettle = onEditorCompositionSettled(view, () => {
          if (!this.pendingComposition) return;
          this.pendingComposition = false;
          scheduler.schedule(taskId);
        });
      }

      update(update: ViewUpdate): void {
        if (!update.docChanged) return;
        const scheduler = postEditSchedulerFor(update.view);
        if (isEditorCompositionActive(update.view) || isEditorCompositionUpdate(update)) {
          this.pendingComposition = true;
          scheduler.unschedule(taskId);
          return;
        }
        scheduler.schedule(taskId);
      }

      destroy(): void {
        this.unregister();
        this.unsubscribeSettle();
      }
    },
  );
}

import type { LSPClient } from '@codemirror/lsp-client';
import type { Extension } from '@codemirror/state';
import { type EditorView, ViewPlugin } from '@codemirror/view';

import { onEditorCompositionSettled } from '@/features/editor/api/editorComposition';

type SyncableClient = Pick<LSPClient, 'sync'>;

/**
 * 组字结束 → 对共享 LSP client 补一次同步。
 *
 * 为什么需要：`@codemirror/lsp-client` 的 `DefaultWorkspace.syncFiles()` 在组字期间跳过
 * 正在组字的文档（见 `patches/@codemirror__lsp-client@6.2.5.patch`），其 pending
 * ChangeSet 会一直留在 `plugin.unsyncedChanges`。如果用户选完字后不再输入，上游 500ms
 * autoSync 早已在组字期间到期过，最终文本就永远不发送。本扩展在 settle 边沿补一次
 * `client.sync()`，把最终累计 ChangeSet 发出去（只发一次；其他文件按各自状态同步）。
 *
 * 状态归属：订阅按 **EditorView 实例**挂载/卸载，不持有文本、不使用全局单槽；
 * 共享 client 的生命周期仍归 `lspClientManager` 的引用计数池。
 */
export function lspSyncAfterComposition(client: SyncableClient): Extension {
  return ViewPlugin.fromClass(
    class {
      private readonly unsubscribe: () => void;

      constructor(readonly view: EditorView) {
        this.unsubscribe = onEditorCompositionSettled(view, () => {
          // 视图销毁后不得再操作共享 client（该文件已 didClose）。
          if (!view.dom.isConnected) return;
          client.sync();
        });
      }

      destroy(): void {
        this.unsubscribe();
      }
    },
  );
}

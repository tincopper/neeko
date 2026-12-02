import type { Transport } from '@codemirror/lsp-client';
// eslint-disable-next-line no-restricted-imports -- invoke is needed for Tauri IPC calls to LSP backend
import { invoke } from '@tauri-apps/api/core';
import type { UnlistenFn } from '@tauri-apps/api/event';

import { resolveEditorViewFromUri } from '@/features/editor/api/editorViews';
import { LSP_APPLY_EDIT_EVENT, LSP_DIAG_EVENT } from '@/shared/events';

import { applyWorkspaceEdit, targetUrisOf, type LspWorkspaceEdit } from '../hooks/lspWorkspaceEdit';
import { isVirtualDocLifecycleMessage } from '../jdt/jdtUtils';
import { subscribeLspProjectEvent } from '../lspEventStream';
import type { LspDiagnosticsEvent } from '../types';

import {
  rememberPendingCompletionId,
  summarizeCompletionDiagnostics,
  summarizeCompletionRequest,
  summarizeLifecycleMessage,
} from './lspCompletionProbe';

/** 服务端 `workspace/applyEdit` 的转发载荷（身份在载荷里，事件名是常量）。 */
interface LspApplyEditEvent {
  projectPath: string;
  languageId: string;
  edit: LspWorkspaceEdit;
}

/**
 * JSON-RPC 消息的请求 id（`number | string`）；通知 / 畸形载荷 → `null`。
 *
 * **禁止用 falsy 判断**：`id: 0` 是合法请求 id（客户端从 0 开始发号），
 * `if (!id)` 会把它当成「无 id」而静默丢掉归属 —— 该请求只能挂到 15s 超时。
 */
function messageIdOf(message: string): string | number | null {
  try {
    const id = (JSON.parse(message) as { id?: unknown }).id;
    return typeof id === 'number' || typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Bridges @codemirror/lsp-client to Neeko's Rust LSP backend via Tauri IPC.
 *
 * - `send()` fires an async Tauri invoke; responses are delivered
 *   asynchronously through `subscribe` handlers.
 * - Server→client notifications (diagnostics) are received via Tauri
 *   events, converted to JSON-RPC, and forwarded to the client.
 */
export class TauriLspTransport implements Transport {
  private handlers = new Set<(value: string) => void>();
  private unlistenDiag: UnlistenFn | null = null;
  private unlistenApplyEdit: UnlistenFn | null = null;
  private subscribed = false;
  /** 已销毁：此后 `send()` 一律丢弃（见 `send()` 注释）。 */
  private destroyed = false;
  /** DEV 探针：在途 completion 请求 id（响应回来时据此识别并摘要）。 */
  private pendingCompletionIds = new Set<string | number>();
  constructor(
    private projectPath: string,
    private languageId: string,
  ) {}

  /**
   * Send a JSON-RPC message to the LSP server (via Rust backend).
   * Responses come back through the subscribe handler, not synchronously.
   */
  send(message: string): void {
    // 已销毁的 transport 必须是**哑的**：destroy() 只清订阅，若不设闸，一个仍被
    // 插件的僵尸 client 能继续把 didOpen/didChange 写进后端**仍然活着**的会话
    // （会话按 project+language 复用），用自己那套版本号覆盖真实文档状态 ——
    // 实测症状：服务器报 `duplicate DidOpenTextDocument` 后停止分析该文档。
    if (this.destroyed) {
      if (import.meta.env.DEV) {
        console.info(`[LSP-probe] send after destroy ignored (${this.languageId})`);
      }
      return;
    }
    // 虚拟文档（jdtls 的 `jdt://` 类文件）不参与 LSP 文档生命周期——对齐
    // vscode-java：content-provider 文档不发 didOpen/didChange/didClose，
    // server 端从 uri 原生解析 IClassFile。发出去反而让 jdtls 把它当未知文档。
    if (isVirtualDocLifecycleMessage(message)) {
      return;
    }
    // 文档同步探针（仅 DEV）：补全前必须能看到 didChange（否则服务器文本停在打开那一刻）。
    if (import.meta.env.DEV) {
      const lifecycle = summarizeLifecycleMessage(message);
      if (lifecycle) console.info(`[LSP-probe] ⇐ ${lifecycle} (${this.languageId})`);
    }
    // 自动导包探针（仅 DEV）：记录在途请求 id，响应侧据此打印「服务端是否给了
    // additionalTextEdits」——这是「接受补全后 import 不落」的分叉点。
    if (import.meta.env.DEV && message.includes('"textDocument/completion"')) {
      console.info('[LSP] ⇒ completion request', summarizeCompletionRequest(message));
      try {
        const id = (JSON.parse(message) as { id?: string | number }).id;
        if (id != null) rememberPendingCompletionId(this.pendingCompletionIds, id);
      } catch {
        // 非 JSON 载荷：忽略探针，不影响调用。
      }
    }
    // 归属知识在这里：请求 id 只有本层看得到（invoke 的返回值 / 异常不带它）。
    // 只在**失败路径**解析：didChange 全量同步可达数 MB，逐条 `JSON.parse` 是白付的
    // 主线程成本。
    invoke<string>('lsp_transport', {
      projectPath: this.projectPath,
      languageId: this.languageId,
      message,
    })
      .then((response) => {
        // Empty response ("{}") means it was a notification — no response expected
        if (response && response !== '{}') {
          this.probeCompletionResponse(response);
          for (const h of this.handlers) {
            h(response);
          }
        }
      })
      .catch((err) => {
        // DEV 探针：失败的请求不会回包，其 id 再也匹配不上 —— 清掉避免集合无界增长。
        this.pendingCompletionIds.clear();
        // 只落日志：用户可见面是状态栏 chip + View Logs（后端 `lsp-session` error
        // 事件驱动）。这里再发一条通知 = 同一次失败的两个提示（2026-12-02 真机：
        // `LSP Connection Error` 与全局 `Frontend Error` 内容逐字相同）。
        console.error('[TauriLspTransport] send error:', err);
        const requestId = messageIdOf(message);
        // 通知没有响应通道：合成 `id: null` 的 error 响应只会让客户端
        // warn「response for non-existent request null」。
        if (requestId == null) return;
        // I1 + I2：失败必须**按原 id** 归属。`id: null` 对请求非法 ——
        // lsp-client 按 `r.id == value.id` 匹配，匹配不到就把该请求挂到自己的
        // 15s 超时才抛出裸 `Request timed out`（真实原因丢失）。
        const errorResponse = JSON.stringify({
          jsonrpc: '2.0',
          id: requestId,
          error: { code: -32603, message: String(err) },
        });
        for (const h of this.handlers) {
          h(errorResponse);
        }
      });
  }

  /**
   * 自动导包探针（仅 DEV）：若响应属于一个在途 completion 请求，打印
   * 「服务端是否给了 additionalTextEdits」——0 即服务端未提供（服务器侧），
   * >0 而 import 仍不落即客户端应用层（补丁/渲染层）问题。
   */
  private probeCompletionResponse(response: string): void {
    if (!import.meta.env.DEV || this.pendingCompletionIds.size === 0) return;
    let parsed: { id?: string | number; result?: unknown };
    try {
      parsed = JSON.parse(response) as { id?: string | number; result?: unknown };
    } catch {
      return;
    }
    if (parsed.id == null || !this.pendingCompletionIds.delete(parsed.id)) return;
    const summary = summarizeCompletionDiagnostics(parsed.result);
    console.info(
      `[LSP-probe] completion response: ${summary.total} items, ` +
        `with-additionalTextEdits=${summary.withAdditionalEdits}, ` +
        `import-candidates=${summary.importCandidates.length}`,
      summary.samples,
      summary.importCandidates,
    );
  }

  subscribe(handler: (value: string) => void): void {
    // `destroy()` 之后再订阅不得注册监听（同步订阅后没有 `.then` 里的判活分支兜住）：
    // 否则句柄无人持有 ⇒ hub 引用计数永不归零 ⇒ 监听器永久泄漏。
    if (this.destroyed) return;
    this.handlers.add(handler);
    // Guard against double-call: only register Tauri listeners once
    if (this.subscribed) return;
    this.subscribed = true;

    // 事件名是**常量**（`LSP_DIAG_EVENT`），跨项目路由由 hub 按 `payload.projectPath`
    // 完成；订阅同步返回，不存在 in-flight 注销竞态。
    // Rust 侧只发 {uri, diagnostics, version} 裸载荷；lsp-client 按 JSON-RPC method 路由
    // 消息——必须补全信封，否则通知被静默丢弃（「有诊断、无波浪线」的根因）。
    this.unlistenDiag = subscribeLspProjectEvent<LspDiagnosticsEvent>(
      LSP_DIAG_EVENT,
      this.projectPath,
      ({ uri, diagnostics, version }) => {
        this.handlers.forEach((h) =>
          h(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'textDocument/publishDiagnostics',
              params: {
                uri,
                diagnostics,
                // `version` 决定 lsp-client 的版本门是否生效（诊断坐标属于哪一版文本）。
                // Rust 侧序列化 `Option<i64>` 会给出显式 `null`，而 lsp-client 的门是
                // `params.version != null && ...` —— 显式 `null` 与"字段缺失"等价（都是
                // 不拦截），但显式 `undefined` 会让 JSON.stringify 丢掉该字段，语义更清楚。
                ...(version == null ? {} : { version }),
              },
            }),
          ),
        );
      },
    );

    // 不订阅服务端 work-done 进度通道：`@codemirror/lsp-client` 的 dist 内没有任何
    // 消费点（实测零命中），那个转发只是每个 transport 多订阅一次事件。Rust 侧的
    // `LSP_PROGRESS_EVENT` 事件**保留**，由 `lspStore` 的 busy 投影消费。

    // 服务端请示的 `workspace/applyEdit`（Rust 侧已回 `{applied:true}`）：这里真正落
    // 编辑。按 languageId 分流 —— 同一 project 下每种语言各有一个 transport，
    // 不分流会把 Go 的编辑当成 Rust 的重复应用（`projectPath` 已由 hub 过滤）。
    this.unlistenApplyEdit = subscribeLspProjectEvent<LspApplyEditEvent>(
      LSP_APPLY_EDIT_EVENT,
      this.projectPath,
      (payload) => {
        if (!payload || payload.languageId !== this.languageId) return;
        // 每个目标文件一次 dispatch：文件内多 edit 仍是单事务（单步撤销）
        for (const uri of targetUrisOf(payload.edit)) {
          applyWorkspaceEdit(payload.edit, uri, resolveEditorViewFromUri);
        }
      },
    );
  }

  unsubscribe(handler: (value: string) => void): void {
    this.handlers.delete(handler);
  }

  /** Clean up all event listeners（此后 `send()` 变为 no-op）。 */
  destroy(): void {
    this.destroyed = true;
    this.handlers.clear();
    // 订阅是同步的：句柄立刻可用，直接注销（hub 内部已包 `safeUnlisten`）。
    if (this.unlistenDiag) {
      this.unlistenDiag();
      this.unlistenDiag = null;
    }
    if (this.unlistenApplyEdit) {
      this.unlistenApplyEdit();
      this.unlistenApplyEdit = null;
    }
  }
}

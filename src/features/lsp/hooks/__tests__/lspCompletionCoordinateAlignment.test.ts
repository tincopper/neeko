/**
 * 补全结果坐标对齐回归（2026-12-19 现场：`Position 16 is out of range for changeset of length 15`）。
 *
 * 真实链路：`autocompletion` → `createThemedCompletionSource` → 上游 `serverCompletionSource`
 * → `LSPClient` → 编辑器 `accept()` 把返回 range 经请求期间的 transactions 映射到当前文档。
 *
 * 触发条件：源级自持去抖使 `context`（`CompletionContext` 捕获的 state/pos）比实际发送
 * `textDocument/completion` 时的文档更旧 —— 服务器按新文档返回 `textEdit.range`，
 * `completionResultRange(context, result)` 却按旧文档换算出越界偏移，随后 `mapPos` 抛错。
 * 这里用真实 autocomplete / lsp-client + 桩 transport 复现「输入停顿 130ms 后继续敲字」，
 * 要求补全正常激活且接受结果落在正确位置。
 */
import { completionStatus, currentCompletions } from '@codemirror/autocomplete';
import { LSPClient, type Transport } from '@codemirror/lsp-client';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';

import { createThemedServerCompletion } from '../lspCompletionInfoRenderer';

interface SentMessage {
  id?: number;
  method?: string;
  params?: {
    position?: { line: number; character: number };
    textDocument?: { uri?: string };
    contentChanges?: { text?: string }[];
  };
  result?: unknown;
}

/** 冒充语言服务器：记录文本同步、按「当前已同步文本」返回 gopls 风格的补全项。 */
class CompletionStubTransport implements Transport {
  sent: SentMessage[] = [];
  completionRequests: { position?: { line: number; character: number } }[] = [];
  private handlers = new Set<(value: string) => void>();
  private syncedText = '';

  send(message: string): void {
    const parsed = JSON.parse(message) as SentMessage;
    this.sent.push(parsed);
    if (parsed.method === 'textDocument/didOpen') {
      this.syncedText =
        (parsed.params as { textDocument?: { text?: string } } | undefined)?.textDocument?.text ??
        '';
    }
    if (parsed.method === 'textDocument/didChange') {
      this.syncedText = parsed.params?.contentChanges?.at(-1)?.text ?? this.syncedText;
    }
    if (parsed.method === 'initialize' && parsed.id != null) {
      queueMicrotask(() =>
        this.receive({
          jsonrpc: '2.0',
          id: parsed.id,
          result: {
            capabilities: {
              positionEncoding: 'utf-16',
              textDocumentSync: { openClose: true, change: 2, save: {} },
              completionProvider: {},
            },
          },
        }),
      );
      return;
    }
    if (parsed.method === 'textDocument/completion' && parsed.id != null) {
      this.completionRequests.push(parsed.params ?? {});
      const lastLine = this.syncedText.split('\n').at(-1) ?? '';
      queueMicrotask(() =>
        this.receive({
          jsonrpc: '2.0',
          id: parsed.id,
          result: {
            isIncomplete: false,
            items: [
              {
                label: 'func',
                kind: 14,
                preselect: true,
                sortText: '00000',
                filterText: 'func',
                insertTextFormat: 2,
                textEdit: {
                  range: {
                    start: { line: 2, character: 0 },
                    end: { line: 2, character: lastLine.length },
                  },
                  newText: 'func',
                },
              },
            ],
          },
        }),
      );
    }
  }

  subscribe(handler: (value: string) => void): void {
    this.handlers.add(handler);
  }

  unsubscribe(handler: (value: string) => void): void {
    this.handlers.delete(handler);
  }

  receive(value: unknown): void {
    const text = JSON.stringify(value);
    for (const handler of this.handlers) handler(text);
  }
}

const URI =
  'file:///Users/tomgs/workspaces/go_space/tomgs-go/learning-algorithms/07_tree/xxx_test.go';
const INITIAL_DOC = 'package tree\n\n';

describe('补全结果坐标对齐：输入停顿后继续打字不得越界', () => {
  const views: EditorView[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const view of views.splice(0)) view.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('停顿跨过去抖窗口后继续输入：补全必须正常激活（旧实现抛 Position out of range）', async () => {
    const transport = new CompletionStubTransport();
    const client = new LSPClient({
      extensions: [createThemedServerCompletion()],
      timeout: 120_000,
      rootUri: 'file:///Users/tomgs/workspaces/go_space/tomgs-go',
    });
    client.connect(transport);

    const view = new EditorView({
      state: EditorState.create({
        doc: INITIAL_DOC,
        extensions: [client.plugin(URI, 'go')],
      }),
      parent: document.body,
    });
    views.push(view);
    await flushMicrotasks(12);

    const typeChar = (ch: string): void => {
      const pos = view.state.doc.length;
      view.dispatch({
        changes: { from: pos, insert: ch },
        selection: { anchor: pos + ch.length },
        userEvent: 'input.type',
      });
    };

    // 敲 f → 停顿 130ms（跨过上游 100ms 激活窗口与 120ms 输入延迟之间的竞态带）→ 再敲 u。
    typeChar('f');
    await vi.advanceTimersByTimeAsync(130);
    typeChar('u');
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks(20);

    expect(view.state.doc.toString()).toBe('package tree\n\nfu');
    expect(completionStatus(view.state)).toBe('active');
    expect(currentCompletions(view.state).map((c) => c.label)).toContain('func');
  });
});

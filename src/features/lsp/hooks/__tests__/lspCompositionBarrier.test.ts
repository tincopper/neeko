/**
 * IME 组字期的 LSP 边界（子任务 `editor-ime-lsp-barrier`）。
 *
 * 覆盖三件事：
 * 1. 应用层入口（completion / hover）在组字期不进入上游 `sync()` + request；
 * 2. settle 边沿对 shared client 补一次同步；
 * 3. 被 patch 的 `DefaultWorkspace.syncFiles()` 跳过组字文件、保留 pending ChangeSet，
 *    其他文件照常同步，组字结束后最终文本只发一次。
 */
import { CompletionContext } from '@codemirror/autocomplete';
import { LSPClient, showSignatureHelp, signatureHelp } from '@codemirror/lsp-client';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  editorCompositionGate,
  waitForEditorComposition,
} from '@/features/editor/api/editorComposition';

import { createThemedCompletionSource } from '../lspCompletionInfoRenderer';
import { lspSyncAfterComposition } from '../lspCompositionSync';
import { hoverRequest } from '../lspHoverExtension';

const views: EditorView[] = [];

function makeView(extensions: unknown[] = [editorCompositionGate]): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc: '', extensions: extensions as never }),
  });
  document.body.appendChild(view.dom);
  views.push(view);
  return view;
}

function composition(type: 'compositionstart' | 'compositionend'): CompositionEvent {
  return new CompositionEvent(type, { bubbles: true, data: '' });
}

function compose(view: EditorView, insert: string): void {
  view.dispatch({
    changes: { from: view.state.doc.length, insert },
    userEvent: 'input.type.compose',
  });
}

async function settleFrame(): Promise<void> {
  await Promise.resolve();
  vi.advanceTimersByTime(32);
  await Promise.resolve();
}

interface SentMessage {
  method?: string;
  params?: { textDocument?: { uri?: string }; contentChanges?: { text: string }[] };
}

function makeRealClient(): { client: LSPClient; sent: SentMessage[] } {
  const sent: SentMessage[] = [];
  const transport = {
    send: (message: string) => sent.push(JSON.parse(message) as SentMessage),
    subscribe: () => {},
    unsubscribe: () => {},
  };
  const client = new LSPClient({});
  // 跳过 initialize 握手：本测试只关心同步与请求边界，不关心协议握手。
  const internals = client as unknown as {
    transport: unknown;
    initializing: Promise<null>;
    serverCapabilities: unknown;
    supportSync: number;
  };
  internals.transport = transport;
  internals.initializing = Promise.resolve(null);
  internals.serverCapabilities = {
    textDocumentSync: 2,
    signatureHelpProvider: {},
    completionProvider: {},
  };
  internals.supportSync = 2;
  return { client, sent };
}

function didChangeUris(sent: SentMessage[]): string[] {
  return sent
    .filter((m) => m.method === 'textDocument/didChange')
    .map((m) => m.params?.textDocument?.uri ?? '');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
});

describe('completion / hover 组字门控', () => {
  it('组字中 completion 源直接返回 null（不进入上游 sync/request）；非组字仍会请求', async () => {
    const { client, sent } = makeRealClient();
    const uri = 'file:///c.ts';
    const view = makeView([editorCompositionGate, client.plugin(uri, 'typescript')]);
    await Promise.resolve();
    sent.length = 0;

    const context = () => new CompletionContext(view.state, view.state.doc.length, true, view);

    // 正对照：非组字时上游会 sync 并发 completion —— 证明本调用确实可达请求路径。
    const normal = createThemedCompletionSource(context());
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.some((m) => m.method === 'textDocument/completion')).toBe(true);
    void normal;

    // 组字中：应用层必须在调用标准源之前拦截。
    sent.length = 0;
    view.contentDOM.dispatchEvent(composition('compositionstart'));
    compose(view, 'ni');
    const result = await createThemedCompletionSource(context());

    expect(result).toBeNull();
    expect(sent.some((m) => m.method === 'textDocument/completion')).toBe(false);
    expect(didChangeUris(sent)).not.toContain(uri);
  });

  it('组字中 hover 不 sync、不发 textDocument/hover', async () => {
    const view = makeView();
    view.contentDOM.dispatchEvent(composition('compositionstart'));
    compose(view, 'ni');

    const sync = vi.fn();
    const request = vi.fn();
    const plugin = {
      view,
      uri: 'file:///a.ts',
      client: {
        serverCapabilities: { hoverProvider: true },
        sync,
        request,
      },
      toPosition: () => ({ line: 0, character: 2 }),
    };

    await expect(hoverRequest(plugin as never, 2)).resolves.toBeNull();
    expect(sync).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('settle 后补一次同步', () => {
  it('组字中不调用 sync；settle 后调用一次', async () => {
    const client = { sync: vi.fn() };
    const view = makeView([editorCompositionGate, lspSyncAfterComposition(client)]);

    view.contentDOM.dispatchEvent(composition('compositionstart'));
    compose(view, '拼');
    await settleFrame();
    expect(client.sync).not.toHaveBeenCalled();

    view.contentDOM.dispatchEvent(composition('compositionend'));
    await settleFrame();

    expect(client.sync).toHaveBeenCalledTimes(1);
  });

  it('视图销毁后 settle 不再碰 shared client', async () => {
    const client = { sync: vi.fn() };
    const view = makeView([editorCompositionGate, lspSyncAfterComposition(client)]);

    view.contentDOM.dispatchEvent(composition('compositionstart'));
    compose(view, '拼');
    view.contentDOM.dispatchEvent(composition('compositionend'));
    view.destroy();
    views.splice(views.indexOf(view), 1);

    await settleFrame();
    expect(client.sync).not.toHaveBeenCalled();
  });
});

describe('patched DefaultWorkspace：组字文件不同步、其他文件照常', () => {
  it('composing 文档的 ChangeSet 保留，settle 后最终文本只发一次', async () => {
    const { client, sent } = makeRealClient();
    const uriA = 'file:///a.ts';
    const uriB = 'file:///b.ts';

    const viewA = makeView([
      editorCompositionGate,
      client.plugin(uriA, 'typescript'),
      lspSyncAfterComposition(client),
    ]);
    const viewB = makeView([editorCompositionGate, client.plugin(uriB, 'typescript')]);
    // didOpen 通知是异步排队的，先排空。
    await Promise.resolve();
    sent.length = 0;

    viewA.contentDOM.dispatchEvent(composition('compositionstart'));
    compose(viewA, '拼');
    compose(viewA, '音');

    client.sync();
    await Promise.resolve();
    await Promise.resolve();
    expect(didChangeUris(sent)).not.toContain(uriA);

    // 同 client 的其他文件不受影响。
    viewB.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
    client.sync();
    await Promise.resolve();
    await Promise.resolve();
    expect(didChangeUris(sent)).toContain(uriB);

    // compositionend → settle → 自动补一次同步，发送最终文本且只一次。
    viewA.contentDOM.dispatchEvent(composition('compositionend'));
    await settleFrame();
    await Promise.resolve();
    await Promise.resolve();

    const aChanges = sent.filter(
      (m) => m.method === 'textDocument/didChange' && m.params?.textDocument?.uri === uriA,
    );
    expect(aChanges).toHaveLength(1);
    expect(aChanges[0].params?.contentChanges?.[0]?.text).toBe('拼音');
  });

  it('组字中 signatureHelp 不 sync、不发请求（patched getSignatureHelp）', async () => {
    const { client, sent } = makeRealClient();
    const uri = 'file:///a.ts';
    const view = makeView([
      editorCompositionGate,
      client.plugin(uri, 'typescript'),
      signatureHelp(),
    ]);
    await Promise.resolve();
    sent.length = 0;

    view.contentDOM.dispatchEvent(composition('compositionstart'));
    compose(view, '拼');
    showSignatureHelp(view);
    await Promise.resolve();
    await Promise.resolve();

    expect(sent.some((m) => m.method === 'textDocument/signatureHelp')).toBe(false);
    expect(didChangeUris(sent)).not.toContain(uri);
  });

  it('waitForEditorComposition 在 patched 同步期间保持 pending（不提前 resolve）', async () => {
    const { client } = makeRealClient();
    const uri = 'file:///a.ts';
    const view = makeView([editorCompositionGate, client.plugin(uri, 'typescript')]);
    await Promise.resolve();

    view.contentDOM.dispatchEvent(composition('compositionstart'));
    compose(view, '拼');
    const waiting = waitForEditorComposition(view);
    let resolved = false;
    void waiting.then(() => {
      resolved = true;
    });
    await settleFrame();
    expect(resolved).toBe(false);

    view.contentDOM.dispatchEvent(composition('compositionend'));
    await settleFrame();
    await expect(waiting).resolves.toBe('settled');
  });
});

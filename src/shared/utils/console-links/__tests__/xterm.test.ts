import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConsoleLinkSession, ResolvedConsoleLink } from '@/shared/utils/console-links/types';

import { installXtermConsoleLinks } from '../xterm';

/** 80 列 × 10 行 × 10px/列 × 20px/行 的假终端；lineText 渲染在第 1 行。 */
function makeFakeTerm(lineText: string) {
  const container = document.createElement('div');
  const rows = document.createElement('div');
  rows.className = 'xterm-rows';
  Object.defineProperty(rows, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 200 }),
  });
  container.appendChild(rows);
  document.body.appendChild(container);

  let provider: ILinkProvider | null = null;
  const providerDispose = vi.fn();
  const term = {
    element: container,
    cols: 80,
    rows: 10,
    buffer: {
      active: {
        viewportY: 0,
        getLine: (n: number) => (n === 0 ? { translateToString: () => lineText } : undefined),
      },
    },
    registerLinkProvider: vi.fn((p: ILinkProvider) => {
      provider = p;
      return { dispose: providerDispose };
    }),
  };
  return {
    term: term as unknown as Terminal,
    container,
    provideLinks: (cb: (links: ILink[] | undefined) => void) => {
      provider?.provideLinks(1, cb);
    },
    providerDispose,
  };
}

function clientXForColumn(column: number): number {
  return (column - 1) * 10 + 5;
}

function makeSession() {
  const resolved: ResolvedConsoleLink = {
    filePath: 'src/main.rs',
    absolutePath: '/repo/src/main.rs',
    line: 10,
    column: undefined,
  };
  const session = {
    resolve: vi.fn(async (span: { path: string }) =>
      span.path === 'src/missing.ts' ? null : resolved,
    ),
    activate: vi.fn(async () => {}),
    reveal: vi.fn(),
  } satisfies ConsoleLinkSession;
  return { session, resolved };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('installXtermConsoleLinks — 下划线 provider', () => {
  it('仅回调 session.resolve 成功的链接，范围按 span 列号映射', async () => {
    const lineText = 'bad src/missing.ts good src/main.rs:10';
    const { term, provideLinks } = makeFakeTerm(lineText);
    const { session } = makeSession();
    installXtermConsoleLinks(term, session);

    const callback = vi.fn();
    provideLinks(callback);

    await vi.waitFor(() => expect(callback).toHaveBeenCalled());
    const links = callback.mock.calls[0][0] as ILink[];
    expect(links).toHaveLength(1);
    expect(links[0].text).toBe('src/main.rs:10');
    const start = lineText.indexOf('src/main.rs:10');
    expect(links[0].range.start).toEqual({ x: start + 1, y: 1 });
    expect(links[0].range.end).toEqual({ x: start + 'src/main.rs:10'.length + 1, y: 1 });
  });

  it('无候选 span 时立即回调 undefined 且不调用 resolve', () => {
    const { term, provideLinks } = makeFakeTerm('no paths here');
    const { session } = makeSession();
    installXtermConsoleLinks(term, session);
    const callback = vi.fn();
    provideLinks(callback);
    expect(callback).toHaveBeenCalledWith(undefined);
    expect(session.resolve).not.toHaveBeenCalled();
  });
});

describe('installXtermConsoleLinks — 手动点击激活', () => {
  it('Cmd/Ctrl + 点击命中链接 → session.activate 并阻止默认行为', async () => {
    const lineText = 'error at src/main.rs:10';
    const { term, container } = makeFakeTerm(lineText);
    const { session, resolved } = makeSession();
    installXtermConsoleLinks(term, session);

    const column = lineText.indexOf('src/main.rs') + 2;
    const event = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: clientXForColumn(column),
      clientY: 5,
      metaKey: true,
    });
    container.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(session.activate).toHaveBeenCalledWith(resolved));
    expect(session.reveal).not.toHaveBeenCalled();
  });

  it('普通点击且 plainClickReveal → session.reveal（不 activate）', async () => {
    const lineText = 'error at src/main.rs:10';
    const { term, container } = makeFakeTerm(lineText);
    const { session, resolved } = makeSession();
    installXtermConsoleLinks(term, session, { plainClickReveal: true });

    const column = lineText.indexOf('src/main.rs') + 2;
    container.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: clientXForColumn(column),
        clientY: 5,
      }),
    );

    await vi.waitFor(() => expect(session.reveal).toHaveBeenCalledWith(resolved));
    expect(session.activate).not.toHaveBeenCalled();
  });

  it('普通点击未开 plainClickReveal → 不动作', async () => {
    const lineText = 'error at src/main.rs:10';
    const { term, container } = makeFakeTerm(lineText);
    const { session } = makeSession();
    installXtermConsoleLinks(term, session);

    const column = lineText.indexOf('src/main.rs') + 2;
    container.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: clientXForColumn(column),
        clientY: 5,
      }),
    );

    await Promise.resolve();
    expect(session.activate).not.toHaveBeenCalled();
    expect(session.reveal).not.toHaveBeenCalled();
  });

  it('未命中 span → 不拦截事件、不 resolve', async () => {
    const lineText = 'error at src/main.rs:10';
    const { term, container } = makeFakeTerm(lineText);
    const { session } = makeSession();
    installXtermConsoleLinks(term, session, { plainClickReveal: true });

    const event = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: clientXForColumn(1),
      clientY: 5,
      metaKey: true,
    });
    container.dispatchEvent(event);

    await Promise.resolve();
    expect(event.defaultPrevented).toBe(false);
    expect(session.resolve).not.toHaveBeenCalled();
  });

  it('resolve 返回 null → 不 activate / reveal', async () => {
    const lineText = 'error at src/missing.ts:1';
    const { term, container } = makeFakeTerm(lineText);
    const { session } = makeSession();
    installXtermConsoleLinks(term, session, { plainClickReveal: true });

    const column = lineText.indexOf('src/missing.ts') + 2;
    container.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: clientXForColumn(column),
        clientY: 5,
        metaKey: true,
      }),
    );

    await vi.waitFor(() => expect(session.resolve).toHaveBeenCalled());
    await Promise.resolve();
    expect(session.activate).not.toHaveBeenCalled();
    expect(session.reveal).not.toHaveBeenCalled();
  });

  it('dispose 后移除监听并释放 provider', async () => {
    const lineText = 'error at src/main.rs:10';
    const { term, container, providerDispose } = makeFakeTerm(lineText);
    const { session } = makeSession();
    const dispose = installXtermConsoleLinks(term, session, { plainClickReveal: true });
    dispose();

    expect(providerDispose).toHaveBeenCalled();
    const column = lineText.indexOf('src/main.rs') + 2;
    const event = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: clientXForColumn(column),
      clientY: 5,
      metaKey: true,
    });
    container.dispatchEvent(event);
    await Promise.resolve();
    expect(event.defaultPrevented).toBe(false);
    expect(session.activate).not.toHaveBeenCalled();
  });
});

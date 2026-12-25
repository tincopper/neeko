import { fireEvent, render, screen, act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  ConsoleLinkSession,
  ConsoleLinkSpan,
  ResolvedConsoleLink,
} from '@/shared/utils/console-links/types';
import { flushMicrotasks } from '@/testing/async';

import ConsoleLinkText from '../ConsoleLinkText';

const target: ResolvedConsoleLink = {
  filePath: 'src/main.rs',
  absolutePath: '/repo/src/main.rs',
  line: 10,
};

function makeSession(resolver: (span: ConsoleLinkSpan) => Promise<ResolvedConsoleLink | null>) {
  const session = {
    resolve: vi.fn(resolver),
    activate: vi.fn(async () => {}),
  } satisfies ConsoleLinkSession;
  return session;
}

describe('ConsoleLinkText', () => {
  it('解析成功后渲染链接；普通点击不触发 activate，Cmd/Ctrl+点击才激活', async () => {
    const session = makeSession(async () => target);
    render(<ConsoleLinkText text="error at src/main.rs:10" session={session} />);

    await act(async () => {
      await flushMicrotasks();
    });
    const link = screen.getByRole('link', { name: 'src/main.rs:10' });
    expect(link).toBeInTheDocument();

    fireEvent.click(link);
    expect(session.activate).not.toHaveBeenCalled();

    fireEvent.click(link, { metaKey: true });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(session.activate).toHaveBeenCalledWith(target);

    session.activate.mockClear();
    fireEvent.click(link, { ctrlKey: true });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(session.activate).toHaveBeenCalledWith(target);
  });

  it('resolve 返回 null 时保持纯文本，不渲染链接', async () => {
    const session = makeSession(async () => null);
    render(<ConsoleLinkText text="see src/missing.ts" session={session} />);

    await vi.waitFor(() => expect(session.resolve).toHaveBeenCalled());
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('see src/missing.ts')).toBeInTheDocument();
  });

  it('session 为 null 时纯文本且不调用 resolve', () => {
    render(<ConsoleLinkText text="error at src/main.rs:10" session={null} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('error at src/main.rs:10')).toBeInTheDocument();
  });

  it('text 变化时取消陈旧异步解析，不把旧结果渲染到新行', async () => {
    const pending: Array<(value: ResolvedConsoleLink | null) => void> = [];
    const session = makeSession(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    const { rerender } = render(<ConsoleLinkText text="first src/a.ts:1" session={session} />);
    await vi.waitFor(() => expect(pending).toHaveLength(1));

    rerender(<ConsoleLinkText text="second src/b.ts:2" session={session} />);
    await vi.waitFor(() => expect(pending).toHaveLength(2));

    // 解析先返回旧行结果 → 不得渲染到新行
    pending[0]({ ...target, filePath: 'src/a.ts' });
    await Promise.resolve();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();

    pending[1]({ ...target, filePath: 'src/b.ts', line: 2 });
    await act(async () => {
      await flushMicrotasks();
    });
    const link = screen.getByRole('link', { name: 'src/b.ts:2' });
    expect(link).toBeInTheDocument();
  });
});

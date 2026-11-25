import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import DebugToolbar, { type DebugToolbarAction } from '../DebugToolbar';

function renderToolbar(props: Partial<React.ComponentProps<typeof DebugToolbar>> = {}) {
  const onAction = vi.fn<(action: DebugToolbarAction) => void>();
  const onToggleMute = vi.fn();
  const view = render(
    <DebugToolbar
      isStopped={false}
      isRunning={false}
      onAction={onAction}
      onToggleMute={onToggleMute}
      {...props}
    />,
  );
  return { onAction, onToggleMute, ...view };
}

describe('DebugToolbar — Rerun', () => {
  it('无 intent 时禁用；title 带上次启动名', () => {
    renderToolbar({ canRerun: false, rerunLabel: 'Debug test: test1' });
    const btn = screen.getByTitle('Rerun Debug test: test1') as HTMLButtonElement;
    expect(btn).toBeDisabled();
  });

  it('可重跑时启用并触发 rerun action', () => {
    const { onAction } = renderToolbar({ canRerun: true, rerunLabel: 'cfg' });
    const btn = screen.getByTitle('Rerun cfg');
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onAction).toHaveBeenCalledWith('rerun');
  });
});

describe('DebugToolbar — Mute（评审 P5）', () => {
  it('未静音：aria-pressed=false，title 为 Mute all breakpoints', () => {
    renderToolbar({ muted: false, total: 2 });
    const btn = screen.getByTitle('Mute all breakpoints');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    expect(btn).toBeEnabled();
  });

  it('静音：aria-pressed=true，title 为 Unmute breakpoints，点击触发 onToggleMute', () => {
    const { onToggleMute } = renderToolbar({ muted: true, total: 2 });
    const btn = screen.getByTitle('Unmute breakpoints');
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(btn);
    expect(onToggleMute).toHaveBeenCalledTimes(1);
  });

  it('零断点禁用，但 muted 残留仍显示 active 态（aria-pressed 不随 disabled 消失）', () => {
    renderToolbar({ muted: true, total: 0 });
    const btn = screen.getByTitle('Unmute breakpoints') as HTMLButtonElement;
    expect(btn).toBeDisabled();
    // 评审 P5：mute 后删光断点 → 按钮 disabled，但静音态仍可见（否则用户无从察觉）。
    expect(btn).toHaveAttribute('aria-pressed', 'true');
  });

  it('零断点且未静音：禁用且非 active', () => {
    renderToolbar({ muted: false, total: 0 });
    const btn = screen.getByTitle('Mute all breakpoints') as HTMLButtonElement;
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('DebugToolbar — 既有按钮不变', () => {
  it('continue 仅在 stopped 时启用', () => {
    renderToolbar({ isStopped: true, shortcutHints: { continue: 'F9' } });
    expect(screen.getByTitle('Continue (F9)')).toBeEnabled();
  });
});

describe('DebugToolbar — 平台化快捷键提示', () => {
  /**
   * 回归：title 曾硬编码 `Continue (F5)`。硬编码有两个问题：
   * ① macOS 上 `Ctrl` 类绑定显示错误（实际按 ⌘）；② 用户改绑后提示不更新。
   * 现在提示由调用方经 `useDebugShortcutHints()` 注入。
   */
  it('每个有绑定的动作都把提示拼进 title', () => {
    renderToolbar({
      isStopped: true,
      isRunning: false,
      showStop: true,
      canRerun: true,
      total: 3,
      shortcutHints: {
        continue: 'F9',
        pause: 'F6',
        stop: 'Ctrl+F2',
        next: 'F8',
        stepIn: 'F7',
        stepOut: 'Shift+F8',
        rerun: 'Ctrl+F5',
      },
    });

    expect(screen.getByTitle('Continue (F9)')).toBeInTheDocument();
    expect(screen.getByTitle('Pause (F6)')).toBeInTheDocument();
    expect(screen.getByTitle('Stop (Ctrl+F2)')).toBeInTheDocument();
    expect(screen.getByTitle('Step Over (F8)')).toBeInTheDocument();
    expect(screen.getByTitle('Step Into (F7)')).toBeInTheDocument();
    expect(screen.getByTitle('Step Out (Shift+F8)')).toBeInTheDocument();
    expect(screen.getByTitle('Rerun (Ctrl+F5)')).toBeInTheDocument();
  });

  it('macOS 形态（⇧⌘）原样显示，不做二次格式化', () => {
    renderToolbar({
      isStopped: true,
      showStop: true,
      shortcutHints: { continue: 'F9', stop: '⌘F2' },
    });
    expect(screen.getByTitle('Stop (⌘F2)')).toBeInTheDocument();
  });

  it('无提示的动作（Mute）保持纯文本 title，不出现空括号', () => {
    renderToolbar({ total: 3 });
    expect(screen.getByTitle('Mute all breakpoints')).toBeInTheDocument();
    expect(screen.queryByTitle(/Mute all breakpoints \(\)/)).not.toBeInTheDocument();
  });

  it('未传 shortcutHints 时 title 不含括号（向后兼容）', () => {
    renderToolbar({ isStopped: true });
    expect(screen.getByTitle('Continue')).toBeInTheDocument();
    expect(screen.queryByTitle('Continue (F9)')).not.toBeInTheDocument();
  });
});

/**
 * 「把消息发给本 session 的前台 Agent CLI 终端」——诊断 / diff 评审的命令式入口。
 *
 * 协议必须与选区 AI、任务投递共用同一实现（`insertToTerminalTarget` 的
 * `submit` = bracketed 正文 + 150ms + 独立回车），否则多行消息（diff 正文）
 * 会在第一个换行处被 TUI 提前提交。
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { foregroundMock, insertMock } = vi.hoisted(() => ({
  foregroundMock: vi.fn(),
  insertMock: vi.fn(),
}));

vi.mock('@/features/terminal/components/terminalRouting', () => ({
  foregroundAgentCliTab: foregroundMock,
  insertToTerminalTarget: insertMock,
}));

import { useEditorAgentActions } from '../useEditorAgentActions';

const SESSION = { key: 'proj1' } as never;
const TARGET = { tab: { id: 't1' }, isFallback: false };

vi.mock('@/shared/store/workspaceStore', () => ({
  activeWorkspaceSession: () => SESSION,
}));

beforeEach(() => {
  foregroundMock.mockReset();
  insertMock.mockReset();
});

describe('useEditorAgentActions.sendToAgent', () => {
  it('无 agent 终端 → false，不写任何东西', () => {
    foregroundMock.mockReturnValue(null);
    const { result } = renderHook(() => useEditorAgentActions());

    expect(result.current.sendToAgent('p1', 'hello')).toBe(false);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it('有终端 → 走 insertToTerminalTarget 的 submit 协议（不是裸写 message\\r）', () => {
    foregroundMock.mockReturnValue(TARGET);
    insertMock.mockReturnValue({ ok: true });
    const { result } = renderHook(() => useEditorAgentActions());

    expect(result.current.sendToAgent('p1', 'line1\nline2')).toBe(true);
    expect(insertMock).toHaveBeenCalledWith(SESSION, TARGET, 'line1\nline2', { submit: true });
  });

  it('PTY 未就绪（端口 ok:false）→ 透传 false', () => {
    foregroundMock.mockReturnValue(TARGET);
    insertMock.mockReturnValue({ ok: false });
    const { result } = renderHook(() => useEditorAgentActions());

    expect(result.current.sendToAgent('p1', 'x')).toBe(false);
  });
});

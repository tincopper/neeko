import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerInsertPort, unregisterInsertPort } from '@/shared/inputs/insertPorts';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

import { useWorkspaceInsertChannels } from '../useWorkspaceInsertChannels';

/**
 * 工作区插入能力的三条通道（`useWorkspaceInsertChannels`）。
 *
 * 共同契约：身份命令式现取 store；**无激活项目 / 底层抛异常一律 `false`**（调用方降级 / 提示），
 * 异常不抛给调用方。
 */

const hoisted = vi.hoisted(() => ({
  showToast: vi.fn(),
  agent: vi.fn(),
  terminal: vi.fn(),
}));

vi.mock('@/features/agent-chat/api/insertToSessionAgent', () => ({
  insertToSessionAgent: hoisted.agent,
}));
vi.mock('@/features/terminal', () => ({ insertToSessionTerminal: hoisted.terminal }));
vi.mock('@/shared/contexts', () => ({
  useAppContext: () => ({ showToast: hoisted.showToast }),
}));

const PROJECT_ID = 'insert-channels' as ProjectId;
const SESSION = WorkspaceSession.of(PROJECT_ID, null);

beforeEach(() => {
  hoisted.showToast.mockReset();
  hoisted.agent.mockReset();
  hoisted.terminal.mockReset();
  useWorkspaceStore.setState({ byProject: {} });
  useProjectStore.setState({
    activeProjectId: PROJECT_ID,
    activeProject: createProject({ id: PROJECT_ID }),
  });
});

afterEach(() => {
  unregisterInsertPort('agent-composer:channels');
  vi.restoreAllMocks();
});

describe('useWorkspaceInsertChannels', () => {
  it('无激活项目：三条通道都返回 false，不碰底层插入', () => {
    useProjectStore.setState({ activeProjectId: null, activeProject: null });
    const { result } = renderHook(() => useWorkspaceInsertChannels());

    expect(result.current.insertToAgentInput?.('x')).toBe(false);
    expect(result.current.insertToCurrentInput?.('x')).toBe(false);
    expect(result.current.insertToTerminal?.('x')).toBe(false);
    expect(hoisted.agent).not.toHaveBeenCalled();
    expect(hoisted.terminal).not.toHaveBeenCalled();
  });

  it('agent 通道：当前 session 交给 insertToSessionAgent，返回其成败', () => {
    hoisted.agent.mockReturnValue({ ok: true });
    const { result } = renderHook(() => useWorkspaceInsertChannels());

    expect(result.current.insertToAgentInput?.('hi')).toBe(true);
    expect(hoisted.agent).toHaveBeenCalledWith(expect.objectContaining({ key: SESSION.key }), 'hi');
  });

  it('terminal 通道：降级落点提示（isFallback）', () => {
    hoisted.terminal.mockReturnValue({ ok: true, isFallback: true, landedTabTitle: 'Agent CLI' });
    const { result } = renderHook(() => useWorkspaceInsertChannels());

    expect(result.current.insertToTerminal?.('hi')).toBe(true);
    expect(hoisted.showToast).toHaveBeenCalledWith('已插入到 Agent CLI', 'info');
  });

  it('current 通道：把 session.key 交给仲裁（激活端口接住）', () => {
    const calls: string[] = [];
    registerInsertPort({
      id: 'agent-composer:channels',
      kind: 'agent-composer',
      sessionKey: SESSION.key,
      el: null,
      isActive: () => true,
      insert: (text) => {
        calls.push(text);
        return true;
      },
    });
    const { result } = renderHook(() => useWorkspaceInsertChannels());

    expect(result.current.insertToCurrentInput?.('hi')).toBe(true);
    expect(calls).toEqual(['hi']);
  });

  it('底层抛异常：吞掉并返回 false（不把异常抛给调用方）', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    hoisted.agent.mockImplementation(() => {
      throw new Error('boom');
    });
    const { result } = renderHook(() => useWorkspaceInsertChannels());

    expect(result.current.insertToAgentInput?.('hi')).toBe(false);
    expect(consoleError).toHaveBeenCalled();
  });
});

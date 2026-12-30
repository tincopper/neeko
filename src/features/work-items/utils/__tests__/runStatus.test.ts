// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { SessionState, SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createSessionView } from '@/testing/factories';

import type { WorkItemRun } from '../../types';
import {
  liveSessionForSingleRun,
  liveSessionsForRuns,
  openRunTabIds,
  runDisplayState,
  transcriptAvailabilityOf,
} from '../runStatus';

const WORKSPACE = WorkspaceSession.of('p1', null);

function run(overrides: Partial<WorkItemRun> = {}): WorkItemRun {
  return {
    id: 'run_1',
    workItemId: 'wi_1',
    mode: 'single',
    ref: { kind: 'session', id: 'tab_1', sub: null },
    snapshot: { state: 'running', label: 'agent', capturedAt: 1 },
    createdAt: 1,
    ...overrides,
  };
}

function tab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: 'tab_1',
    scope: { kind: 'workspace', session: WORKSPACE },
    title: 'agent',
    data: { kind: 'terminal', agentId: 'opencode', ptySessionId: 'pty_1' },
    ...overrides,
  } as Tab;
}

function session(state: SessionState, workspaceKey = WORKSPACE.key): SessionView {
  return {
    sessionId: 'pty_1',
    kind: 'terminal',
    attribution: { kind: 'user' },
    agentId: 'opencode',
    workspaceKey,
    title: 'OpenCode',
    titleSource: 'prompt',
    state,
    startedAt: '2026-11-27T10:00:00Z',
    updatedAt: '2026-11-27T10:00:00Z',
    turnCount: 1,
    hasUserInput: true,
    dockedOnly: false,
  };
}

describe('liveSessionForSingleRun', () => {
  it.each<SessionState>([
    'ready',
    'running',
    'awaitingApproval',
    'failed',
    'stopped',
    'unverified',
  ])('keeps the live-session authority unchanged: %s', (state) => {
    expect(liveSessionForSingleRun(run(), [tab()], [session(state)])?.state).toBe(state);
  });

  it('projects all single runs through the same live-session source', () => {
    expect(liveSessionsForRuns([run()], [tab()], [session('running')]).get('run_1')?.state).toBe(
      'running',
    );
  });

  it('uses no live-session entry when the terminal identity is not registered', () => {
    expect(liveSessionForSingleRun(run(), [tab()], [])).toBeNull();
  });

  /**
   * 身份判据与共享 selector `tabSession` **同一套**（kind + sessionId）。
   *
   * 曾经这里额外要求 `session.workspaceKey === tabWorkspaceSession(tab).key`：那会让「同一条
   * tab 对应哪条会话」出现第二套判据 —— 侧栏（走 `tabSession`）认为有会话，本面板认为没有，
   * 两处对同一事实给出相反结论。ptySessionId 全局唯一，追加条件只可能是死防御。
   */
  it('judges tab→session identity exactly like the shared selector', () => {
    const foreign = session('running', 'some-other-workspace');
    expect(liveSessionForSingleRun(run(), [tab()], [foreign])?.sessionId).toBe('pty_1');
  });

  it('ignores non-single runs and non-session refs', () => {
    expect(
      liveSessionForSingleRun(run({ mode: 'team' }), [tab()], [session('running')]),
    ).toBeNull();
    expect(
      liveSessionForSingleRun(
        run({ ref: { kind: 'team', id: 'tab_1', sub: null } }),
        [tab()],
        [session('running')],
      ),
    ).toBeNull();
  });
});

describe('runDisplayState', () => {
  it('single 档用 live-sessions 状态，忽略存储快照', () => {
    expect(runDisplayState(run(), session('awaitingApproval'), true)).toBe('awaitingApproval');
  });

  it('single 档快照未 hydrate 时返回 null：不宣称任何状态（含「已消失」）', () => {
    expect(runDisplayState(run(), null, false)).toBeNull();
  });

  it('single 档 hydrate 后查不到会话 ⇒ unknown（「已不可查」，不是 failed）', () => {
    expect(runDisplayState(run(), null, true)).toBe('unknown');
  });

  /**
   * `unknown` 与 `unverified` 是两件不同的事，混用等于对用户说假话：
   *
   * - `unknown`：「查过了，执行域里没有这条」—— 会话已经没了；
   * - `unverified`：「查到了，它活着，但这一轮没有证据说明它在干什么」。
   *
   * 前者让人去找会话，后者让人去装 hooks。文案与出路都不同，所以必须能区分。
   */
  it('single 档会话活着但没有证据 ⇒ unverified，不与「已不可查」混用', () => {
    expect(runDisplayState(run(), session('unverified'), true)).toBe('unverified');
    expect(runDisplayState(run(), session('unverified'), true)).not.toBe('unknown');
  });

  it('team / flow 档仍走快照状态，与 hydrate 无关', () => {
    const teamRun = run({
      mode: 'team',
      ref: { kind: 'team', id: 'tm_1', sub: 'task_1' },
      snapshot: { state: 'done', label: 'Pi', capturedAt: 1 },
    });
    expect(runDisplayState(teamRun, null, false)).toBe('done');
    expect(runDisplayState(teamRun, null, true)).toBe('done');
  });
});

describe('openRunTabIds', () => {
  it('只把活跃 Workspace 里的 tab 算作「还开着」', () => {
    const other = WorkspaceSession.of('p2', null);
    const tabs = [
      tab({ id: 'tab_1' }),
      tab({ id: 'tab_2', scope: { kind: 'workspace', session: other } }),
    ];

    expect([...openRunTabIds(tabs, WORKSPACE)]).toEqual(['tab_1']);
  });

  it('没有活跃 Workspace 时没有任何 tab 可点', () => {
    expect(openRunTabIds([tab()], null).size).toBe(0);
  });

  it('App 空间 tab（无 Workspace 身份）不算作可跳转目标', () => {
    const appTab = tab({ id: 'tab_app', scope: { kind: 'app' } as Tab['scope'] });
    expect(openRunTabIds([appTab], WORKSPACE).size).toBe(0);
  });
});

/**
 * transcript 的**可用性判定**（P2）：六种结果，每种对应一句不同的、可行动的话。
 *
 * 最贵的一种是 `not-reported`：它只差用户去设置里开一个开关，而一句笼统的「不可用」
 * 会让人以为这次执行什么都没留下。
 */
describe('transcriptAvailabilityOf', () => {
  const session = (overrides: Partial<SessionView> = {}): SessionView => ({
    ...createSessionView({ sessionId: 'pty_1' }),
    agentId: 'claude-code',
    nativeSessionId: 'native-42',
    ...overrides,
  });

  it('可用的三种身份都来自会话自己（含会话自己的单元地址）', () => {
    expect(transcriptAvailabilityOf(run(), session(), true)).toEqual({
      kind: 'available',
      target: {
        agentId: 'claude-code',
        nativeSessionId: 'native-42',
        workspaceKey: WorkspaceSession.of('p1', null).key,
      },
    });
  });

  it('单元地址取自会话而不是当前激活单元（记录是历史，用户可能已经切走）', () => {
    const other = WorkspaceSession.of('p2', '/w/other');
    const result = transcriptAvailabilityOf(run(), session({ workspaceKey: other.key }), true);
    expect(result.kind === 'available' && result.target.workspaceKey).toBe(other.key);
  });

  it('CLI 还没上报原生 id ⇒ not-reported（「开个开关就能看」，不是「没有」）', () => {
    expect(transcriptAvailabilityOf(run(), session({ nativeSessionId: null }), true)).toEqual({
      kind: 'not-reported',
    });
  });

  it('纯 shell（没有 agent）⇒ plain-shell', () => {
    expect(transcriptAvailabilityOf(run(), session({ agentId: null }), true)).toEqual({
      kind: 'plain-shell',
    });
  });

  it('会话不在注册表里 ⇒ gone', () => {
    expect(transcriptAvailabilityOf(run(), null, true)).toEqual({ kind: 'gone' });
  });

  it('未 hydrate ⇒ unknown（启动窗口里不宣称「会话没了」）', () => {
    expect(transcriptAvailabilityOf(run(), null, false)).toEqual({ kind: 'unknown' });
  });

  it('team / flow ⇒ unsupported（历史在任务板 / flow run 上）', () => {
    expect(
      transcriptAvailabilityOf(
        run({ mode: 'team', ref: { kind: 'team', id: 'team_1', sub: null } }),
        session(),
        true,
      ),
    ).toEqual({ kind: 'unsupported' });
  });
});

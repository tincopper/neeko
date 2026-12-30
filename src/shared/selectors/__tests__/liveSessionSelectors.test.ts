// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  firstForegroundSession,
  foregroundTeamId,
  isBusySession,
  isDockedOnlySession,
  isLiveSession,
  isListedSession,
  isNamedSession,
  isSameSession,
  isTeamMemberSession,
  memberSessionsByTeam,
  sessionTab,
  selectLatestSessionForUnit,
  shouldShowSessionRowStatus,
  sessionOfRef,
  sessionsByUnit,
  tabSession,
  unitsWithListedActiveSession,
} from '@/shared/selectors/liveSessionSelectors';
import type { SessionRef, SessionView } from '@/shared/types/liveSessions';
import type { Tab, TabData } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createSessionView } from '@/testing/factories';

const MAIN_KEY = WorkspaceSession.of('p1', null).key;
const WT_KEY = WorkspaceSession.of('p1', '/proj/.worktrees/dev').key;

/** 用户自己的会话（夹具默认形态，见 `createSessionView`）。 */
function session(overrides: Partial<SessionView> & { sessionId: string }): SessionView {
  return createSessionView(overrides);
}

/**
 * 成员会话：归属 `teamMember` —— 它属于花名册，不属于用户的会话列表。
 *
 * 除归属外与本地 `session()` 同形（有真标题 + 用户发过输入），否则用例测不到
 * 「被归属过滤掉」而会测成「被 `isListedSession` 过滤掉」（两条判据不同源）。
 */
function memberSession(
  sessionId: string,
  overrides: Partial<SessionView> = {},
  teamId = 'tm_1',
  memberId = 'lead@tm_1',
): SessionView {
  return createSessionView({
    sessionId,
    attribution: { kind: 'teamMember', teamId, memberId },
    agentId: 'claude-code',
    title: '修登录竞态',
    titleSource: 'native',
    ...overrides,
  });
}

function tabWith(data: TabData, id = 'tab-1'): Tab {
  return { id, scope: { kind: 'app' }, title: `fallback-${id}`, data };
}

describe('isNamedSession', () => {
  it('看 titleSource 而不是「非空」：占位标签不算有名字', () => {
    // wire 上的 title 永远非空（后端会给身份标签），所以「空串」不再是「没名字」的信号 ——
    // 用非空判会让占位标签冒充真标题，刚打开的会话就会被当成已有名字。
    expect(
      isNamedSession(
        session({ sessionId: 'a', title: 'claude-code · neeko', titleSource: 'placeholder' }),
      ),
    ).toBe(false);
    for (const titleSource of ['prompt', 'native', 'user'] as const) {
      expect(isNamedSession(session({ sessionId: 'a', title: 'x', titleSource }))).toBe(true);
    }
  });
});

describe('isListedSession', () => {
  it('有标题但用户还没输入 ⇒ 不列出（CLI 启动就发 OSC 标题也不能算「会话已开始」）', () => {
    expect(
      isListedSession(
        session({ sessionId: 'a', title: 'claude', titleSource: 'native', hasUserInput: false }),
      ),
    ).toBe(false);
  });

  it('用户输入了 + 首轮跑完，但**只有占位标签** ⇒ 不列出（等标题到手再出现）', () => {
    // 侧栏要的流程：打开 CLI 不出行 → 用户输入 → 拿到真标题后出现。
    // 占位标签只是「tab / 历史列表永远有字可读」，不能当进列表的许可 ——
    // 否则一条没有信息量的行会常驻侧栏（第 35 轮踩过）。
    expect(
      isListedSession(
        session({
          sessionId: 'a',
          title: 'claude-code · neeko',
          titleSource: 'placeholder',
          hasUserInput: true,
          turnCount: 1,
        }),
      ),
    ).toBe(false);
  });

  it('用户输入后 hook 带来了真标题 ⇒ 立刻列出（不必等本轮结束）', () => {
    expect(
      isListedSession(
        session({
          sessionId: 'a',
          agentId: 'claude-code',
          title: '帮我修登录竞态',
          titleSource: 'native',
          hasUserInput: true,
          turnCount: 0,
        }),
      ),
    ).toBe(true);
  });

  it('已输入 + 有真标题 ⇒ 列出（旧版这里还写了 `title: ""` 的空串夹具，占位标签后不再成立）', () => {
    expect(isListedSession(session({ sessionId: 'a', title: 'npm test' }))).toBe(true);
  });

  it('标题到手就列出，**不看回合数**（「拿到标题就出现」）', () => {
    // 旧实现要求 `turnCount > 0`，并对 native|user 开了个直通特例（因为回填行的
    // turnCount 不落盘）。判据不再看回合数后，特例也一起消失 —— 这条用例钉住这一点。
    expect(isListedSession(session({ sessionId: 'a', title: 'npm test', turnCount: 0 }))).toBe(
      true,
    );
    for (const titleSource of ['prompt', 'native', 'user'] as const) {
      expect(
        isListedSession(
          session({ sessionId: 'a', title: 'x', titleSource, turnCount: 0, state: 'running' }),
        ),
      ).toBe(true);
    }
  });

  it('还没拿到标题（只有占位）⇒ 不列出，与回合数无关', () => {
    for (const turnCount of [0, 1, 5]) {
      expect(
        isListedSession(
          session({
            sessionId: 'a',
            kind: 'terminal',
            agentId: 'pi',
            title: 'pi · neeko',
            titleSource: 'placeholder',
            turnCount,
          }),
        ),
      ).toBe(false);
    }
  });

  it('chat 还没发过输入 ⇒ 不列出（打开 tab ≠ 在用）', () => {
    expect(isListedSession(session({ sessionId: 'c', kind: 'chat', hasUserInput: false }))).toBe(
      false,
    );
  });

  it('恢复的历史会话（turnCount 不落盘 ⇒ 0）⇒ 照样列出', () => {
    // 这是「不看回合数」的直接收益：回填行不需要任何特例。
    expect(
      isListedSession(
        session({ sessionId: 'restored', kind: 'chat', title: '构建日志', titleSource: 'prompt' }),
      ),
    ).toBe(true);
  });
});

describe('sessionsByUnit', () => {
  it('只有占位标签的会话不进分组（不画一行没有信息量的行）', () => {
    const list = [
      session({ sessionId: 'named', title: 'fix login', titleSource: 'prompt' }),
      session({ sessionId: 'unnamed', title: 'claude-code · neeko', titleSource: 'placeholder' }),
    ];
    const byUnit = sessionsByUnit(list);
    expect(byUnit.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['named']);
  });

  it('未输入的会话不进分组（打开 tab ≠ 在用）', () => {
    const list = [session({ sessionId: 'opened', hasUserInput: false })];
    expect(sessionsByUnit(list).size).toBe(0);
  });

  it('chat 只要标题到手就进分组（不等回合结束）', () => {
    const running = session({
      sessionId: 'running',
      kind: 'chat',
      title: '修一下登录跳转',
      turnCount: 0,
      state: 'running',
    });
    const unnamed = session({
      sessionId: 'unnamed',
      kind: 'chat',
      title: 'pi · neeko',
      titleSource: 'placeholder',
    });
    expect(
      sessionsByUnit([running, unnamed])
        .get(MAIN_KEY)
        ?.map((s) => s.sessionId),
    ).toEqual(['running']);
  });

  it('按 workspaceKey 分组，且保持后端顺序（不重排）', () => {
    const a = session({ sessionId: 'a', workspaceKey: MAIN_KEY });
    const b = session({ sessionId: 'b', workspaceKey: WT_KEY });
    const c = session({ sessionId: 'c', workspaceKey: MAIN_KEY });

    const byUnit = sessionsByUnit([a, b, c]);

    expect(byUnit.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['a', 'c']);
    expect(byUnit.get(WT_KEY)?.map((s) => s.sessionId)).toEqual(['b']);
  });

  it('空输入得到空 Map', () => {
    expect(sessionsByUnit([]).size).toBe(0);
  });

  it('分组只做 key 相等（不匹配路径前缀 —— 前缀同源的另一个单元不会串门）', () => {
    const nested = WorkspaceSession.of('p1', '/proj/.worktrees/dev').key;
    const deeper = WorkspaceSession.of('p1', '/proj/.worktrees/dev/nested').key;
    const list = [
      session({ sessionId: 'nested', workspaceKey: nested }),
      session({ sessionId: 'deeper', workspaceKey: deeper }),
    ];

    const byUnit = sessionsByUnit(list);
    expect(byUnit.get(nested)?.map((s) => s.sessionId)).toEqual(['nested']);
    expect(byUnit.get(deeper)?.map((s) => s.sessionId)).toEqual(['deeper']);
  });

  /**
   * 右侧 dock 是主会话的辅助工作面：只由 dock 承载的会话不进左侧列表。
   * 判据是会话**自身**的 `dockedOnly` 字段（由布局观察者写回、后端持久化）—— 所以
   * 重启后仍然成立，且不再需要布局参与派生。
   */
  it('dockedOnly 的会话不进分组；没有 tab 的恢复条目仍在', () => {
    const list = [
      session({ sessionId: 'docked', dockedOnly: true }),
      session({ sessionId: 'restorable', state: 'stopped' }),
    ];

    const byUnit = sessionsByUnit(list);
    expect(byUnit.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['restorable']);
  });

  it('dockedOnly 只作用于那条会话本身（同 id 的另一单元照常列出）', () => {
    const list = [
      session({ sessionId: 'same', workspaceKey: MAIN_KEY, dockedOnly: true }),
      session({ sessionId: 'same', workspaceKey: WT_KEY }),
    ];
    expect(
      sessionsByUnit(list)
        .get(WT_KEY)
        ?.map((s) => s.sessionId),
    ).toEqual(['same']);
    expect(sessionsByUnit(list).get(MAIN_KEY) ?? []).toEqual([]);
  });
});

describe('unitsWithListedActiveSession', () => {
  it('前台 tab 的会话未输入 ⇒ 父行不应让出选中态', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'hidden' }];
    expect(
      unitsWithListedActiveSession(refs, [
        session({
          sessionId: 'hidden',
          hasUserInput: false,
          title: 'claude',
          titleSource: 'native',
        }),
      ]),
    ).toEqual(new Set());
  });

  it('前台会话还没名字 ⇒ 侧栏没有子行，父行不让出选中底', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'opened' }];
    expect(
      unitsWithListedActiveSession(refs, [
        session({
          sessionId: 'opened',
          title: 'neeko',
          titleSource: 'placeholder',
          hasUserInput: false,
        }),
      ]),
    ).toEqual(new Set());
  });

  it('前台 tab 的会话在可见集合里 ⇒ 对应单元计入', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'listed' }];
    expect(
      unitsWithListedActiveSession(refs, [
        session({ sessionId: 'listed', title: 'npm test', hasUserInput: true }),
      ]),
    ).toEqual(new Set([MAIN_KEY]));
  });

  it('同 id 但不同 kind 不算同一条会话', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'chat' as const, sessionId: 'same' }];
    expect(
      unitsWithListedActiveSession(refs, [
        session({ sessionId: 'same', kind: 'terminal', title: 'npm test', hasUserInput: true }),
      ]),
    ).toEqual(new Set());
  });

  /**
   * 成员会话的代表者是**项目层的团队容器行**（`ProjectTeamList`），它不再是任何单元的
   * 子项（2026-11 容器模型）。所以成员会话在前台时，单元行**不**让出选中底 —— 否则单元行
   * 不填、而它内部也没有任何子行亮着，「当前」在侧栏里凭空少掉一级。
   *
   * 成员会话的「当前」由 `foregroundTeamId` 在团队容器行上表达（下一个 describe 的用例）。
   */
  it('前台的成员会话 ⇒ 单元行**不**让出（代表它的团队行在项目层，不是本单元的子项）', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'lead' }];
    expect(
      unitsWithListedActiveSession(refs, [memberSession('lead', { hasUserInput: false })]),
    ).toEqual(new Set());
  });

  /**
   * 只在 dock 里展示的会话没有子行 —— 父行让出选中底会让「当前」在整个侧栏消失
   * （中心 tab 存在时不受影响）。
   */
  it('前台是 dock-only 会话 ⇒ 单元行不让出（它没有子行可亮）', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'docked' }];
    const docked = [session({ sessionId: 'docked', dockedOnly: true })];
    expect(unitsWithListedActiveSession(refs, docked)).toEqual(new Set());
    // 同一会话由中心承载时（字段 false），照常让出。
    const centered = [session({ sessionId: 'docked', dockedOnly: false })];
    expect(unitsWithListedActiveSession(refs, centered)).toEqual(new Set([MAIN_KEY]));
  });
});

describe('isDockedOnlySession — 读会话自身的字段（唯一判据）', () => {
  it('dockedOnly === true ⇒ 隐藏', () => {
    expect(isDockedOnlySession(session({ sessionId: 'x', dockedOnly: true }))).toBe(true);
  });

  it('dockedOnly === false ⇒ 列出（中心承载 / 中心 tab 关闭后的恢复入口）', () => {
    expect(isDockedOnlySession(session({ sessionId: 'x', dockedOnly: false }))).toBe(false);
  });

  it('字段缺省（更老的后端）⇒ 按 false 处理：宁可多列一行，也不要凭空隐藏', () => {
    const legacy = { ...session({ sessionId: 'x' }) } as Partial<SessionView>;
    delete legacy.dockedOnly;
    expect(isDockedOnlySession(legacy as SessionView)).toBe(false);
  });
});

describe('isSameSession', () => {
  it('kind 与 sessionId 必须同时相等（只比 id 就是第二套判据）', () => {
    const chat = session({ sessionId: 'x', kind: 'chat' });
    const terminal = session({ sessionId: 'x', kind: 'terminal' });
    expect(isSameSession(chat, { kind: 'chat', sessionId: 'x' })).toBe(true);
    expect(isSameSession(chat, terminal)).toBe(false);
    expect(isSameSession(terminal, { kind: 'terminal', sessionId: 'y' })).toBe(false);
  });

  it('任一侧缺失返回 false（未注册 / 无前台会话）', () => {
    const terminal = session({ sessionId: 'x' });
    expect(isSameSession(terminal, null)).toBe(false);
    expect(isSameSession(undefined, terminal)).toBe(false);
    expect(isSameSession(null, null)).toBe(false);
  });
});

describe('tabSession', () => {
  const chat = session({ sessionId: 'chat-1', kind: 'chat', title: '修一下登录' });
  const terminal = session({ sessionId: 'pty-1', kind: 'terminal' });

  it('chat tab 用 data.sessionId 命中 chat 会话', () => {
    const tab = tabWith({ kind: 'agent-chat', sessionId: 'chat-1' });
    expect(tabSession(tab, [terminal, chat])?.sessionId).toBe('chat-1');
  });

  it('terminal tab 用 data.ptySessionId 命中 terminal 会话', () => {
    const tab = tabWith({ kind: 'terminal', agentId: null, ptySessionId: 'pty-1' });
    expect(tabSession(tab, [chat, terminal])?.sessionId).toBe('pty-1');
  });

  it('kind 必须同时命中：同 id 的另一 kind 不算命中（id 空间互不相干）', () => {
    const colliding = session({ sessionId: 'same', kind: 'terminal' });
    const chatTab = tabWith({ kind: 'agent-chat', sessionId: 'same' });
    expect(tabSession(chatTab, [colliding])).toBeNull();
  });

  it('未注册 / 尚未创建 PTY 时返回 null', () => {
    expect(tabSession(tabWith({ kind: 'terminal', agentId: null }), [terminal])).toBeNull();
    expect(tabSession(tabWith({ kind: 'agent-chat' }), [chat])).toBeNull();
    expect(tabSession(null, [chat])).toBeNull();
  });

  it('其它 kind 的 tab（file / diff …）没有会话身份', () => {
    const tab = tabWith({
      kind: 'file',
      filePath: '/a.ts',
      fileName: 'a.ts',
      content: { path: '/a.ts', content: '', size: 0, is_binary: false },
      isDirty: false,
    });
    expect(tabSession(tab, [chat, terminal])).toBeNull();
  });
});

describe('sessionTab（tabSession 的逆）', () => {
  it('会话 → 承载它的 tab；terminal 用 ptySessionId', () => {
    const terminal = session({ sessionId: 'pty-1', kind: 'terminal' });
    const tabs = [
      tabWith({ kind: 'agent-chat', sessionId: 'chat-1' }, 'chat-tab'),
      tabWith({ kind: 'terminal', agentId: null, ptySessionId: 'pty-1' }, 'term-tab'),
    ];
    expect(sessionTab(terminal, tabs)?.id).toBe('term-tab');
  });

  it('找不到（tab 已关闭）返回 null', () => {
    const terminal = session({ sessionId: 'pty-1', kind: 'terminal' });
    expect(sessionTab(terminal, [])).toBeNull();
  });
});

describe('isLiveSession / isBusySession —— 两个不同的问题', () => {
  it('进程还活着：running / awaitingApproval / ready 都算，终止态不算', () => {
    for (const state of ['running', 'awaitingApproval', 'ready'] as const) {
      expect(isLiveSession(session({ sessionId: 'a', state }))).toBe(true);
    }
    for (const state of ['stopped', 'failed'] as const) {
      expect(isLiveSession(session({ sessionId: 'a', state }))).toBe(false);
    }
  });

  it('正在干活：只有 running / awaitingApproval', () => {
    for (const state of ['running', 'awaitingApproval'] as const) {
      expect(isBusySession(session({ sessionId: 'a', state }))).toBe(true);
    }
    // ready = agent 干完了（进程还在等下一次输入）—— 关 tab 时不该弹「它还在跑」。
    for (const state of ['ready', 'stopped', 'failed'] as const) {
      expect(isBusySession(session({ sessionId: 'a', state }))).toBe(false);
    }
  });
});

describe('shouldShowSessionRowStatus —— 侧栏行尾只画「需要你」的状态点', () => {
  it.each(['running', 'awaitingApproval', 'failed'] as const)('%s 显示状态点', (state) => {
    expect(shouldShowSessionRowStatus(state)).toBe(true);
  });

  it.each(['ready', 'stopped', 'unverified'] as const)('%s 不画状态点', (state) => {
    expect(shouldShowSessionRowStatus(state)).toBe(false);
  });
});

describe('selectLatestSessionForUnit —— 点图标时该接回哪一条', () => {
  const early = '2026-10-31T10:00:00.000Z';
  const late = '2026-11-02T08:30:00.000Z';
  const middle = '2026-11-01T12:00:00.000Z';

  it('按 updatedAt 取最近运行（乱序输入也要对 —— 不依赖数组顺序）', () => {
    // `updatedAt` 只在运行状态迁移时刷新（查看 / 改名不刷新）：是「最近跑过任务」而不是
    // 「最近创建」。反过来按 `startedAt` 会把更早开始、最近还在跑的那条漏掉。
    const sessions = [
      session({ sessionId: 'late-start-quiet', startedAt: late, updatedAt: early }),
      session({ sessionId: 'early-start-active', startedAt: early, updatedAt: late }),
      session({ sessionId: 'middle', startedAt: middle, updatedAt: middle }),
    ];
    expect(selectLatestSessionForUnit(sessions, MAIN_KEY, 'terminal')?.sessionId).toBe(
      'early-start-active',
    );

    // 反序输入 → 同一答案（把「哪条更新」寄托在顺序上就会在这里分叉）
    const reversed = [...sessions].reverse();
    expect(selectLatestSessionForUnit(reversed, MAIN_KEY, 'terminal')?.sessionId).toBe(
      'early-start-active',
    );
  });

  it('kind 隔离：chat 不被 terminal 的会话命中', () => {
    const sessions = [session({ sessionId: 'term-new', kind: 'terminal', startedAt: late })];
    expect(selectLatestSessionForUnit(sessions, MAIN_KEY, 'chat')).toBeNull();
    expect(selectLatestSessionForUnit(sessions, MAIN_KEY, 'terminal')?.sessionId).toBe('term-new');
  });

  it('与侧栏运行优先解耦：取 updatedAt 最大的那条，即使侧栏首行是更久前起跑的运行会话', () => {
    // 后端快照顺序：运行优先组在前 ⇒ long-running（running，10:00 起跑后未变状态）在首行；
    // just-finished 已经跑完（ready），不在优先组，但 updatedAt 更新（12:00 刚跑完一轮）。
    const sidebarOrdered = [
      session({
        sessionId: 'long-running',
        state: 'running',
        startedAt: early,
        updatedAt: middle,
      }),
      session({
        sessionId: 'just-finished',
        state: 'ready',
        startedAt: early,
        updatedAt: late,
      }),
    ];

    // 侧栏分组保持后端顺序（前端不重排）
    expect((sessionsByUnit(sidebarOrdered).get(MAIN_KEY) ?? []).map((s) => s.sessionId)).toEqual([
      'long-running',
      'just-finished',
    ]);
    // 「接回上一次」问的是最近跑过任务的那条，与列表首行刻意解耦
    expect(selectLatestSessionForUnit(sidebarOrdered, MAIN_KEY, 'terminal')?.sessionId).toBe(
      'just-finished',
    );
  });

  it('unit 隔离：worktree 的会话不会被主仓命中（反之亦然）', () => {
    const sessions = [session({ sessionId: 'wt', workspaceKey: WT_KEY })];
    expect(selectLatestSessionForUnit(sessions, MAIN_KEY, 'terminal')).toBeNull();
    expect(selectLatestSessionForUnit(sessions, WT_KEY, 'terminal')?.sessionId).toBe('wt');
  });

  it('未 listed（用户没发过输入）的会话不参与 —— 否则第一次点图标就接回一个空会话', () => {
    const sessions = [session({ sessionId: 'silent', startedAt: late, hasUserInput: false })];
    expect(selectLatestSessionForUnit(sessions, MAIN_KEY, 'terminal')).toBeNull();

    // 去掉噪声后，真正用过的那条才被选中
    const listed = session({ sessionId: 'listed', startedAt: early });
    expect(selectLatestSessionForUnit([...sessions, listed], MAIN_KEY, 'terminal')?.sessionId).toBe(
      'listed',
    );
  });

  it('只有占位标签的会话不算「上次那一条」（它还没进侧栏）', () => {
    const unnamed = session({
      sessionId: 'unnamed',
      startedAt: late,
      title: 'claude-code · neeko',
      titleSource: 'placeholder',
    });
    expect(selectLatestSessionForUnit([unnamed], MAIN_KEY, 'terminal')).toBeNull();
  });

  it('无命中返回 null（注册表为空）', () => {
    expect(selectLatestSessionForUnit([], MAIN_KEY, 'chat')).toBeNull();
  });

  /**
   * 右侧 dock 里的会话不是「上一次那条主会话」：种类入口不应把用户带回它。
   * 只隐藏 `dockedOnly` 的；关闭中心 tab 后的恢复条目（字段 false）仍是候选。
   */
  it('dockedOnly 的会话不参与最近会话选择', () => {
    const sessions = [
      session({ sessionId: 'docked', startedAt: late, dockedOnly: true }),
      session({ sessionId: 'center', startedAt: early }),
    ];
    expect(selectLatestSessionForUnit(sessions, MAIN_KEY, 'terminal')?.sessionId).toBe('center');
  });

  it('dockedOnly 过滤不影响没有 tab 的恢复条目（停止态仍可被接回）', () => {
    const stopped = session({ sessionId: 'stopped', state: 'stopped', startedAt: late });
    expect(selectLatestSessionForUnit([stopped], MAIN_KEY, 'terminal')?.sessionId).toBe('stopped');
  });
});

describe('成员会话（归属 teamMember）不归用户管', () => {
  it('isTeamMemberSession 只看归属（不看标题 / 状态 / kind）', () => {
    expect(isTeamMemberSession(memberSession('m1'))).toBe(true);
    expect(isTeamMemberSession(session({ sessionId: 'u1' }))).toBe(false);
    // 未输入的成员会话照样是成员会话 —— 归属是起进程时的事实，与「用没用过」无关
    expect(isTeamMemberSession(memberSession('m2', { hasUserInput: false }))).toBe(true);
  });

  it('sessionsByUnit 跳过成员会话（它们归花名册，六态 / 租约 / 待批队列只在面板）', () => {
    const byUnit = sessionsByUnit([
      session({ sessionId: 'mine', startedAt: '2026-10-31T10:00:00.000Z' }),
      memberSession('lead'),
    ]);
    expect(byUnit.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['mine']);
  });

  it('成员会话是唯一的会话时，该单元没有子列表（成员归项目层的团队容器行）', () => {
    expect(sessionsByUnit([memberSession('lead')]).size).toBe(0);
  });

  it('selectLatestSessionForUnit 跳过成员会话（点种类图标不得接回成员的 PTY）', () => {
    const sessions = [
      session({ sessionId: 'mine', startedAt: '2026-10-31T10:00:00.000Z' }),
      // 更新的一条，唯一拥有者不是用户
      memberSession('lead', { startedAt: '2026-11-17T10:00:00.000Z' }),
    ];
    expect(selectLatestSessionForUnit(sessions, MAIN_KEY, 'terminal')?.sessionId).toBe('mine');
    // 只有成员会话 ⇒ 没有可接回的那一条（用户在这里从没开过会话）
    expect(selectLatestSessionForUnit([memberSession('lead')], MAIN_KEY, 'terminal')).toBeNull();
  });

  it('unitsWithListedActiveSession 不把成员会话计入（代表它的是项目层团队行，不是本单元的子行）', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'lead' }];
    expect(unitsWithListedActiveSession(refs, [memberSession('lead')])).toEqual(new Set());
  });
});

/**
 * 「前台是哪条会话」的唯一命中判据（两个共享函数）。
 *
 * 三个消费点（子行高亮 / 父行让出 / 团队行当前）共用它，因此这条判据只允许有一份。
 */
describe('sessionOfRef / firstForegroundSession —— 前台会话的唯一命中判据', () => {
  const ref = (
    sessionId: string,
    workspaceKey = MAIN_KEY,
    kind: SessionRef['kind'] = 'terminal',
  ): SessionRef => ({
    workspaceKey,
    kind,
    sessionId,
  });

  it('sessionOfRef：单元 + kind + id 同时相等才命中', () => {
    const sessions = [session({ sessionId: 'a' })];
    expect(sessionOfRef(ref('a'), sessions)?.sessionId).toBe('a');
    // 同 id 的另一单元 / 另一 kind 都不算命中（裸 id 或路径前缀都是第二套判据）
    expect(sessionOfRef(ref('a', WT_KEY), sessions)).toBeUndefined();
    expect(sessionOfRef(ref('a', MAIN_KEY, 'chat'), sessions)).toBeUndefined();
    expect(sessionOfRef(ref('ghost'), sessions)).toBeUndefined();
    // 空快照 / 空 ref 都不会凭空命中
    expect(sessionOfRef(ref('a'), [])).toBeUndefined();
  });

  it('firstForegroundSession：第一个命中的 ref 说了算', () => {
    const sessions = [session({ sessionId: 'center' }), session({ sessionId: 'docked' })];
    // 停靠槽在前也不影响 —— 顺序即前台优先级，谁先命中谁就是「当前」
    expect(firstForegroundSession([ref('docked'), ref('center')], sessions)?.sessionId).toBe(
      'docked',
    );
    // 第一条 ref 没命中（未注册 / 已消失）⇒ 才看下一条
    expect(firstForegroundSession([ref('ghost'), ref('center')], sessions)?.sessionId).toBe(
      'center',
    );
    expect(firstForegroundSession([], sessions)).toBeNull();
    expect(firstForegroundSession([ref('ghost')], sessions)).toBeNull();
  });
});

describe('foregroundTeamId —— 侧栏团队行的「当前」提示', () => {
  it('前台是成员会话 ⇒ 返回它的 teamId', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'lead' }];
    expect(foregroundTeamId(refs, [memberSession('lead', {}, 'tm_42')])).toBe('tm_42');
  });

  it('前台是用户自己的会话 ⇒ null（团队行不该标「当前」）', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'mine' }];
    expect(
      foregroundTeamId(refs, [session({ sessionId: 'mine' }), memberSession('lead')]),
    ).toBeNull();
  });

  it('前台会话不在快照里（未注册 / 已消失）⇒ null', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'ghost' }];
    expect(foregroundTeamId(refs, [memberSession('lead')])).toBeNull();
    expect(foregroundTeamId([], [memberSession('lead')])).toBeNull();
  });

  it('单元隔离：同 id 的另一单元的成员会话不算（kind 也要同时相等）', () => {
    const refs = [{ workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'lead' }];
    expect(foregroundTeamId(refs, [memberSession('lead', { workspaceKey: WT_KEY })])).toBeNull();
    expect(foregroundTeamId(refs, [memberSession('lead', { kind: 'chat' })])).toBeNull();
  });

  it('ref 顺序即前台优先级：第一个命中的 ref 说了算', () => {
    const refs = [
      { workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'lead-a' },
      { workspaceKey: WT_KEY, kind: 'terminal' as const, sessionId: 'lead-b' },
    ];
    const sessions = [
      memberSession('lead-b', { workspaceKey: WT_KEY }, 'tm_b'),
      memberSession('lead-a', { workspaceKey: MAIN_KEY }, 'tm_a'),
    ];
    expect(foregroundTeamId(refs, sessions)).toBe('tm_a');
  });

  /**
   * 中心前台是**用户自己的**会话、停靠槽里是成员会话 ⇒ 团队行**不**标「当前」。
   *
   * 与 `UnitSessionList.activeSession` 同一条「第一个命中的 ref 说了算」规则：越过中心那条
   * 去停靠槽里找成员会话，会让「当前」同时出现在用户的会话行与团队行上（停靠不改「当前」事实，
   * 但停靠槽的会话在前有中心前台时并不是用户在看的那个）。
   */
  it('中心前台是用户会话、停靠槽是成员会话 ⇒ null（不得越过中心那条）', () => {
    const refs = [
      { workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'mine' },
      { workspaceKey: MAIN_KEY, kind: 'terminal' as const, sessionId: 'lead' },
    ];
    expect(
      foregroundTeamId(refs, [session({ sessionId: 'mine' }), memberSession('lead')]),
    ).toBeNull();
  });
});

/**
 * 成员会话的归属：**只看 `attribution`，不看单元**。
 *
 * 这条是容器模型的全部依据 —— 一旦这里开始看 `workspaceKey`，成员空间（每人一棵树）到来时
 * 侧栏就会漏人，而漏人是静默的（面板里还看得见，只是侧栏少了一行）。
 */
describe('memberSessionsByTeam', () => {
  it('按 (teamId, memberId) 分组：跨单元的成员会话落到同一个队下', () => {
    const byTeam = memberSessionsByTeam([
      memberSession('lead', { workspaceKey: MAIN_KEY }, 'tm_1', 'lead@tm_1'),
      memberSession('w1', { workspaceKey: WT_KEY }, 'tm_1', 'w1@tm_1'),
      memberSession('other', { workspaceKey: WT_KEY }, 'tm_2', 'w1@tm_2'),
    ]);

    expect(byTeam.get('tm_1')?.get('lead@tm_1')?.sessionId).toBe('lead');
    // 同一个队、另一个单元（成员可以跑在别的树里）—— 容器据此跨单元。
    expect(byTeam.get('tm_1')?.get('w1@tm_1')?.sessionId).toBe('w1');
    expect(byTeam.get('tm_2')?.get('w1@tm_2')?.sessionId).toBe('other');
  });

  it('用户自己的会话不参与（成员行只认 teamMember 归属）', () => {
    const byTeam = memberSessionsByTeam([session({ sessionId: 'mine' })]);
    expect(byTeam.size).toBe(0);
  });

  it('同一成员有活会话与已终止的旧会话 ⇒ 取活的那条（否则点成员行打不开）', () => {
    const byTeam = memberSessionsByTeam([
      memberSession('old', {
        workspaceKey: WT_KEY,
        state: 'stopped',
        startedAt: '2026-11-02T09:00:00.000Z',
      }),
      memberSession('live', {
        workspaceKey: WT_KEY,
        state: 'running',
        startedAt: '2026-11-02T08:00:00.000Z',
      }),
    ]);

    expect(byTeam.get('tm_1')?.get('lead@tm_1')?.sessionId).toBe('live');
  });

  it('两条都活着 ⇒ 取最近运行活动的那条（不依赖快照顺序）', () => {
    // tiebreak 用 `updatedAt`（只在运行状态迁移时刷新）：两条都还活着时，最近有运行活动的
    // 那条才是成员行的当前会话；按 `startedAt` 会把更早创建、正在用的那条漏掉。
    const sessions = [
      memberSession('late-start-quiet', {
        workspaceKey: WT_KEY,
        state: 'ready',
        startedAt: '2026-11-02T11:00:00.000Z',
        updatedAt: '2026-11-02T11:00:00.000Z',
      }),
      memberSession('early-start-active', {
        workspaceKey: WT_KEY,
        state: 'running',
        startedAt: '2026-11-02T10:00:00.000Z',
        updatedAt: '2026-11-02T12:00:00.000Z',
      }),
    ];

    expect(memberSessionsByTeam(sessions).get('tm_1')?.get('lead@tm_1')?.sessionId).toBe(
      'early-start-active',
    );
    // 反序输入 → 同一答案（依赖数组顺序就会在这里分叉）
    expect(
      memberSessionsByTeam([...sessions].reverse())
        .get('tm_1')
        ?.get('lead@tm_1')?.sessionId,
    ).toBe('early-start-active');
  });

  it('没有会话的成员不会凭空出现（成员名只能来自花名册）', () => {
    const byTeam = memberSessionsByTeam([
      memberSession('w1', { workspaceKey: WT_KEY }, 'tm_1', 'w1@tm_1'),
    ]);

    expect([...(byTeam.get('tm_1')?.keys() ?? [])]).toEqual(['w1@tm_1']);
    // `lead@tm_1` 没有会话 ⇒ 不在这张表里；它的存在只由花名册回答。
    expect(byTeam.get('tm_1')?.has('lead@tm_1')).toBe(false);
  });
});

/**
 * 装配门控（design §6 G5 + implement.md 2.2 的门控清单）。
 *
 * 断言的是**注册与否**而不是图标外观：门控不成立时必须 `extraContributions` 为空且
 * `extraExtensions.length === 0` —— 那是「gutter 与今天逐字一致」在装配层的唯一表达。
 */
import type { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspSessionState } from '@/features/lsp/store/lspStore';
import { flushMicrotasks } from '@/testing/async';

import { useHierarchyLens } from '../useHierarchyLens';

const previewSentinel = vi.hoisted(() => ({ fn: vi.fn(() => 'line text') }));

/** 装配出来的 loader config（断言「lens 只走无副作用的 findBackground」）。 */
const captured = vi.hoisted(() => ({ config: null as null | Record<string, unknown> }));

const mocks = vi.hoisted(() => ({
  probe: vi.fn(async () => true),
  sessions: {} as Record<string, Record<string, LspSessionState>>,
  progressTokens: {} as Record<string, Record<string, string[]>>,
  /** `useLspImplementation` 的入参（断言 previewOf 被注入，Fix 3）。 */
  implementationParams: null as null | { previewOf?: unknown },
}));

vi.mock('../hierarchyContribution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hierarchyContribution')>();
  return {
    ...actual,
    createHierarchyLens: (config: Record<string, unknown>, cursor: unknown) => {
      captured.config = config;
      return actual.createHierarchyLens(config as never, cursor as never);
    },
  };
});

vi.mock('../../../hooks/openDocumentPreview', () => ({
  previewOfOpenDocument: previewSentinel.fn,
}));

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspRequest: vi.fn(),
  lspServerCapabilities: vi.fn(),
}));

// 与生产同构：`useLspImplementation` 返回**稳定引用**（useMemo 产物）。
// 每次渲染新建对象会让组装出的扩展世界 reconfigure —— 那正是下面的身份用例在钉的契约。
const IMPLEMENTATION_API = {
  findImplementations: vi.fn(async () => ({
    role: 'interface' as const,
    targets: [],
    truncated: false,
  })),
  findSuper: vi.fn(async () => ({
    role: 'implementation' as const,
    targets: [],
    truncated: false,
  })),
  findBackground: vi.fn(async () => ({
    role: 'interface' as const,
    targets: [],
    truncated: false,
  })),
  canReverse: () => false,
};

vi.mock('@/features/lsp', () => ({
  useLspImplementation: (params: { previewOf?: unknown }) => {
    mocks.implementationParams = params;
    return IMPLEMENTATION_API;
  },
}));

vi.mock('@/features/lsp/store/lspStore', () => ({
  useLspStore: Object.assign(
    (selector: (s: unknown) => unknown) =>
      selector({ sessions: mocks.sessions, progressTokens: mocks.progressTokens }),
    {
      getState: () => ({ sessions: mocks.sessions, progressTokens: mocks.progressTokens }),
      subscribe: () => () => {},
    },
  ),
}));

vi.mock('../hierarchyReadiness', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hierarchyReadiness')>();
  return {
    ...actual,
    probeImplementationSupport: (...args: [string, string, string | undefined]) =>
      mocks.probe(...args),
  };
});

const VIEW_REF = { current: null } as React.MutableRefObject<EditorView | null>;
const LANGUAGE_REF = { current: 'go' } as React.MutableRefObject<string | null>;

/** 点击分流执行器（生产由 `useHierarchyActivation` 提供稳定引用）。 */
const activate = vi.fn();

interface Params {
  projectPath?: string | null;
  languageId?: string | null;
  lspDocumentUri?: string | null;
  enabled?: boolean;
  settingOn?: boolean;
  isActive?: boolean;
}

function useTestLens({
  projectPath = '/repo',
  languageId = 'go',
  lspDocumentUri = 'file:///repo/src/a.go',
  enabled = true,
  settingOn = true,
  isActive = true,
}: Params) {
  return useHierarchyLens({
    projectPath,
    lspDocumentUri,
    languageId,
    lspLanguageIdRef: LANGUAGE_REF,
    editorViewRef: VIEW_REF,
    projectionKey: 'tab-1',
    isActive,
    enabled,
    settingOn,
    activate,
  });
}

function render(overrides: Params = {}) {
  return renderHook((props: Params) => useTestLens(props), { initialProps: overrides });
}

describe('useHierarchyLens 装配门控', () => {
  beforeEach(() => {
    mocks.probe.mockReset().mockResolvedValue(true);
    mocks.implementationParams = null;
    captured.config = null;
    mocks.sessions = {
      '/repo': { go: { languageId: 'go', serverName: 'gopls', status: 'ready' } },
    };
    mocks.progressTokens = {};
  });

  it('全部门控成立 → 注册贡献并给出扩展', async () => {
    const { result } = render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.extraExtensions).not.toHaveLength(0);
    expect(result.current.extraExtensions).toHaveLength(1);
  });

  it('重复渲染返回同一个装配对象（扩展世界不得因渲染而 reconfigure）', async () => {
    const { result, rerender } = render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.extraExtensions).not.toHaveLength(0);
    const first = result.current;
    rerender({});
    expect(result.current).toBe(first);
    expect(result.current.extraExtensions).toBe(first.extraExtensions);
  });

  it('服务器自述不支持 → 不注册贡献（G5：gutter 与今天逐字一致）', async () => {
    // 探测是异步的：必须**先确认它真的被调用**并等它落定，再断言结果仍是空 ——
    // 否则「初始即空」会让 waitFor 立即通过（false-green）。
    mocks.probe.mockResolvedValue(false);
    const { result } = render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.probe).toHaveBeenCalledTimes(1);
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.extraExtensions).toEqual([]);
  });

  it('切换 projectPath / languageId → 能力判定立即回到未知（不沿用上一会话的 true）', async () => {
    const { result, rerender } = render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.extraExtensions).not.toHaveLength(0);

    // 新会话 key 的探测悬空（永不 resolve）：若沿用旧会话的 `true`，贡献会一直挂着，
    // 即「不支持的语言上装配了一整套会发请求的 lens」。
    mocks.probe.mockReturnValue(new Promise<boolean>(() => {}));
    rerender({ projectPath: '/other', languageId: 'rust' });
    expect(result.current.extraExtensions).toEqual([]);
  });

  it('设置项关闭 → 不注册贡献，也不去探测能力', async () => {
    const { result } = render({ settingOn: false });
    expect(result.current.extraExtensions).toEqual([]);
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it('不可编辑 tab（只读 / 超大）→ 不注册贡献', async () => {
    const { result } = render({ enabled: false });
    expect(result.current.extraExtensions).toEqual([]);
  });

  it('语言 id 未落定（会话未握手）→ 不注册贡献', async () => {
    const { result } = render({ languageId: null });
    expect(result.current.extraExtensions).toEqual([]);
  });

  it('无 LSP 文档 uri（jdt 展示页 / 未挂载）→ 不注册贡献', async () => {
    const { result } = render({ lspDocumentUri: null });
    expect(result.current.extraExtensions).toEqual([]);
  });

  it('lens 只装配无副作用的 findBackground（不得走带 preauth/预读的跳转通道）', async () => {
    const { result } = render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.extraExtensions).not.toHaveLength(0);
    // Fix 1 的核心契约：调度器拿到的是后台查询，不是 findImplementations / findSuper
    //（后两者走 lsp_go_to_*，每次都会记账 preauth 并预读目标文件）。
    expect(captured.config?.findBackground).toBe(IMPLEMENTATION_API.findBackground);
    expect(captured.config?.findBackground).not.toBe(IMPLEMENTATION_API.findImplementations);
    expect(captured.config?.findSuper).toBeUndefined();
    expect(captured.config?.findImplementations).toBeUndefined();
  });

  it('会话状态参与探测键（状态变化即重探，不用失效钩子）', async () => {
    mocks.sessions = {
      '/repo': { go: { languageId: 'go', serverName: 'gopls', status: 'indexing' } },
    };
    render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.probe).toHaveBeenCalledWith('/repo', 'go', 'indexing');
  });

  it('lens 注入与键位共用的 previewOf（Fix 3：候选列表在两个入口都有行文本）', async () => {
    const { result } = render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.extraExtensions).not.toHaveLength(0);
    // 同一份实现（身份相等），不是「另一个长得像的函数」—— 两处各写一份就会飘。
    expect(mocks.implementationParams?.previewOf).toBe(previewSentinel.fn);
  });

  it('活动态不进装配依赖：isActive 翻转不重建扩展世界（运行期门控）', async () => {
    const { result, rerender } = render({ isActive: true });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.extraExtensions).toHaveLength(1);
    const first = result.current.extraExtensions;

    rerender({ isActive: false });

    // 装配产物身份不变 ⇒ 没有 reconfigure（活动态由 loader 的运行期门控读 ref 决定）。
    expect(result.current.extraExtensions).toBe(first);
  });

  it('活动态经 ref 交给 loader 的运行期门控（值变化即生效，不重建扩展）', async () => {
    const { result, rerender } = render({ isActive: false });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.extraExtensions).toHaveLength(1);
    const isActiveOfConfig = captured.config?.isActive as () => boolean;
    expect(isActiveOfConfig()).toBe(false);

    rerender({ isActive: true });
    // 同一个 getter（身份不变）读到新值 —— 这正是「运行期门控」的判据。
    expect(captured.config?.isActive).toBe(isActiveOfConfig);
    expect(isActiveOfConfig()).toBe(true);
  });
});

/**
 * `LspPanel` 的「反编译引用」开关 → 后端热更新推送链路（AC4）。
 *
 * 盯的是**一条链路**而不是一个纯函数：UI 改动 → 落盘 → `lsp_push_settings_change`。
 * 缺了后半段，设置虽然保存了但要重启会话才生效 —— 那正是本次要消除的痛点。
 */
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockPushSettingsChange = vi.hoisted(() => vi.fn());
const mockGetExtensionMap = vi.hoisted(() => vi.fn());

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspGetExtensionMap: (...args: unknown[]) => mockGetExtensionMap(...args),
  lspPushSettingsChange: (...args: unknown[]) => mockPushSettingsChange(...args),
}));

vi.mock('@/features/lsp/api/languageMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/lsp/api/languageMap')>();
  return {
    ...actual,
    applyCustomServersFromConfig: vi.fn(),
    applyBackendExtensionMap: vi.fn(),
  };
});

vi.mock('@/features/lsp/store/lspStore', () => ({
  useLspStore: {
    getState: () => ({ refreshExtensionConflicts: vi.fn() }),
  },
}));

/** 可变活跃项目：两条用例分别覆盖「有项目」与「无项目」。 */
const projectState = vi.hoisted(() => ({ path: '/proj/java-demo' as string | null }));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: <T,>(selector: (s: { activeProject: { path: string } | null }) => T): T =>
    selector({ activeProject: projectState.path ? { path: projectState.path } : null }),
}));

import type { AppConfig } from '@/features/settings/types';
import { flushMicrotasks } from '@/testing/async';

import LspPanel from '../LspPanel';

function baseConfig(): AppConfig {
  return {
    lsp: {
      autoStart: 'onFirstFile',
      deactivateStopMinutes: 30,
      customServers: [],
      importStrategy: 'auto',
      hierarchyGutter: true,
      serverSettings: {},
    },
  } as AppConfig;
}

/**
 * 定位「反编译引用」那一行的开关。
 *
 * `Switch` 是 Radix Root，标题是**兄弟节点**而非关联 label —— 所以生产代码显式给了
 * `aria-label`（无关联 label 的开关本就应该有可访问名称）。测试据此走标准
 * `getByRole('switch', { name })`，不触碰 DOM 节点结构。
 */
function decompiledRefsSwitch(): HTMLElement {
  return screen.getByRole('switch', { name: /Search references in decompiled sources/i });
}

describe('LspPanel — decompiled references toggle', () => {
  beforeEach(() => {
    projectState.path = '/proj/java-demo';
    mockPushSettingsChange.mockReset().mockResolvedValue(1);
    mockGetExtensionMap.mockReset().mockResolvedValue({ map: [] });
  });

  it('should_persist_and_push_the_same_path_on_toggle', async () => {
    const onConfigChange = vi.fn().mockResolvedValue(undefined);
    render(<LspPanel config={baseConfig()} onConfigChange={onConfigChange} />);

    await userEvent.click(decompiledRefsSwitch());

    // 落盘在前（设置不能因为推送失败而丢失）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(onConfigChange).toHaveBeenCalledTimes(1);
    // 推送紧随其后，且只推服务器设置子树（不推纯前端策略）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockPushSettingsChange).toHaveBeenCalledWith('/proj/java-demo', {
      java: { references: { includeDecompiledSources: true } },
    });

    // **单一事实源**：落盘的路径必须与推送的路径逐字一致。
    // 历史上两者各用一套键（落盘 `includeDecompiledReferences`、后端读
    // `projectSettings`），用户的改动永远进不了会话 —— 而两条断言各自都通过。
    const persisted = onConfigChange.mock.calls[0][0] as {
      lsp: { serverSettings: Record<string, unknown> };
    };
    const pushed = mockPushSettingsChange.mock.calls[0][1] as Record<string, unknown>;
    expect(persisted.lsp.serverSettings).toEqual(pushed);
  });

  it('should_show_the_spec_default_before_any_user_choice', () => {
    // 未配置时必须显示 spec 的默认值（与插件默认同值）：否则面板显示「开」
    // 而服务器实际是「关」，用户会以为自己改过。
    render(<LspPanel config={baseConfig()} onConfigChange={vi.fn()} />);
    expect(decompiledRefsSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('should_not_push_when_no_project_is_active', async () => {
    // 无活跃项目 ⇒ 没有可推送的会话；推送被跳过但设置仍要落盘
    projectState.path = null;
    const onConfigChange = vi.fn().mockResolvedValue(undefined);
    render(<LspPanel config={baseConfig()} onConfigChange={onConfigChange} />);

    await userEvent.click(decompiledRefsSwitch());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onConfigChange).toHaveBeenCalled();
    expect(mockPushSettingsChange).not.toHaveBeenCalled();
  });
});

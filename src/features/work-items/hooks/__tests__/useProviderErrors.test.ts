/**
 * Provider 错误 / 不可用原因聚合的**行为契约**。
 *
 * 钉住四条（每条的反面都是一类真实坏行为）：
 * 1. 只显示**第一条**有内容的错误（横幅只有一行，拼三条没人读完）；
 * 2. 错误句带 provider 名字（不点名就不知道是谁坏了）；
 * 3. 重试一次重拉**全部** provider（重试入口只有一个，不能让用户猜该点哪个）；
 * 4. 不可用原因与读失败走**两条**通道（前者要装工具 / 去设置页，后者才该重试）。
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  namedProviderError,
  useTaskProviderAvailability,
  useTaskProviderErrors,
} from '../useProviderErrors';

function input(label: string, suffix: string, error: string | null = null) {
  return { label, suffix, error, refresh: vi.fn() };
}

describe('namedProviderError', () => {
  it('没有错误时返回 null（不是空串 —— 空串会让调用方误判「有错误」）', () => {
    expect(namedProviderError('GitHub', ' PR', null)).toBeNull();
  });

  it('拼成「名字 + 后缀: 原因」', () => {
    expect(namedProviderError('GitHub', ' PR', 'boom')).toBe('GitHub PR: boom');
    expect(namedProviderError('Linear', '', 'boom')).toBe('Linear: boom');
  });
});

describe('useTaskProviderErrors', () => {
  it('只显示第一条有内容的错误，并带上它的 provider 名字', () => {
    const { result } = renderHook(() =>
      useTaskProviderErrors(
        input('GitHub', ' PR', 'gh exploded'),
        input('GitLab', ' MR', 'glab exploded'),
        input('Linear', '', 'linear exploded'),
      ),
    );

    expect(result.current.message).toBe('GitHub PR: gh exploded');
  });

  it('前一条干净时显示下一条', () => {
    const { result } = renderHook(() =>
      useTaskProviderErrors(
        input('GitHub', ' PR'),
        input('GitLab', ' MR', 'glab exploded'),
        input('Linear', '', null),
      ),
    );

    expect(result.current.message).toBe('GitLab MR: glab exploded');
  });

  it('全部干净时 message 为 null', () => {
    const { result } = renderHook(() =>
      useTaskProviderErrors(input('GitHub', ' PR'), input('GitLab', ' MR'), input('Linear', '')),
    );

    expect(result.current.message).toBeNull();
  });

  it('重试一次重拉全部 provider', () => {
    const github = input('GitHub', ' PR', 'a');
    const gitlab = input('GitLab', ' MR', 'b');
    const linear = input('Linear', '', 'c');

    const { result } = renderHook(() => useTaskProviderErrors(github, gitlab, linear));
    result.current.refresh();

    expect(github.refresh).toHaveBeenCalledTimes(1);
    expect(gitlab.refresh).toHaveBeenCalledTimes(1);
    expect(linear.refresh).toHaveBeenCalledTimes(1);
  });

  it('相同输入下 refresh 身份稳定（否则下游 React.memo 每帧失效）', () => {
    const github = input('GitHub', ' PR', 'a');
    const gitlab = input('GitLab', ' MR', 'b');
    const linear = input('Linear', '', 'c');

    const { result, rerender } = renderHook(() => useTaskProviderErrors(github, gitlab, linear));
    const first = result.current.refresh;
    rerender();

    expect(result.current.refresh).toBe(first);
  });
});

describe('useTaskProviderAvailability', () => {
  it('GitLab 的原因胜出，原样透传（原因串已自带 provider 名字）', () => {
    const { result } = renderHook(() =>
      useTaskProviderAvailability(
        { blockedReason: 'GitLab CLI (glab) is not installed' },
        { blockedReason: 'Linear is not connected' },
      ),
    );

    expect(result.current.message).toBe('GitLab CLI (glab) is not installed');
  });

  it('GitLab 可用时取 Linear 的原因', () => {
    const { result } = renderHook(() =>
      useTaskProviderAvailability(
        { blockedReason: null },
        { blockedReason: 'Linear is not connected' },
      ),
    );

    expect(result.current.message).toBe('Linear is not connected');
  });

  it('全部可用时为 null', () => {
    const { result } = renderHook(() =>
      useTaskProviderAvailability({ blockedReason: null }, { blockedReason: null }),
    );

    expect(result.current.message).toBeNull();
  });

  it('不收 GitHub：它的原因由头部专属展示位负责，避免同屏重复', () => {
    // 签名只有两个参数是**契约**（GitHub 缺席）。类型层面就挡住了重复渲染。
    expect(useTaskProviderAvailability.length).toBe(2);
  });
});

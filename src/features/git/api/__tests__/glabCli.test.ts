// @vitest-environment node
/**
 * `probeGlabCli`：`glab` 安装/认证探测的唯一判据。
 *
 * 只 mock api 层。两条契约：
 * 1. 失败按「不可用」处理 —— 探测抛错时我们并不知道它能不能用，唯一诚实的结论是「不能保证」；
 * 2. 不缓存 —— 设置页的「重新检查」必须看到真实结果。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gitApi = vi.hoisted(() => ({
  isGlabInstalled: vi.fn(),
  isGlabAuthenticated: vi.fn(),
}));

vi.mock('../gitApi', () => gitApi);

import {
  GLAB_INSTALL_CHECK_FAILED_REASON,
  GLAB_LOGIN_CHECK_FAILED_REASON,
  GLAB_NOT_INSTALLED_REASON,
  GLAB_NOT_LOGGED_IN_REASON,
  probeGlabCli,
} from '../glabCli';

beforeEach(() => {
  gitApi.isGlabInstalled.mockReset();
  gitApi.isGlabAuthenticated.mockReset();
  gitApi.isGlabInstalled.mockResolvedValue(true);
  gitApi.isGlabAuthenticated.mockResolvedValue(true);
});

describe('probeGlabCli', () => {
  it('installed + authenticated ⇒ ready', async () => {
    await expect(probeGlabCli()).resolves.toEqual({ status: 'ready', reason: null });
  });

  it('not installed ⇒ blocked with install reason (never checks auth)', async () => {
    gitApi.isGlabInstalled.mockResolvedValue(false);

    await expect(probeGlabCli()).resolves.toEqual({
      status: 'blocked',
      reason: GLAB_NOT_INSTALLED_REASON,
    });
    expect(gitApi.isGlabAuthenticated).not.toHaveBeenCalled();
  });

  it('installed but not authenticated ⇒ blocked with login reason', async () => {
    gitApi.isGlabAuthenticated.mockResolvedValue(false);

    await expect(probeGlabCli()).resolves.toEqual({
      status: 'blocked',
      reason: GLAB_NOT_LOGGED_IN_REASON,
    });
  });

  it('install probe failure is blocked, not "installed"', async () => {
    gitApi.isGlabInstalled.mockRejectedValue(new Error('spawn failed'));

    await expect(probeGlabCli()).resolves.toEqual({
      status: 'blocked',
      reason: GLAB_INSTALL_CHECK_FAILED_REASON,
    });
  });

  it('auth probe failure is blocked', async () => {
    gitApi.isGlabAuthenticated.mockRejectedValue(new Error('timeout'));

    await expect(probeGlabCli()).resolves.toEqual({
      status: 'blocked',
      reason: GLAB_LOGIN_CHECK_FAILED_REASON,
    });
  });

  it('does not cache: a second call re-probes', async () => {
    await probeGlabCli();
    await probeGlabCli();

    expect(gitApi.isGlabInstalled).toHaveBeenCalledTimes(2);
  });
});

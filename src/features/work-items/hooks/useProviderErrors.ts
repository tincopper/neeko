/**
 * Provider 状态的**唯一聚合点**：错误横幅 + 不可用原因。
 *
 * 三个外部 provider（GitHub / GitLab / Linear）各有自己的读路径、错误位与可用性位；面板
 * 只需要「一句话 + 一个重试按钮」。这段聚合逻辑原本写在 `TasksPanel` 里，把那个文件推过
 * 300 行红线 —— 抽出的判据是「它没有任何 UI，只有选择与转发」。
 *
 * # 错误只显示第一条，不拼接
 *
 * 横幅只有一行。拼三条没人读完，而重试按钮只有一个 —— 一起重拉三个 provider
 * 比让用户猜「现在该点哪个」更诚实。
 *
 * # 为什么收最小形状 `{ error, refresh }` 而不是整个 provider 结果对象
 *
 * 收整个对象会让本 hook 依赖 `UseGithubPrsResult` 等三个具体类型，于是「新增第四个
 * provider」要改这里；收最小形状则只加一行调用。
 *
 * # 为什么调用方**不能**用 `{...provider, label}` 现造对象
 *
 * 展开会在每次 render 造出新对象 ⇒ 本文件所有 `useMemo` / `useCallback` 的依赖每帧失效
 * ⇒ `refresh` 身份每帧变 ⇒ `TasksPanelStatus` 的 `React.memo` 全灭（错误横幅的重试回调
 * 每帧换新）。所以这里收的是**标量参数**，不是对象：标量天然稳定。
 */
import { useCallback, useMemo } from 'react';

/** 一条 provider 错误的最小形状。 */
export interface ProviderErrorSource {
  /** 已带 provider 名字的错误句（`null` = 这条路径没坏）。 */
  error: string | null;
  refresh: () => void;
}

export interface ProviderErrors {
  /** 第一条有内容的错误（`null` = 都干净）。 */
  message: string | null;
  /** 一起重拉所有 provider。 */
  refresh: () => void;
}

/** 拼一条带 provider 名字的错误句（`null` = 该 provider 没出错）。 */
export function namedProviderError(
  label: string,
  suffix: string,
  error: string | null,
): string | null {
  return error === null ? null : `${label}${suffix}: ${error}`;
}

export function useProviderErrors(sources: ProviderErrorSource[]): ProviderErrors {
  const message = useMemo(
    () => sources.find((source) => source.error !== null)?.error ?? null,
    [sources],
  );

  const refresh = useCallback(() => {
    for (const source of sources) source.refresh();
  }, [sources]);

  return useMemo(() => ({ message, refresh }), [message, refresh]);
}

/** 一个 provider 在横幅里的呈现配置：名字 + 后缀 + 错误位 + 刷新入口。 */
export interface ProviderErrorInput {
  /** 呈现名（徽标 / 横幅文案的唯一来源，来自 provider 自己的模块）。 */
  label: string;
  /** 名词后缀（`' PR'` / `' MR'` / `''`）。 */
  suffix: string;
  error: string | null;
  refresh: () => void;
}

/**
 * Tasks 面板的 provider 错误 → 横幅（`TasksPanel` 只调这一个）。
 *
 * 参数是**标量**而不是展开的对象：见文件头「为什么调用方不能用 `{...provider, label}`」。
 */
export function useTaskProviderErrors(
  github: ProviderErrorInput,
  gitlab: ProviderErrorInput,
  linear: ProviderErrorInput,
): ProviderErrors {
  const {
    label: githubLabel,
    suffix: githubSuffix,
    error: githubError,
    refresh: refreshGithub,
  } = github;
  const {
    label: gitlabLabel,
    suffix: gitlabSuffix,
    error: gitlabError,
    refresh: refreshGitlab,
  } = gitlab;
  const {
    label: linearLabel,
    suffix: linearSuffix,
    error: linearError,
    refresh: refreshLinear,
  } = linear;

  const sources = useMemo<ProviderErrorSource[]>(
    () => [
      {
        error: namedProviderError(githubLabel, githubSuffix, githubError),
        refresh: refreshGithub,
      },
      {
        error: namedProviderError(gitlabLabel, gitlabSuffix, gitlabError),
        refresh: refreshGitlab,
      },
      {
        error: namedProviderError(linearLabel, linearSuffix, linearError),
        refresh: refreshLinear,
      },
    ],
    [
      githubLabel,
      githubSuffix,
      githubError,
      refreshGithub,
      gitlabLabel,
      gitlabSuffix,
      gitlabError,
      refreshGitlab,
      linearLabel,
      linearSuffix,
      linearError,
      refreshLinear,
    ],
  );
  return useProviderErrors(sources);
}

/** 一个 provider 的可用性位（用于「为什么没有数据」的提示）。 */
export interface ProviderAvailabilityInput {
  /** `null` = 可用；非空 = 不可用原因（**已自带 provider 名字**，不需要再拼标签）。 */
  blockedReason: string | null;
}

export interface ProviderAvailabilityNotice {
  /** 第一条不可用原因；`null` = 全部可用。 */
  message: string | null;
}

/**
 * 不可用原因 → 一条可读提示。
 *
 * 与错误横幅分开的理由：错误是「这次读失败了」，不可用是「这个来源根本不在这台机器上」。
 * 前者要重试，后者要装 CLI / 去设置页连一次 —— 把它们合成一条会让用户对着「没装 glab」
 * 反复点重试。
 *
 * # 为什么这里**没有** GitHub
 *
 * GitHub 的不可用原因已经在面板头部与勾选框并排显示（`TasksPanelHeader` 的
 * `githubBlockedReason`，见那里的「两个位置都渲染」）。再收一份会让同一句话在同一屏出现
 * 两次 —— 而用户会以为其中一个是另一回事。本 hook 只负责那些**没有专属展示位**的来源。
 *
 * 不拼 provider 标签：原因串本身已经点名（`GitLab CLI (glab) is not installed` /
 * `Linear is not connected…`）。再拼一次会得到 `GitLabGitLab CLI …`。
 */
export function useTaskProviderAvailability(
  gitlab: ProviderAvailabilityInput,
  linear: ProviderAvailabilityInput,
): ProviderAvailabilityNotice {
  const message = useMemo(
    () => gitlab.blockedReason ?? linear.blockedReason ?? null,
    [gitlab.blockedReason, linear.blockedReason],
  );

  return useMemo(() => ({ message }), [message]);
}

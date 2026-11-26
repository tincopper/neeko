import React, { useEffect, useMemo } from 'react';

import { FileStatsBar, PRCommitList } from '@/features/git';
import { useConfig } from '@/shared/contexts';
import { MarkdownPreview } from '@/ui/MarkdownPreview';

import { usePrDetail } from '../hooks/usePrDetail';
import type { TaskItem } from '../viewModel';

import TaskSourceBadge from './TaskSourceBadge';

/**
 * 详情里的 PR / MR 区（design §4.4 的 `pull_request` 动作条，**本期只落 read + open**）。
 *
 * GitHub PR 与 GitLab MR 走同一块 UI：两者在本期能力一致（list / view / 只读），
 * 而差异只在**叫法**与**状态词表是否被归一**。为两者各写一份组件，得到的是两份逐行
 * 相同的 JSX 加两处容易漏改的文案。
 *
 * # 为什么这里没有阶段轨 / 编辑 / 删除 / 执行区
 *
 * 那四块都是**本地**工作项的语义：stage 是我们自己的字段（PR 的状态在 GitHub 上）、编辑与
 * 删除写的是本地库、执行区要在本机起终端。把它们画在 PR 详情里，等于承诺「这个面板能改
 * GitHub 上的东西」—— 而这一版**只读**（design §8.2）。所以 PR 详情只呈现事实 + 一个出口。
 *
 * # 「在浏览器打开」为什么不在本组件里
 *
 * 它是**详情岛头部工具栏**的一员（与 Close 并排、同为图标按钮）。放在正文里时它是唯一的
 * 文字按钮，既占掉一行宽度、又让「关闭」孤零零地待在另一处 —— 同一个面板的两个出口分居
 * 两处。所以本组件只**报告**链接状态，由 [`WorkItemDetail`](./WorkItemDetail.tsx) 的头部
 * 工具栏统一渲染。
 *
 * 状态上报的形状见 [`PrExternalLink`](./PrTaskSection.tsx)：`url === null` + `loading`
 * 就是「还没拿到」，两者一起才够头部决定「置灰还是可点」。**不拼 URL** —— 仓库名与 host
 * 都可能不是 github.com（企业版、fork、无远端），猜出来的链接会 404 到别人的仓库。
 *
 * # 正文是 Markdown，不是纯文本
 *
 * PR / MR 的正文按惯例是 Markdown（摘要、变更清单、测试计划、任务列表）。上一版把它当纯
 * 文本渲染，于是 `## Summary`、`**ProjectItem.tsx**`、`- [x]` 全部原样出现在界面上 ——
 * 一个逐字显示标记符的「描述」区读起来像未渲染的源码，而它本来是这个页面信息量最大
 * 的部分。
 *
 * 用 [`MarkdownPreview`](`@/ui/MarkdownPreview`)，不另写解析器：它已经是全仓唯一的
 * Markdown 渲染实现（代码块高亮 / 表格 / 任务列表 / 图片 / 内链都齐），PR 详情的
 * `PRDescription` 与团队任务正文也走它。这里**不再**加 `whitespace-pre-wrap` ——
 * 那个类是为纯文本兜底的，套在 Markdown 上会把段落之间的换行多算一层。
 *
 * # 与 PR 详情页（`PRDetailView` 的 Conversation）的分工
 *
 * PR 详情页是**中心全宽视图**，它把 Conversation 铺成五段：变更统计 / 正文 / 提交 /
 * Timeline / 评论。本组件活在 **dock 窄栏**（300–400px），照搬五段会让每段都折行。
 * 所以只取「看板决策需要」的三段：
 *
 * | 段 | 本组件 | 理由 |
 * | --- | --- | --- |
 * | 变更统计 | ✅ 复用 `FileStatsBar` | 一行「N files +X −Y」，回答「这条 PR 有多大」 |
 * | 正文 | ✅ `MarkdownPreview` | 唯一能说明「它在干什么」的内容 |
 * | 提交 | ✅ 复用 `PRCommitList` | 回答「改了几刀」，与统计互补 |
 * | Timeline | ❌ 降级为一行元信息 | 图标行在窄栏里必然折行；且它的信息（谁开的 / 谁合的）用一句话就说完 |
 * | 评论 | ❌ 不拉 | 窄栏里既读不全也回不了（本期只读）。摆一个不可用的评论区 = 承诺不存在的操作 |
 *
 * Timeline 的一行元信息**从 `PRInfo` 派生**，不新增 IPC —— 与 PR 详情页同一条判据
 * （那里也是从 `info` 的既有字段拼事件，而不是调一条 `list_pr_timeline`）。
 */
interface PrTaskSectionProps {
  /** 外部 provider 的工作项（`source` 非 `local`；`item.pr` 缺失时本组件不渲染任何东西）。 */
  item: TaskItem;
  /** 宿主注入的激活项目（`viewPr` 要它解码成 Workspace）。 */
  projectId: string | null;
  /**
   * 链接状态上报：头部工具栏据此渲染「在浏览器打开」图标按钮。
   *
   * 详情加载是**本组件**的副作用（它才知道 `prNumber`），而按钮在头部 —— 所以状态上抛，
   * 而不是让头部再拉一次 `viewPr`（同一条 PR 拉两次 = 两个 `gh` 进程）。
   */
  onExternalLinkChange: (link: PrExternalLink) => void;
}

/**
 * 「在浏览器打开」的状态（详情头部工具栏的输入）。
 *
 * 三态由两个字段表达，不是三个枚举：`url === null && loading` 是「还在读」，
 * `url === null && !loading` 是「读不到」（原因在 `error`），有 `url` 就是可点。
 */
export interface PrExternalLink {
  /** 拿到的 PR / MR 页面地址；`null` = 还没拿到 / 拿不到。 */
  url: string | null;
  /** 是否还在读详情（决定图标按钮的 title 文案）。 */
  loading: boolean;
  /** 读失败原因（`null` = 没失败）；同时是图标按钮的 `title`。 */
  error: string | null;
}

/** 空状态：没有 PR 号 / 组件卸载时上报，避免头部留着上一条 PR 的链接。 */
export const NO_EXTERNAL_LINK: PrExternalLink = { url: null, loading: false, error: null };

/**
 * Timeline 的**一句话**版本（从 `PRInfo` 派生，不新增 IPC）。
 *
 * `null` = 还没拿到详情（不画一行空元信息）。
 */
function timelineSummary(info: {
  author: string;
  state: string;
  mergedBy?: { login: string } | null;
  closedBy?: { login: string } | null;
}): string | null {
  const state = info.state.toUpperCase();
  if (state === 'MERGED') {
    return info.mergedBy === null || info.mergedBy === undefined
      ? 'merged'
      : `merged by ${info.mergedBy.login}`;
  }
  if (state === 'CLOSED') {
    return info.closedBy === null || info.closedBy === undefined
      ? 'closed'
      : `closed by ${info.closedBy.login}`;
  }
  return `opened by ${info.author}`;
}

const PrTaskSection: React.FC<PrTaskSectionProps> = React.memo(
  ({ item, projectId, onExternalLinkChange }) => {
    const prNumber = item.pr?.number ?? null;
    const { info, files, commits, loading, error, reload } = usePrDetail(projectId, prNumber);
    // 只读主题（代码块高亮 / mermaid 要跟着切）；勿调旧 owner hook（第二个 owner 会翻转主题闪黑）。
    const theme = useConfig((c) => c.theme);

    /**
     * 链接状态上抛给头部工具栏。
     *
     * 在**渲染期**算好再交给 effect 会多一轮渲染，而 `onExternalLinkChange` 是父组件的
     * setState —— 在渲染期调它会触发 React 的「渲染期更新另一个组件」警告。所以用
     * `useEffect` 同步：代价是头部比正文晚一帧拿到链接，而那一帧里按钮是置灰的
     * （本来就是「还没拿到」的语义，不会误导）。
     */
    const externalLink = useMemo<PrExternalLink>(
      () => ({
        url: info?.url === undefined || info.url === '' ? null : info.url,
        loading,
        error,
      }),
      [info, loading, error],
    );

    useEffect(() => {
      onExternalLinkChange(externalLink);
    }, [onExternalLinkChange, externalLink]);

    /** 提交清单不接管点击：本面板没有 commit 视图可跳，挂一个空回调只是假接口。 */
    const handleCommitClick = useMemo(() => undefined, []);

    if (item.pr === undefined) return null;
    const pr = item.pr;
    // 区块标题按来源取值：GitLab 的 MR 读屏标签不该叫「GitHub PR」。
    const sectionLabel = item.source === 'gitlab' ? 'GitLab merge request' : 'GitHub pull request';
    const identifier = pr.repo === '' ? `#${pr.number}` : `${pr.repo}#${pr.number}`;

    const timeline = info === null ? null : timelineSummary(info);

    return (
      <section aria-label={sectionLabel} className="mt-2 flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <TaskSourceBadge source={item.source} />
          <span className="text-meta font-medium text-text-primary">{identifier}</span>
          {/* provider 归一化后的状态：列位置是**看板**的映射结果，用户要能看到来源侧的原值。
              GitHub 的 `gh` 直接给 OPEN / MERGED / CLOSED；GitLab 的 `opened` 由后端
              `normalize_state` 归一到同一词表 —— 前端不做第二次翻译。 */}
          <span data-pr-state={pr.state} className="text-micro text-text-muted">
            {pr.state}
          </span>
        </div>

        <dl className="grid grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1 text-meta">
          {/* base ← head：箭头指向数据流（head 合进 base），不是「现在在哪」。 */}
          <dt className="text-text-muted">Branch</dt>
          <dd className="min-w-0 font-mono text-micro break-all text-text-primary">
            {pr.baseRefName} ← {pr.headRefName}
          </dd>
          <dt className="text-text-muted">Author</dt>
          <dd className="min-w-0 break-all text-text-primary">{pr.author}</dd>
          {/* Timeline 的一句话版本：谁开的 / 谁合的。窄栏里不搬 PR 详情页的图标行。 */}
          {timeline === null ? null : (
            <>
              <dt className="text-text-muted">Status</dt>
              <dd className="min-w-0 break-words text-text-secondary">{timeline}</dd>
            </>
          )}
        </dl>

        {/* 变更统计：一行「N files +X −Y」。`FileStatsBar` 自带空态隐藏与自适应宽度，
            与 PR 详情页同一实现 —— 两处统计口径（含 `additions ?? 0` 的兜底）不会漂移。 */}
        <FileStatsBar files={files} />

        {/* 读失败时才占一行：成功路径上这里什么都不画（出口在头部工具栏）。 */}
        {error === null ? null : (
          <div className="flex items-center gap-1">
            <p role="alert" className="min-w-0 flex-1 text-micro break-words text-accent-red">
              {error}
            </p>
            <button
              type="button"
              onClick={reload}
              className="shrink-0 rounded px-1.5 py-0.5 text-micro text-text-secondary hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none"
            >
              Retry
            </button>
          </div>
        )}

        {/*
        正文**不带标题**（2026-11-27）。上一版挂了一个 `Description` 的 `<h4>`，问题有两层：

        1. PR 详情页（`PRDetailView`）渲染正文时本来就没有标签 —— 两处同源的内容不该一处有
           标题一处没有；
        2. 正文自己是 Markdown，首行往往是 `## Summary` 这类标题。我们的 `<h4>` 与它同级
           相邻，读起来像「正文的第一段」，而它其实是个分区标签 —— 标签与内容在视觉上分不开，
           就等于没有标签。

        所以正文直接起，与统计条 / 提交段一样只靠 `gap` 分隔。空态也保持一句话，不占标题。
      */}
        {info === null || info.body === null || info.body.trim() === '' ? (
          <p className="mt-1 text-meta text-text-muted">
            {loading ? 'Loading PR body…' : '(no description)'}
          </p>
        ) : (
          <div className="mt-1 min-w-0 text-meta text-text-primary">
            <MarkdownPreview content={info.body} theme={theme} />
          </div>
        )}

        {/* 提交清单：与统计互补（统计说「多大」，这里说「几刀」）。
            空清单**不画标题** —— 一个「Commits (0)」的空段落只是噪音。 */}
        {commits.length === 0 ? null : (
          <>
            <h4 className="mt-2 text-micro font-semibold text-text-secondary">
              Commits ({commits.length})
            </h4>
            <div className="mt-0.5 min-w-0">
              <PRCommitList commits={commits} onCommitClick={handleCommitClick} />
            </div>
          </>
        )}
      </section>
    );
  },
);
PrTaskSection.displayName = 'PrTaskSection';

export default PrTaskSection;

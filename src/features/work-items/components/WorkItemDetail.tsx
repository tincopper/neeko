import { ExternalLink, X } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';

import { openInDefaultBrowser } from '@/features/browser/api/browserApi';
import { invokeErrorMessage } from '@/shared/utils/invokeError';
import { Button } from '@/ui/Button';

import type { ShowToast } from '../hooks/useRunSingleWorkItem';
import type { StagePlan, TeamRunTarget } from '../types';
import type { TranscriptTarget } from '../utils/runStatus';
import type { TaskItem } from '../viewModel';

import PrTaskSection, { NO_EXTERNAL_LINK, type PrExternalLink } from './PrTaskSection';
import StageRail from './StageRail';
import TaskSourceBadge from './TaskSourceBadge';
import { LabelChips, PriorityChip, StageChip } from './WorkItemChips';
import WorkItemRunsSection from './WorkItemRunsSection';

/**
 * 工作项详情（design §11.3 + §4.6）：字段区 → 阶段轨 → 执行区 → 动作条。
 *
 * # 字段是「外部平台的真相」，执行是「本机的行为」
 *
 * 两块的归属不同，所以执行区（[`WorkItemRunsSection`](./WorkItemRunsSection.tsx)）自带数据副作用，
 * 本组件只管布局：字段读的是 `item`，执行记录不属于它，也不该让它去拉。
 *
 * # 两档来源，两套字段（不是一套挡板）
 *
 * | 块 | local | github |
 * | --- | --- | --- |
 * | 阶段轨 | ✅（可流转） | ❌ —— PR 的状态在 GitHub 上，我们改不了 |
 * | 编辑 / 删除 | ✅ | ❌ —— 写的是本地库 |
 * | 执行区 | ✅ | ❌ —— 执行要在本机起终端，PR 只读 |
 * | PR 摘要 | ❌ | ✅（[`PrTaskSection`](./PrTaskSection.tsx)：分支 / 作者 / 浏览器打开） |
 *
 * 把不适用的块**置灰**而不是隐藏，只对「同一能力暂时不可用」成立（如 team/flow 执行档）。
 * 这里不同：PR 根本没有那个字段/那个写路径，摆一个灰按钮等于承诺「以后能改 GitHub」。
 * 所以 PR 详情只保留事实 + 一个出口，动作条整块不渲染。
 *
 * # 它是浮动卡片的内容，不负责浮动定位
 *
 * 参考 UI 中详情以右侧浮动卡片出现，但 overlay、宽度和阴影由宿主
 * [`WorkItemsSplitView`](./WorkItemsSplitView.tsx) 负责。这样看板保持完整宽度，详情卡片独立滚动，
 * 关闭后不会重建主内容。
 *
 * 所以本组件只排内部结构：`h-full` + `flex-col`，不写定位、不写海面背景，也不负责详情卡片的
 * 外部阴影。header / footer 通过留白与层级表达，不再用横向分割线切割卡片。
 *
 * # 为什么是 `region` 而不是 `dialog`
 *
 * 它没有焦点陷阱、也没有 `aria-modal`，承诺成对话框会让读屏用户以为 Tab 出不去。关闭入口是
 * 一个真的按钮；`Escape` 由**面板**统一处理（`utils/shortcuts.ts` 的 `close`）—— 快捷键只在
 * 焦点位于面板内部时生效，本组件不需要再捕获一次（两处都监听就是同一次按键两个所有者）。
 *
 * # 头部是**工具栏**，不是标题加两处零散入口（2026-11-27）
 *
 * 之前「在浏览器打开」是正文里唯一的文字按钮，「关闭」是头部右端的文字按钮 —— 同一个面板
 * 的两个出口分居两处，而且它们都是**一次性动作**（不是导航、不是切换），正是图标按钮的
 * 典型场景：文字版占掉一行宽度（窄栏里那行本来就紧），图标版与全仓工具栏同档。
 *
 * 顺序：`[在浏览器打开] [关闭]` —— 主动作在左、退路在右，与全仓工具栏同序
 * （`TasksPanelHeader` 的 `New` 在左、`Refresh` 在右）。只对 PR / MR 渲染外链按钮：
 * 本地工作项没有外部页面，摆一个永远置灰的图标只会让人问「为什么点不了」。
 *
 * 图标按钮的可访问性三件套（缺一即对读屏不可用）：`aria-label`（名称）+ `title`（鼠标用户
 * 看到的解释，PR 的还包括「还没拿到地址 / 读失败原因」）+ `aria-hidden` 的图标本身。
 */
interface WorkItemDetailProps {
  item: TaskItem;
  /** `null` = 阶段轨还没拿到（轨道整块不渲染，不画假轨道）。 */
  plan: StagePlan | null;
  /** 宿主注入的激活项目（执行区要靠它开终端 / 定位 tab，`null` = 没绑定）。 */
  projectId: string | null;
  /**
   * 动作失败的提示通道（toast 状态住在面板里）。
   *
   * 透传而不是在子组件里 `useToast()`：那样写下的消息没有任何人渲染。
   */
  showToast: ShowToast;
  /** 点中可流转 stage：宿主负责 `transition` + 失败 toast（本组件不发 IPC）。 */
  onMove: (stage: string) => void;
  onEdit: () => void;
  /** 删除由宿主执行（`actions.remove` + 撤销窗口）；本组件只发信号。 */
  onDelete: () => void;
  onClose: () => void;
  /** 打开某条 team 记录指向的团队面板（跨域动作，由 app 层 wrapper 注入）。 */
  onOpenTeam?: (target: TeamRunTarget) => void;
  /** 打开某条 single 记录的原始 transcript（conversation 域的中央 tab）。 */
  onOpenTranscript?: (target: TranscriptTarget) => void;
}

const WorkItemDetail: React.FC<WorkItemDetailProps> = React.memo(
  ({
    item,
    plan,
    projectId,
    showToast,
    onMove,
    onEdit,
    onDelete,
    onClose,
    onOpenTeam,
    onOpenTranscript,
  }) => {
    const isLocal = item.source === 'local';
    /**
     * PR / MR 的外部链接状态（由 `PrTaskSection` 上报；本地工作项永远是空态）。
     *
     * 住在父组件是必要的：按钮在头部，而加载是正文的副作用 —— 状态上抛比让头部再拉一次
     * `viewPr` 便宜（同一条 PR 拉两次 = 两个 `gh` 进程）。
     */
    const [externalLink, setExternalLink] = useState<PrExternalLink>(NO_EXTERNAL_LINK);

    useEffect(() => {
      // 详情组件会在本地工作项之间复用；切换条目时，旧 PR 的地址不能短暂留在新条目的头部。
      setExternalLink(NO_EXTERNAL_LINK);
    }, [item.id]);

    const handleOpenExternal = useCallback(() => {
      const url = externalLink.url;
      if (url === null) return;
      openInDefaultBrowser(url).catch((err: unknown) => {
        showToast(invokeErrorMessage(err, 'Failed to open browser'), 'error');
      });
    }, [externalLink.url, showToast]);

    return (
      <section
        aria-label="Work item detail"
        data-work-item-detail={item.id}
        data-task-source={item.source}
        className="flex h-full min-h-0 flex-col"
      >
        <header className="flex shrink-0 items-start gap-2 px-3 py-2.5">
          <TaskSourceBadge source={item.source} />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold leading-snug break-words text-text-primary">
              {item.title}
            </h3>
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-micro text-text-muted">
              <span>{isLocal ? 'Local work item' : 'External work item'}</span>
              {isLocal ? <StageChip stage={item.stage} /> : null}
            </div>
          </div>
          {/* 工具栏：主动作在左、退路在右。本地工作项没有外链，只渲染 Close。 */}
          <div
            role="group"
            aria-label="Detail actions"
            className="flex shrink-0 items-center gap-1"
          >
            {isLocal ? null : (
              <button
                type="button"
                onClick={handleOpenExternal}
                disabled={externalLink.url === null}
                aria-label="Open in browser"
                title={
                  externalLink.loading
                    ? 'Loading the page address…'
                    : (externalLink.error ??
                      (externalLink.url === null ? 'The page address is unavailable' : undefined))
                }
                // 图标按钮：`size-7` 与全仓工具栏图标按钮同档（`TasksPanelHeader` 的 Refresh）。
                // 禁用态用 `disabled:opacity-40` 而不是换色：它仍是同一个按钮，只是暂时不可用。
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
              >
                <ExternalLink
                  aria-hidden="true"
                  data-testid="icon-open-external"
                  className="size-3.5"
                />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close work item detail"
              title="Close"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none"
            >
              <X aria-hidden="true" data-testid="icon-close-detail" className="size-3.5" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
          {isLocal ? (
            <>
              <section
                aria-label="Work item progress"
                className="rounded-md bg-bg-tertiary px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-micro font-semibold uppercase tracking-wide text-text-secondary">
                    Progress
                  </h4>
                  <span className="text-micro text-text-muted">{item.stage}</span>
                </div>
                <div className="mt-1.5">
                  <StageRail plan={plan} current={item.stage} onMove={onMove} />
                </div>
              </section>

              <section
                aria-label="Work item metadata"
                className="mt-3 rounded-md bg-bg-tertiary px-2.5 py-2"
              >
                <h4 className="text-micro font-semibold uppercase tracking-wide text-text-secondary">
                  Details
                </h4>
                <dl className="mt-1.5 grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-1.5 text-meta">
                  <dt className="text-text-muted">Priority</dt>
                  <dd className="min-w-0">
                    {item.priority === null ? (
                      <span className="text-text-muted">Not set</span>
                    ) : (
                      <PriorityChip priority={item.priority} />
                    )}
                  </dd>
                  <dt className="text-text-muted">Assignee</dt>
                  <dd className="min-w-0 break-words text-text-primary">
                    {item.assignee === null ? (
                      <span className="text-text-muted">Unassigned</span>
                    ) : (
                      item.assignee
                    )}
                  </dd>
                  <dt className="text-text-muted">Labels</dt>
                  <dd className="flex min-w-0 flex-wrap gap-1">
                    {item.labels.length === 0 ? (
                      <span className="text-text-muted">None</span>
                    ) : (
                      <LabelChips labels={item.labels} />
                    )}
                  </dd>
                </dl>
              </section>

              <section aria-label="Description" className="mt-3">
                <h4 className="text-micro font-semibold uppercase tracking-wide text-text-secondary">
                  Description
                </h4>
                {/* 纯文本按行渲染（`pre-wrap`）：不引 markdown 库，也不把用户的正文魔法成 HTML。 */}
                <p className="mt-1 text-meta leading-relaxed break-words whitespace-pre-wrap text-text-primary">
                  {item.body.trim() === '' ? (
                    <span className="text-text-muted">(no description)</span>
                  ) : (
                    item.body
                  )}
                </p>
              </section>

              <section
                aria-label="Execution activity"
                className="mt-4 rounded-md bg-bg-tertiary px-2.5 py-2.5"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h4 className="text-micro font-semibold uppercase tracking-wide text-text-secondary">
                    Activity
                  </h4>
                  <span className="text-micro text-text-muted">Execution history</span>
                </div>
                <WorkItemRunsSection
                  item={item}
                  projectId={projectId}
                  showToast={showToast}
                  onOpenTeam={onOpenTeam}
                  onOpenTranscript={onOpenTranscript}
                />
              </section>
            </>
          ) : (
            <PrTaskSection
              item={item}
              projectId={projectId}
              onExternalLinkChange={setExternalLink}
            />
          )}
        </div>

        {isLocal ? (
          <footer className="flex shrink-0 items-center gap-1 px-3 py-2.5">
            <Button variant="secondary" size="sm" onClick={onEdit}>
              Edit
            </Button>
            <Button variant="destructive" size="sm" onClick={onDelete}>
              Delete
            </Button>
          </footer>
        ) : null}
      </section>
    );
  },
);
WorkItemDetail.displayName = 'WorkItemDetail';

export default WorkItemDetail;

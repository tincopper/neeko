import React from 'react';

import { cn } from '@/lib/utils';
import type { MemberEventView } from '@/shared/types/team';

import Chip from './Chip';

/**
 * 任务详情里的**步骤轨迹**（最新在前，可往回翻页）。
 *
 * # 为什么单独一个组件
 *
 * 详情页同时承担「读正文 / 读结论 / 读产物 / 读步骤」四件事，而步骤轨迹是唯一**有状态**
 * 的那一块（已加载累积 + 是否还有更早 + 翻页错误）。把它留在宿主里，宿主就得同时拥有
 * 「载荷」与「分页」两套状态 —— 那是两种独立的改变理由。
 *
 * # 三个状态都不共用
 *
 * | 状态 | 谁持有 | 失败时 |
 * | --- | --- | --- |
 * | 已加载的行 | 宿主（`events`） | 翻页失败**保留**，绝不因为一次抖动清空历史 |
 * | 是否还有更早 | 宿主（`hasMore`） | 失败时不改：把「还有」改成「没有了」会让历史永久消失 |
 * | 翻页错误 | 宿主（`pagingError`） | 只在这里显示，不把整页换成错误态 |
 *
 * 本组件是纯呈现：`id` 用作 key（审计行身份，见 `MemberEventView.id` 的文档），
 * 不按数组下标认行 —— 翻页会让下标平移。
 */
interface TaskActivityLogProps {
  events: readonly MemberEventView[];
  /** 还有更早的一页（按钮据此渲染）。 */
  hasMore: boolean;
  /** 翻页在飞（按钮禁用，避免同一页被追加两次）。 */
  paging: boolean;
  /** 翻页错误原文（`null` = 没有错误）。 */
  pagingError: string | null;
  onLoadEarlier: () => void;
}

const TaskActivityLog: React.FC<TaskActivityLogProps> = React.memo(
  ({ events, hasMore, paging, pagingError, onLoadEarlier }) => (
    <section aria-label="Activity log" className="flex flex-col gap-1.5">
      <h3 className="text-meta font-semibold text-text-secondary">
        Activity log
        {hasMore ? (
          <span className="ml-1.5 text-micro font-normal text-text-muted">
            (showing the latest {events.length})
          </span>
        ) : null}
      </h3>
      {events.length === 0 ? (
        <p className="text-micro text-text-muted">No steps recorded yet.</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {events.map((step) => (
            <li
              key={step.id}
              className="flex items-center gap-2 rounded-md border border-border bg-bg-primary px-2 py-1.5"
            >
              <span className="shrink-0 font-mono text-micro text-text-muted">
                {new Date(step.at).toLocaleTimeString()}
              </span>
              <Chip tone="accent">{step.kind}</Chip>
              <span className="min-w-0 flex-1 truncate text-micro text-text-secondary">
                {step.actor}
                {step.detail ? `: ${step.detail}` : ''}
              </span>
            </li>
          ))}
        </ol>
      )}
      {pagingError === null ? null : (
        <p role="alert" className="text-micro break-words text-accent-red">
          {pagingError}
        </p>
      )}
      {hasMore ? (
        <button
          type="button"
          onClick={onLoadEarlier}
          disabled={paging}
          className={cn(
            'self-start rounded-md border border-border px-2 py-1 text-micro font-semibold text-text-secondary',
            'hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none',
            paging && 'cursor-default opacity-60',
          )}
        >
          {paging ? 'Loading…' : 'Load earlier steps'}
        </button>
      ) : null}
    </section>
  ),
);
TaskActivityLog.displayName = 'TaskActivityLog';

export default TaskActivityLog;

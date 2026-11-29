import { ArrowUpRight, RefreshCw, ScrollText, Users } from 'lucide-react';
import React from 'react';

import { Button } from '@/ui/Button';

import type { TeamRunTarget, WorkItemRun } from '../types';
import type { TranscriptAvailability, TranscriptTarget } from '../utils/runStatus';

/**
 * 一条执行记录**行尾的动作区**（贴右、一律图标、等高）。
 *
 * # 为什么单独一个组件
 *
 * 三个入口各有一套「有没有目标 / 能不能点 / 为什么不能点」的判据，而每一套都要在
 * `title` 里说清楚 —— 这些句子比行里的摘要还长。留在行组件里会让「一行怎么排版」与
 * 「每个动作何时可用」变成同一个文件的两种改变理由。
 *
 * # 三个入口是三个域，不共用一个图标
 *
 * | 图标 | 目标 | 什么时候没有目标 |
 * | --- | --- | --- |
 * | `↻` | 重新读这条记录的快照 | 不陈旧时不渲染（只对旧快照有意义） |
 * | `≣` | CLI 自己记的会话文件（conversation 域） | CLI 还没上报原生会话 id |
 * | `↗` | 那条终端 tab（terminal 域）/ 团队面板（team 域） | tab 已关 / 团队已删 |
 *
 * 文字按钮在这张列表里比摘要还重，所以一律图标：完整句子在 `title`，可访问名在
 * `aria-label`。置灰而不隐藏 —— 一个消失的按钮无法解释自己为什么不在。
 */
/**
 * 五种「不可点」各自的**下一步**（`available` 不在表里：它可点，`title` 另给）。
 *
 * 一句话糊住所有情况是最省事的写法，代价见 `transcriptAvailabilityOf` 的文档：
 * `not-reported` 只差用户开一个开关，笼统的「不可用」会把「开个开关就能看」读成
 * 「这次执行什么都没留下」。
 */
const TRANSCRIPT_HINT: Record<
  Exclude<TranscriptAvailability['kind'], 'available' | 'unsupported'>,
  string
> = {
  unknown: 'Waiting for the session list…',
  gone: 'That session is gone — nothing left to open',
  'plain-shell': 'Plain shell sessions have no transcript',
  'not-reported':
    'This CLI has not reported a session id yet — turn on agent CLI hooks in Settings → Notifications',
};

interface RunRowActionsProps {
  run: WorkItemRun;
  /** 快照是否陈旧（决定 `↻` 是否出现）。 */
  stale: boolean;
  /** 这行指向的终端 tab 还在吗。 */
  tabOpen: boolean;
  /** 团队地址（`null` = 查不到 / 已删除）。 */
  teamTarget: TeamRunTarget | null;
  /** 原始 transcript 的可用性（六种结果，判定在 `transcriptAvailabilityOf`）。 */
  transcript: TranscriptAvailability;
  onRefresh: () => void;
  onOpen: (tabId: string) => void;
  onOpenTeam?: (target: TeamRunTarget) => void;
  onOpenTranscript?: (target: TranscriptTarget) => void;
}

const RunRowActions: React.FC<RunRowActionsProps> = React.memo(
  ({
    run,
    stale,
    tabOpen,
    teamTarget,
    transcript,
    onRefresh,
    onOpen,
    onOpenTeam,
    onOpenTranscript,
  }) => {
    /*
      两档各有一个**真的**目标：`session` 指向终端 tab、`team` 指向团队面板。
      `flow` 没有引擎也没有视图，所以它不给按钮（放一个就是假按钮）。
      已关闭的 tab / 已删除的团队同理：留着按钮但置灰 + 一句 title，比「点了没反应」诚实。
    */
    const open =
      run.ref.kind === 'session' ? (
        <Button
          variant="ghost"
          size="xs"
          className="size-6 shrink-0 px-1"
          disabled={!tabOpen}
          aria-label="Open"
          title={tabOpen ? 'Switch to that terminal' : 'That session is closed'}
          onClick={() => onOpen(run.ref.id)}
        >
          <ArrowUpRight aria-hidden="true" className="size-3" />
        </Button>
      ) : run.ref.kind === 'team' ? (
        <Button
          variant="ghost"
          size="xs"
          className="size-6 shrink-0 px-1"
          disabled={teamTarget === null || onOpenTeam === undefined}
          aria-label="Open team"
          title={
            onOpenTeam === undefined
              ? 'The team panel is not available here'
              : teamTarget === null
                ? 'That team is no longer available'
                : 'Open the team panel'
          }
          onClick={() => {
            if (teamTarget === null || onOpenTeam === undefined) return;
            onOpenTeam(teamTarget);
          }}
        >
          <Users aria-hidden="true" className="size-3" />
        </Button>
      ) : null;

    /*
      第三条入口：**原始 transcript**（conversation 域的中央 tab）。

      与 `↗` 的分工：`↗` 回到那条终端（进程还在时），这条回到 CLI 自己记的会话文件
      （进程没了也还在）。两件事、两个域，所以两个图标。

      # 置灰的每一句都要说出「我该做什么」

      五种不可用各有不同的下一步（见 `transcriptAvailabilityOf` 的表）。最贵的一种是
      `not-reported`：它其实只差用户去设置里打开一个开关，而一句笼统的「不可用」会让人
      以为这次执行什么都没留下。
    */
    const transcriptAction =
      transcript.kind === 'unsupported' ? null : (
        <Button
          variant="ghost"
          size="xs"
          className="size-6 shrink-0 px-1"
          disabled={transcript.kind !== 'available' || onOpenTranscript === undefined}
          aria-label="Open transcript"
          title={
            onOpenTranscript === undefined
              ? 'The transcript viewer is not available here'
              : transcript.kind === 'available'
                ? 'Open the original conversation transcript'
                : TRANSCRIPT_HINT[transcript.kind]
          }
          onClick={() => {
            if (transcript.kind !== 'available' || onOpenTranscript === undefined) return;
            onOpenTranscript(transcript.target);
          }}
        >
          <ScrollText aria-hidden="true" className="size-3" />
        </Button>
      );

    return (
      <span data-testid="run-actions" className="flex shrink-0 items-center gap-0.5">
        {stale ? (
          <Button
            variant="ghost"
            size="xs"
            className="size-6 shrink-0 px-1"
            aria-label="Refresh run snapshot"
            title="Refresh run snapshot"
            onClick={onRefresh}
          >
            <RefreshCw aria-hidden="true" className="size-3" />
          </Button>
        ) : null}
        {transcriptAction}
        {open}
      </span>
    );
  },
);
RunRowActions.displayName = 'RunRowActions';

export default RunRowActions;

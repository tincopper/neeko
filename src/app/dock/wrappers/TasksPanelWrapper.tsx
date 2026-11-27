import React, { useCallback } from 'react';

import { useTeamStore } from '@/features/agent-team/store/teamStore';
import { useActivateUnit } from '@/features/live-sessions';
import { TasksPanel } from '@/features/work-items';
import type { TeamRunTarget } from '@/features/work-items/types';
import { panelView } from '@/shared/dock';
import { useDockStore } from '@/shared/store/dockStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

/**
 * Tasks dock 面板的适配层：把**激活项目**、PR 的仓库展示标签，以及「打开团队面板」
 * 这一个跨域动作注入面板。
 *
 * 面板（{@link TasksPanel}）不认识 `useProjectStore`，也不认识 dock / 团队 store —— 它只收
 * `projectId`、`repoLabel` 与一个回调。这样它就能在测试里被单独渲染（给 `null` 即空态），
 * 也不会因为「项目 store 里还存着别的项目」而渲染出别人的工作项。
 *
 * 与 `TeamPanelWrapper` 的形状一致：wrapper 只做跨域连线（那边连 toast 与终端，这里连项目
 * 与团队面板）。
 *
 * # `repoLabel` 用项目名，不额外求一次仓库名
 *
 * `PRListItem` 里只有 `headRepositoryOwner`（fork 时是别人的 owner），拿不到 `owner/name`；
 * 现有任何一条 IPC 也不返回仓库名。为一个**展示标签**新开一次远端请求不划算，而项目名在
 * 绝大多数情况下就是 clone 出来的目录名（= 仓库名）。它只出现在 PR 卡片的 `#128` 前面，
 * 标错了也不会改变任何行为。
 */
const TasksPanelWrapper: React.FC = React.memo(() => {
  const projectId = useProjectStore((s) => s.activeProjectId);
  const repoLabel = useProjectStore((s) => s.activeProject?.name ?? '');
  /**
   * 「当前单元是不是 GitLab 仓库」由这里判：`git_provider` 是后端从 remote 推出来的事实，
   * 面板不认识项目 store，所以由宿主注入。判错的一端是「拿 GitHub 的 PR 填进 GitLab 段」。
   */
  const isGitlabWorkspace = useProjectStore(
    (s) => s.activeProject?.git_info?.git_provider === 'GitLab',
  );

  const activateUnit = useActivateUnit();

  /**
   * 打开一条 team 执行记录指向的团队面板。
   *
   * # 地址取自**团队自己的**项目与工作树
   *
   * `target.projectId` / `workspaceWorktree` 来自团队行（`work_item_team_refresh` 带回），
   * 不是当前激活项目 —— 用户派完活再切项目时，用激活项目会把面板与终端落到另一棵树下面
   * （症状隐蔽：进程接得上、只是登记错位）。`WorkspaceSession.of` 是单元身份的唯一铸点
   * （红线 12），这里不自己拼 key。
   *
   * # 顺序即契约（与 `useTeamEntryActions.onOpenTeamPanel` 同一条）
   *
   * 先切项目 + 单元（`activateUnit` 会清空团队选中），再 `openTeam`（幂等，已在看这个队时
   * 不打断、不闪空），最后 `activateView` —— 收起 / 在其他槽的面板也要真的出现在屏幕上，
   * 而 `activateView` 是唯一入口（含与中心视图的互斥）。
   */
  const handleOpenTeam = useCallback(
    (target: TeamRunTarget) => {
      const unit = WorkspaceSession.of(target.projectId, target.workspaceWorktree);
      void activateUnit(unit).then(() => {
        void useTeamStore.getState().openTeam(target.teamId);
        useDockStore.getState().activateView(panelView('team'));
      });
    },
    [activateUnit],
  );

  return (
    <TasksPanel
      projectId={projectId}
      repoLabel={repoLabel}
      isGitlabWorkspace={isGitlabWorkspace}
      onOpenTeam={handleOpenTeam}
    />
  );
});
TasksPanelWrapper.displayName = 'TasksPanelWrapper';

export default TasksPanelWrapper;
export { TasksPanelWrapper };

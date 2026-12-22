import React, { useCallback } from 'react';

import { useTeamStore } from '@/features/agent-team/store/teamStore';
import { conversationIdOf } from '@/features/conversation';
import { useActivateUnit } from '@/features/live-sessions';
import { TasksPanel } from '@/features/work-items';
import type { TasksLayoutProps, TeamRunTarget } from '@/features/work-items/types';
import type { TranscriptTarget } from '@/features/work-items/utils/runStatus';
import { panelView } from '@/shared/dock';
import { useDockStore } from '@/shared/store/dockStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { Tab } from '@/shared/types/tab';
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
 * # 铺满布局 props 也是**注入**的（design §4）
 *
 * `maximized` / `canMaximize` / `onToggleMaximize` 由中心区（`AppCenter`）注入：
 * 「工作区有没有真内容」与「用户是否选择铺满」都不属于 work-items 域 —— feature 不读
 * `AppCenter`、不重算中心内容态。dock registry 以无 props 渲染时默认分栏态且无入口。
 *
 * # `repoLabel` 用项目名，不额外求一次仓库名
 *
 * `PRListItem` 里只有 `headRepositoryOwner`（fork 时是别人的 owner），拿不到 `owner/name`；
 * 现有任何一条 IPC 也不返回仓库名。为一个**展示标签**新开一次远端请求不划算，而项目名在
 * 绝大多数情况下就是 clone 出来的目录名（= 仓库名）。它只出现在 PR 卡片的 `#128` 前面，
 * 标错了也不会改变任何行为。
 */
interface TasksPanelWrapperProps extends TasksLayoutProps {}

const TasksPanelWrapper: React.FC<TasksPanelWrapperProps> = React.memo(
  ({ maximized = false, canMaximize = false, onToggleMaximize }) => {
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

    /**
     * 打开一条 single 执行记录的**原始 transcript**（conversation 域的中央 tab）。
     *
     * # 复合键走 `conversationIdOf`
     *
     * `agentId:nativeId` 的格式权威在 Rust `parse_conversation_id`。在这里拼模板串会让格式
     * 变更时静默失联（请求发出去、后端说「会话不存在」，而 UI 看不出为什么）——
     * 与 `TeamPanelWrapper` 的历史会话入口同一条纪律。
     *
     * # 单元地址取自**会话自己**的 `workspaceKey`
     *
     * 记录是历史：用户可能已经切到别的项目 / 工作树。用激活单元落键会把 tab 登记到另一棵树
     * 下面（进程接得上、只是归属错位）。`WorkspaceSession.fromKey` 是严格 codec（非法返回
     * `null`），所以这里不自己拼 key。
     */
    const handleOpenTranscript = useCallback((target: TranscriptTarget) => {
      const conversationId = conversationIdOf(target.agentId, target.nativeSessionId);
      // 单元地址由执行域铸造、经 `transcriptTargetOf` 交下来；`fromKey` 是严格 codec
      // （非法返回 `null`），所以这里不自己拼 key，也不退回激活单元。
      const session = WorkspaceSession.fromKey(target.workspaceKey);
      // 地址由后端铸造，反解失败只可能是数据损坏 —— 如实说，不开一个落错单元的 tab。
      if (session === null) return;
      const tabId = `tab_${crypto.randomUUID()}`;
      const tab: Tab = {
        id: tabId,
        scope: { kind: 'workspace', session },
        // 标题只给占位：conversation tab 挂载后会按自己的读接口补真标题
        // （红线 17：不从执行域借一个「看起来像」的标题）。
        title: 'Conversation',
        data: { kind: 'conversation', conversationId, agentId: target.agentId },
      };
      useEditorStore.getState().addTab(tab);
      useEditorStore.getState().activateTab(session.key, tabId);
    }, []);

    return (
      <TasksPanel
        projectId={projectId}
        repoLabel={repoLabel}
        isGitlabWorkspace={isGitlabWorkspace}
        onOpenTeam={handleOpenTeam}
        onOpenTranscript={handleOpenTranscript}
        maximized={maximized}
        canMaximize={canMaximize}
        onToggleMaximize={onToggleMaximize}
      />
    );
  },
);
TasksPanelWrapper.displayName = 'TasksPanelWrapper';

export default TasksPanelWrapper;
export { TasksPanelWrapper };

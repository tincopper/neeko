import React, { useCallback, useMemo, useRef, useState } from 'react';

import { useRefreshAction } from '@/shared/hooks/useRefreshAction';
import { useToast } from '@/shared/hooks/useToast';
import { localStorageOrNull } from '@/shared/utils/preferenceStorage';
import { Island } from '@/ui/Island';

import { usePanelShortcuts } from '../hooks/usePanelShortcuts';
import { useTaskProviderErrors } from '../hooks/useProviderErrors';
import { useRevealRow } from '../hooks/useRevealRow';
import { useStagePlan } from '../hooks/useStagePlan';
import { useTaskFeed } from '../hooks/useTaskFeed';
import { useTaskPanelActions } from '../hooks/useTaskPanelActions';
import { useWorkItemDialogSubmit } from '../hooks/useWorkItemDialogSubmit';
import { GITHUB_PR_PROVIDER_LABEL } from '../providers/githubPr';
import { GITLAB_PROVIDER_LABEL } from '../providers/gitlabMr';
import { LINEAR_PROVIDER_LABEL } from '../providers/linearIssues';
import type { TasksLayoutProps, TeamRunTarget } from '../types';
import { filterWorkItems } from '../utils/filterWorkItems';
import type { TranscriptTarget } from '../utils/runStatus';
import { readViewPreference, writeViewPreference } from '../utils/viewPreference';

import TasksPanelBody from './TasksPanelBody';
import TasksPanelHeader, { type TaskView } from './TasksPanelHeader';
import TasksPanelStatus from './TasksPanelStatus';
import UndoBar from './UndoBar';
import WorkItemDetailPane from './WorkItemDetailPane';
import WorkItemDialog from './WorkItemDialog';

/**
 * Tasks 面板（design §4.2）：Board / List 双视图 + 详情 + 新建/编辑 + 撤销条。
 *
 * # 本文件只做「编排」
 *
 * | 规则 | 住在哪里 |
 * | --- | --- |
 * | 两条错误通道的分工（本地读 / provider 读）+ 动作反馈 | `components/TasksPanelStatus` |
 * | 两档来源合并成一份 `items`（不跨 provider 重排、不重排我自己的顺序） | `hooks/useTaskFeed` |
 * | 5 秒撤销窗口（以 `undoDelete()` 的返回值为准，不拿条子的计时器当判据） | `hooks/useWorkItemDelete` |
 * | 选中项派生 + 打开/关闭/移动/删除的胶水 | `hooks/useTaskPanelActions` |
 * | 视图偏好与容错 | `utils/viewPreference` |
 * | provider 开关（Settings 与 Tasks 共用） | `shared/hooks/useGithubProviderPreference` |
 * | 详情岛的接线（选中项 + 阶段轨 + 四个动作） | `components/WorkItemDetailPane` |
 *
 * 留下的是「这次挂载」的状态（搜索 / 对话框）与把动作接到对应 hook 的胶水。选中项由
 * `selectedId` **派生**：被删的行从列表消失时详情自然关掉，不需要任何同步代码。
 *
 * # 选中项**不是**挂载期状态（与搜索不同）
 *
 * 中心区有两个看板挂载点（分栏右格 / 看板独占），工作区从填充态变成真内容时本组件会被整体
 * 重挂一次（`AppCenter` 的 `TasksCenter` 注释里有量化）。选中项若住 `useState`，重挂即丢 ——
 * 症状是「从看板 Run 出终端，详情岛自己关了」。所以它归 `workItemsStore`
 * （`selectedIdByProject`，与 `itemsByProject` 同槽位寿命），本组件只负责派生与转发。
 *
 * # 视图是唯一不留在挂载期的状态
 *
 * `board` / `list` 与 `githubProvider` 是这台机器的偏好：挂载期状态会让每次重开面板都回到
 * Board / 关掉 PR（design §4.5、§8.3），所以它们各有一份 localStorage 落点。
 */
interface TasksPanelProps extends TasksLayoutProps {
  /** 宿主注入的激活项目（`null` = 没有激活项目，面板显示空态且不发 IPC）。 */
  projectId: string | null;
  /**
   * PR 的仓库展示标签（`owner/name`；拿不到时留空）。
   *
   * 由宿主注入而不是面板自己查：`PRListItem` 里只有 `headRepositoryOwner`（fork 时是别人的
   * owner），仓库名不在任何一条现有 IPC 的返回里 —— 不为了一个展示标签新增一次请求。
   */
  repoLabel?: string;
  /**
   * 当前 Workspace 是否为 GitLab 仓库（由宿主按 `git_info.git_provider` 注入）。
   *
   * 面板不认识项目 store，但 GitLab MR 的读取必须落在「这个仓库确实是 GitLab」上：
   * 后端 `list_prs_command` 按 remote 路由 provider，判错的一端是拿 GitHub 的 PR
   * 填进 GitLab 段。
   */
  isGitlabWorkspace?: boolean;
  /**
   * 打开某条 team 执行记录指向的团队面板（跨域动作，由 app 层 wrapper 注入）。
   *
   * 面板不认识团队域 / dock / 终端：它只把「用户点了这一行的 [Open team]」这件事交出去。
   */
  onOpenTeam?: (target: TeamRunTarget) => void;
  /** 打开某条 single 记录的原始 transcript（conversation 域的中央 tab）。 */
  onOpenTranscript?: (target: TranscriptTarget) => void;
}

const TasksPanel: React.FC<TasksPanelProps> = React.memo(
  ({
    projectId,
    repoLabel = '',
    isGitlabWorkspace = false,
    onOpenTeam,
    onOpenTranscript,
    maximized = false,
    canMaximize = false,
    onToggleMaximize,
  }) => {
    const {
      items,
      loading,
      error,
      actions,
      refresh: refreshFeed,
      github,
      gitlab,
      linear,
    } = useTaskFeed(projectId, repoLabel, isGitlabWorkspace);
    const { plan, loading: planLoading } = useStagePlan();
    const { busy: manualRefreshBusy, onRefresh: refreshManually } = useRefreshAction(async () =>
      refreshFeed(),
    );
    const { toast, showToast } = useToast();

    // 视图的初值来自持久化的偏好（读不到 / 存储不可用时 `viewPreference` 自己回落 `board`）。
    const [view, setView] = useState<TaskView>(() => readViewPreference(localStorageOrNull()));
    const [search, setSearch] = useState('');

    /** 选中项派生 + 打开/关闭/移动/删除（规则见 `useTaskPanelActions` 的文件头）。 */
    const panel = useTaskPanelActions({ projectId, items, actions, showToast });

    /** 卡片 / 行的容器："创建后滚到新卡片" 在这棵子树里找目标（见 `useRevealRow`）。 */
    const bodyRef = useRef<HTMLDivElement | null>(null);
    const revealRow = useRevealRow(bodyRef);

    /**
     * 新建 / 编辑对话框的开关与提交（规则见 `useWorkItemDialogSubmit` 的文件头）。
     *
     * `onCreated` 传 `revealRow`：只有**本面板发起的** create 会滚动（design §11.7）。
     */
    const dialog = useWorkItemDialogSubmit({
      actions,
      projectId,
      showToast,
      onCreated: revealRow,
    });

    /** 搜索过滤的判据住在 `utils/filterWorkItems`（纯函数，边界由它的单测钉住）。 */
    const visible = useMemo(() => filterWorkItems(items, search), [items, search]);

    // provider 错误横幅的聚合规则住在 `useProviderErrors`（那里解释为什么只显示一条、
    // 为什么只给一个「一起重拉」按钮）。
    // 传**标量**而不是 `{...github, label}`：展开会在每次 render 造出新对象，
    // 让那边的 useMemo/useCallback 依赖每帧失效。
    const providerErrors = useTaskProviderErrors(
      {
        label: GITHUB_PR_PROVIDER_LABEL,
        suffix: ' PR',
        error: github.error,
        refresh: github.refresh,
      },
      {
        label: GITLAB_PROVIDER_LABEL,
        suffix: ' MR',
        error: gitlab.error,
        refresh: gitlab.refresh,
      },
      {
        label: LINEAR_PROVIDER_LABEL,
        suffix: '',
        error: linear.error,
        refresh: linear.refresh,
      },
    );

    const handleNew = useCallback(() => dialog.openCreate(plan?.stages[0]), [dialog, plan]);

    const handleEdit = useCallback(() => dialog.openEdit(panel.selected), [dialog, panel.selected]);

    const handleSelectView = useCallback((next: TaskView) => {
      setView(next);
      // 写失败静默（隐私模式 / 配额）：一次偏好丢失不该让切视图报错（见 `viewPreference`）。
      writeViewPreference(localStorageOrNull(), next);
    }, []);

    const handleShortcut = usePanelShortcuts(
      { dialogOpen: dialog.intent !== null, hasSelection: panel.selected !== null },
      {
        onCreate: handleNew,
        onDelete: panel.removeSelected,
        onClose: panel.closeDetail,
      },
    );

    return (
      // 快捷键只在**焦点位于面板内部**时生效：监听器挂在根元素上而不是 `document` 上，
      // 所以终端里的 `Cmd+N` 不会被这里抢走（理由见 `usePanelShortcuts`）。
      //
      // 这是**加速器**而非唯一入口（新建 / 删除 / 关闭都有可见按钮），且面板本身不是 widget ——
      // 给它 `role` 反而会向读屏逐报一个并不存在的交互组件，所以只给事件、不给角色。
      //
      // # 几何全部由中心区分栏的**右格**给（`AppCenter` 的 `center-tasks` ResizablePanel，
      // 2026-11-22 起 Tasks 与 ProjectView 并存为「工作区 │ 看板」分栏；左栏 Projects 保持展开）
      //
      // 这里**不写**背景 / 内缩 / 圆角 / 高度 —— 那些是中心框架的职责，写在这里就会与
      // 其它中心视图对不齐（本面板曾经自写 `rounded-lg bg-bg-primary p-1.5`，四周比
      // ProjectView / Library / Settings 各多缩 6px）。
      //
      // 本组件只负责**往里填空**：一座主岛（头部 + 内容都在岛内）。
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- 容器被委派的快捷键（同上）
      <div className="relative flex min-h-0 flex-1 flex-col" onKeyDown={handleShortcut}>
        <Island data-testid="tasks-main-island" className="flex-1">
          <TasksPanelHeader
            view={view}
            onSelectView={handleSelectView}
            search={search}
            onSearchChange={setSearch}
            onRefresh={refreshManually}
            refreshing={loading || manualRefreshBusy}
            onNew={handleNew}
            githubEnabled={github.enabled}
            githubAvailability={github.availability}
            githubBlockedReason={github.blockedReason}
            onToggleGithub={github.setEnabled}
            maximized={maximized}
            canMaximize={canMaximize}
            onToggleMaximize={onToggleMaximize}
          />

          {/* 只有读失败进入状态区；provider 未连接 / workspace 不匹配不占用 Tasks 内容空间。 */}
          <TasksPanelStatus
            error={error}
            onRetry={refreshFeed}
            providerError={providerErrors.message}
            onRetryProvider={providerErrors.refresh}
            toast={toast}
          />

          {/*
        内容区**不自己滚动**：两个视图各自滚动（看板列 / 列表 / 详情岛）。
        在分栏外面再包一层 `overflow-auto` 等于两块又变回一整个长文档（`component-guidelines.md`）。
      */}
          <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col">
            <TasksPanelBody
              projectId={projectId}
              loading={loading}
              error={error}
              items={items}
              visible={visible}
              view={view}
              plan={plan}
              planLoading={planLoading}
              selectedId={panel.selectedId}
              onOpen={panel.open}
              onMove={panel.move}
              onNew={handleNew}
              // 没有选中项就传 `null`：分栏据此不渲染第二块（否则会留一条能拖的空缝）。
              detail={
                panel.selected === null ? null : (
                  <WorkItemDetailPane
                    item={panel.selected}
                    plan={plan}
                    projectId={projectId}
                    showToast={showToast}
                    onMove={panel.moveSelected}
                    onEdit={handleEdit}
                    onDelete={panel.removeSelected}
                    onClose={panel.closeDetail}
                    onOpenTeam={onOpenTeam}
                    onOpenTranscript={onOpenTranscript}
                  />
                )
              }
            />
          </div>

          {panel.pendingTitle === null ? null : (
            <UndoBar
              title={panel.pendingTitle}
              onUndo={panel.undoDelete}
              onExpire={panel.dismissUndo}
            />
          )}
        </Island>

        <WorkItemDialog
          intent={dialog.intent}
          plan={plan}
          submitting={dialog.submitting}
          error={dialog.error}
          onCreate={dialog.create}
          onUpdate={dialog.update}
          onClose={dialog.close}
        />
      </div>
    );
  },
);
TasksPanel.displayName = 'TasksPanel';

export default TasksPanel;

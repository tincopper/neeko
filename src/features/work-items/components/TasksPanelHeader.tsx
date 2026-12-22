import { Maximize2, Minimize2, Plus, Search, X } from 'lucide-react';
import React, { useCallback } from 'react';

import type { TasksLayoutProps } from '@/features/work-items/types';
import { cn } from '@/lib/utils';
import { RefreshIconButton } from '@/shared/components/RefreshIconButton';
import { Button } from '@/ui/Button';
import { IconButton } from '@/ui/IconButton';
import { Input } from '@/ui/Input';
import { ToggleGroup, ToggleGroupItem } from '@/ui/ToggleGroup';

import type { GithubAvailability } from '../hooks/useGithubPrs';
import type { PanelView } from '../utils/viewPreference';

/**
 * Tasks 面板的头部：视图切换 + 新建 + 刷新 + 搜索。
 *
 * # 为什么抽成独立文件
 *
 * 头部是**纯呈现**：它不认识 store、不发 IPC，只把「用户按了什么」交给宿主
 * （[`TasksPanel`](./TasksPanel.tsx) 负责真动作）。抽出去的直接原因是 `check_component_size`
 * 的 300 行红线 —— 但判据不是行数，而是「这块没有任何状态」：抽走后宿主剩下的正好是
 * 「状态 + 动作 + 组合」。
 *
 * # 视图切换是 `ui/ToggleGroup`（`type="single"`），不是 `aria-pressed` 按钮组
 *
 * Board / List 是同一份数据的两种排布，不是两个内容面板（切过去不会挂载另一棵树），
 * 所以不是 `tablist` —— `tablist` 会向读屏承诺「Tab 键在面板间移动」。
 * 但也不是「N 个独立开关」：它们是**N 选 1**。Radix 的 `type="single"` 给出
 * `role="radio"` + `aria-checked`，并自带 roving focus 与方向键导航；本地手写按钮组
 * 只能靠 `aria-pressed` 硬凑互斥语义，且键盘必须自己实现（十个实现九个漏）。
 *
 * 视觉仍是 C 方案的「槽底下沉 + 激活块浮起」：`ToggleGroup variant="raised"`，
 * 皮在 `ui/ToggleGroup` 里，不在本文件复制一遍。
 *
 * # `TaskView` 的唯一定义点在 `utils/viewPreference.ts`
 *
 * 因为它不只是组件的 prop：它还要被持久化（design §4.5「记忆用户上次选择」）。在这里定义
 * 会让 `utils/` 反过来从 `components/` 取类型（依赖倒挂），所以类型住在 util 里，本文件只做
 * 别名 —— 现有的 `import type { TaskView } from './TasksPanelHeader'` 调用点不用改。
 *
 * # 头部是**主岛内的一条**（不是独立的岛，2026-11-03 修订）
 *
 * 层级是「海面 → 主岛（`TasksPanel` 的 `tasks-main-island`）→ 头部 + 内容」。
 * 头部若自己再套 `<Island>`，就是**岛中岛**：两层圆角阴影之间那条缝没有任何含义，
 * 而且看起来像「头部是另一个面板」。
 *
 * 它**不自刷表面、也不画分隔线**：头部与内容之间靠「岛底 → 内容分区」的色差与留白划界。
 * `TasksPanel.test.tsx` 钉住 `border-b` / `border-t` / `bg-bg-*` 都不出现 ——
 * 刷一层 `bg-bg-tertiary` 会与它下面的分区（也是 tertiary）连成一片，分隔线形同虚设。
 * 注：`LibraryToolbar` / `GitControlPanel` 确实写 `border-b`，那是它们自己的选择；
 * 本面板的选择被测试固定下来，不要照抄那段注释。
 *
 * # 工具栏的三分区（2026-11-03 三次修订）
 *
 * ```
 * [视图切换] [搜索框（定宽）──弹性留白──] [数据源开关] [动作：新建 / 刷新]
 * ```
 *
 * # 头部精修（2026-11-22 C 方案）
 *
 * | # | 旧 | 新 | 为什么 |
 * | --- | --- | --- | --- |
 * | 1 | Board/List 是两个裸 `text-micro`（10px）按钮，激活态只有一层 selected 底 | **分段控件**（`ToggleGroup variant="raised"`：`bg-bg-primary` 槽 + 激活块 `bg-bg-secondary` 浮起） | 两个互斥开关排在一起就该有「一组」的形态；10px 是 hint 字阶，拿来当切换钮让激活态靠猜 |
 * | 2 | 搜索框 `flex-1` 无上限，宽窗口拉成一条长带 | 定宽 `w-[240px]`，中间让位给弹性留白 | 搜索框不是「剩余宽度的填缝物」；重心失衡是病灶之一 |
 * | 3 | GitHub 开关是裸 Checkbox 挤在搜索与动作之间 | **pill 开关**（圆角描边 + 6px 状态点，`aria-pressed`） | 与分段控件同一开关语汇；状态点让「开着」一眼可辨，不需要找勾选框的勾 |
 * | 4 | New 按钮走 `Button` sm（13px），与 10px 切换钮同排 —— 字阶失衡 | 头部控件**统一 `text-meta`（11px）+ `h-7`** | 头部是一条工具栏，不是一个字阶展示柜 |
 *
 * 分段控件的槽底用 `bg-bg-primary`（岛内下沉一档）、激活块 `bg-bg-secondary`（浮起）：
 * 五主题的表面阶梯都保证 primary < secondary（暗色）或 primary > secondary（亮色，
 * classic-dark 反向）成立，激活块在哪个主题里都读得出来。
 *
 * # GitHub 开关为什么在这个文件里
 *
 * 它是**开关**，不是数据面：本组件仍然不发 IPC、不认识 provider 实现，只把「用户勾了什么」
 * 与「为什么勾不了」交给宿主。勾不了的理由必须**可见**（右侧一行灰字）而不是只挂在 `title`
 * 上：`title` 要悬停才出现，而 `disabled` 的控件往往连 hover 事件都不触发 —— 一个沉默的
 * 灰开关与「坏了」在界面上无法区分。`title` 仍然给一份，供读屏/悬停时看到完整原因。
 */
export type TaskView = PanelView;

const VIEWS: { id: TaskView; label: string }[] = [
  { id: 'board', label: 'Board' },
  { id: 'list', label: 'List' },
];

interface TasksPanelHeaderProps extends TasksLayoutProps {
  view: TaskView;
  onSelectView: (view: TaskView) => void;
  search: string;
  onSearchChange: (value: string) => void;
  /** 调 `workItemsStore.load(projectId)`（同项目在飞会被复用）+ 已启用的 provider 重拉。 */
  onRefresh: () => void;
  refreshing: boolean;
  onNew: () => void;
  /** GitHub PR provider 的开关状态（design §8.3，默认关闭）。 */
  githubEnabled: boolean;
  /** `checking` / `blocked` 都不可点：还不知道能不能用，与「确定不行」一样不能承诺。 */
  githubAvailability: GithubAvailability;
  /** 勾不了的原因（`null` = 可用）；两个位置都渲染：可见文字 + `title`。 */
  githubBlockedReason: string | null;
  onToggleGithub: (next: boolean) => void;
}

const TasksPanelHeader: React.FC<TasksPanelHeaderProps> = React.memo(
  ({
    view,
    onSelectView,
    search,
    onSearchChange,
    onRefresh,
    refreshing,
    onNew,
    githubEnabled,
    githubAvailability,
    githubBlockedReason,
    onToggleGithub,
    maximized = false,
    canMaximize = false,
    onToggleMaximize,
  }) => {
    const handleSearch = useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onSearchChange(event.target.value),
      [onSearchChange],
    );

    const handleClearSearch = useCallback(() => onSearchChange(''), [onSearchChange]);

    // Radix `type="single"` 在「点已选中项」时给空串（表示取消选择）；视图切换**必须有一档**，
    // 空串直接忽略 —— 否则面板会停在一个既非 board 也非 list 的态。
    const handleSelectView = useCallback(
      (next: string) => {
        if (next === 'board' || next === 'list') onSelectView(next);
      },
      [onSelectView],
    );

    const handleToggleGithub = useCallback(
      () => onToggleGithub(!githubEnabled),
      [githubEnabled, onToggleGithub],
    );

    // 铺满/还原的语义：图标与 accessible name 同时表达当前状态（点下去会变成什么）。
    const maximizeLabel = maximized ? 'Restore split view' : 'Fill the center area';

    return (
      // 一行横排 + `flex-wrap` 兑窄：本面板现在是**中心全宽视图**（tab 面板），
      // 搜索/筛选/视图切换原来竖着堆三行，在 1400px 宽的看板上方就是三条空得很厉害的栏。
      // 不写断点式响应式：同一份标记在窄窗口（用户把窗口拉窄）下靠 `wrap` 自动堆回去。
      //
      // 岛内 header：**不套 `<Island>`**（岛壳在主岛那一层，见文件头），
      // 也**不自刷 `bg-bg-*`、不画 `border-*`** —— 头部与内容靠岛底 → 分区的色差划界。
      // `TasksPanel.test.tsx` 钉住这条（刷 tertiary 会与下面的分区连成一片）。
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2.5">
        {/* 工作台身份：标题与控件分开，用户在看板、详情和创建表单之间切换时始终知道自己在哪。 */}
        <div
          data-testid="tasks-workspace-identity"
          className="flex min-w-[7.5rem] shrink-0 items-baseline gap-2 pr-1"
        >
          <h2 className="text-sm font-semibold tracking-tight text-text-primary">Tasks</h2>
          <span className="text-micro text-text-muted">Work items</span>
          {/* 铺满/还原：只在工作区有真内容时出现（无内容时看板已自动全宽）。
              图标按钮不写背景/边框（岛内 header 同款），只给 hover 与 focus ring。
              `self-center` 让它相对基线对齐的文字垂直居中。 */}
          {canMaximize && onToggleMaximize !== undefined ? (
            <IconButton
              size="md"
              onClick={onToggleMaximize}
              aria-label={maximizeLabel}
              title={maximizeLabel}
              data-testid="tasks-maximize-toggle"
              className="self-center text-text-muted"
            >
              {maximized ? (
                <Minimize2 aria-hidden="true" data-testid="icon-restore" className="size-3.5" />
              ) : (
                <Maximize2 aria-hidden="true" data-testid="icon-maximize" className="size-3.5" />
              )}
            </IconButton>
          ) : null}
        </div>

        {/* ① 视图切换：分段控件 = `ui/ToggleGroup` 的 raised 变体（Radix，radio 语义 +
            方向键导航）。互斥关系由 `type="single"` 表达，不用一组 aria-pressed 按钮。 */}
        <ToggleGroup
          type="single"
          variant="raised"
          value={view}
          aria-label="View"
          className="h-7 shrink-0"
          onValueChange={handleSelectView}
        >
          {VIEWS.map((option) => (
            <ToggleGroupItem key={option.id} value={option.id}>
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        {/* ② 搜索：定宽（240px），不再吃掉全部剩余宽度（见文件头 #2）。
            前置图标 + 有内容才出现的清空按钮（`LibrarySearchBar` 同款）。 */}
        <div data-testid="header-search" className="relative w-[240px] shrink-0">
          <Search
            aria-hidden="true"
            data-testid="icon-search"
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-text-muted"
          />
          <Input
            size="sm"
            aria-label="Search work items"
            placeholder="Search title / label / assignee…"
            value={search}
            onChange={handleSearch}
            className="pl-7"
          />
          {search === '' ? null : (
            <button
              type="button"
              aria-label="Clear search"
              onClick={handleClearSearch}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-text-muted transition-colors hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          )}
        </div>

        {/* 弹性留白：搜索框右移出去之后，剩余宽度交给它（分组之间的海面）。 */}
        <div className="min-w-2 flex-1" />

        {/* ③ 数据源开关：**独立分组** + pill 形态（见文件头 #3）。
            `aria-pressed`（它是真·开关，不是 N 选 1）；状态点让「开着」一眼可辨。 */}
        <div role="group" aria-label="Sources" className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            aria-pressed={githubEnabled}
            disabled={githubAvailability !== 'ready'}
            onClick={handleToggleGithub}
            title={githubBlockedReason ?? undefined}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 text-meta text-text-secondary transition-colors hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <span
              aria-hidden="true"
              data-testid="github-source-dot"
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                githubEnabled ? 'bg-accent-blue' : 'bg-border',
              )}
            />
            GitHub PRs
          </button>
          {githubBlockedReason === null ? null : (
            <span
              data-github-blocked-reason=""
              title={githubBlockedReason}
              // 上限 28ch + `truncate`：理由是**一句话**（「未安装 gh」/「未登录 gh」），
              // 不限制时它会占满剩下的全部宽度，把动作组推到看不见的地方。
              className="min-w-0 max-w-[28ch] truncate text-micro text-text-muted"
            >
              {githubBlockedReason}
            </span>
          )}
        </div>

        {/* ④ 动作：主（新建）在左、次（刷新）在右，与全仓工具栏同序。
            New 自写按钮（不再走 `Button` sm）：头部控件统一 `text-meta` + `h-7`（见文件头 #4）。 */}
        <div role="group" aria-label="Actions" className="flex shrink-0 items-center gap-1">
          <Button variant="secondary" size="xs" onClick={onNew} className="shrink-0">
            <Plus aria-hidden="true" data-testid="icon-new" className="size-3.5" />
            New
          </Button>
          <RefreshIconButton
            size="md"
            label="Refresh work items"
            data-testid="icon-refresh"
            onRefresh={onRefresh}
            refreshing={refreshing}
          />
        </div>
      </header>
    );
  },
);
TasksPanelHeader.displayName = 'TasksPanelHeader';

export default TasksPanelHeader;

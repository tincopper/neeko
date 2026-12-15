# Git 日志面板（状态栏入口）

## Goal

在底部状态栏新增一个 Git 日志入口，像 Console 一样在**底部面板槽**打开一个全功能 Git 日志面板（参考产品效果图）：
左侧引用树（本地分支 / 远程 / 标签）+ 提交图谱列表 + 筛选工具栏 + 右侧提交详情与变更文件面板，
支持键盘导航、文件多选与一键打开差异；本地 / WSL / SSH 工作区一致可用。

> 定位说明：**Git 日志面板与现有 Git Control dock 的 History tab 并行存在**，使用场景不同：
> History tab 是右侧窄栏的轻量浏览；Git 日志面板是底部大面板的完整浏览/检索视图。
> 它和 Console / Debug / Problems 共用底部单槽（互斥），不是在中心 tab 页里打开。

本任务先交付**功能分析与原型分析**（`prd.md` / `prototype.md` / `design.md` / `implement.md`），
评审通过后再进入 `implement.md` 的实施阶段。

---

## 现状（Background）

| 已有能力 | 位置 | 与本需求的差距 |
| --- | --- | --- |
| Git Control dock 的 History tab | `src/features/git/components/GitControlPanel.tsx` · `gitlog/` | 紧凑两行行高、内联展开式详情、仅客户端文本过滤；无引用树、无右侧详情面板、无筛选条、无多选与快捷键 |
| 图布局 / 曲线几何 | `gitlog/commitGraphLayout.ts` · `commitGraphCurves.ts` | 行高 32、两行文字布局；新页是单行紧凑行，需要可参数化行高与 baseline 对齐 |
| `get_commit_log(count, skip)` | `src-tauri/src/common/git/operations/log.rs` | 只读 `HEAD`、`--topo-order`；无 revision/搜索/作者/日期/路径过滤、无总数 |
| `get_commit_detail` / `get_commit_files` / `get_commit_file_diff` | `operations/log.rs` · `git/commands/history.rs` | 可复用；缺「所在分支（contains）」信息 |
| `get_git_branch_info` | `operations/info.rs` | 只有 local/remote 分支引用，无标签；无按分支的 ahead/behind（当前分支的 ahead/behind 已在 status snapshot） |
| 底部状态栏 registry | `src/features/status-bar/` | 无 Git 日志入口 |
| 底部固定面板体系 | `bottomPanelStore.ts` · `shared/ui-scope/types.ts` (`BottomPanelId`) · `app/panels/registry.ts` · `PanelHost` | 无 `git-log` 面板；可复用 Console/Debug/Problems 的 Island 外壳、顶缘拖拽高度与单槽占用模型 |
| 依赖图 / 提交 diff tab | `editorStore` DiffTabData · `useSingletonDiff` · `useOpenDiffTab` | 可复用；需支持「选中文件子集」的合并 diff；diff 仍在主工作区 tab 打开，底部面板不关闭 |

---

## 功能分析（Feature Inventory）

### F1 · 状态栏入口（P0）
- 底部状态栏**右簇**（`console`(20) 之后、`debug`(30) 之前，order=25）新增 **Git 日志** 按钮（12px 图标 + 文案 `Git 日志`）。
- 无激活项目或当前项目不是 Git 仓库时不可见 / 不可用（与 `ProblemsItem` / `ConsoleItem` 自守卫同款）。
- 点击**切换**底部 Git 日志面板的占用（`bottomPanelStore.togglePanel(projectId, 'git-log')`）；
  当前项目底部槽被 `git-log` 占用时按钮高亮。
- 与 Console / Debug / Problems 同属底部**单槽**：打开 Git 日志会切换该槽占用者（既有互斥模型）。

### F2 · 底部面板容器与导航（P0）
- Git 日志面板注册为固定底部面板（`fixedPanelRegistry`，`placement: 'bottom'`，`id: 'git-log'`），
  由 `PanelHost` 在「本项目底部槽占用者为 `git-log`」时挂载，挂载即可见。
- 外壳沿用 Console / Problems / Debug 的底部 Island 形态：外层 `shrink-0 mx-11 px-px pb-0.5`，
  `Island` 定高 + 顶缘拖拽把手调高（高度持久化到 `localStorage`，
  建议默认 480px / min 240px / max 视口 70%）；
  头部 `h-8` 条：图标 + 标题 `Git 日志` + 右侧关闭按钮（×，调用 `closePanel(projectId, 'git-log')`）。
- 面板内部占满剩余高度，承载四区布局（活动栏 / 引用树 / 提交列表 / 详情）。
- **与主工作区 tab 并行**：双击文件打开的 diff 仍在主工作区 tab 打开（沿用当前 diff tab 方式），
  Git 日志面板**保持打开、不退出**；面板与右侧 Git Control（含 History tab）并存。
- 关闭面板后再次打开重新加载（不做跨关闭保活）；面板高度偏好持久化。

### F3 · 左侧引用树（P0）
- 窄活动栏（40px）：顶部侧栏折叠按钮；当前仅引用视图（分支图标激活态）——不渲染无行为的假按钮。
- 搜索框 `分支或标签`：按名称子串、大小写不敏感过滤三组条目；无匹配显示空态。
- 三个可折叠分组：
  - **本地**（计数）：分支列表；按 `/` 分层层级归组为可展开文件夹（如 `backup`、`feature`，`multi-agent` 为叶）；当前分支显示 check 标记；当前分支有 ahead/behind 时显示箭头徽标（数据复用现有 git status snapshot）。
  - **远程**（计数）：远程跟踪分支列表（如 `origin/main`）。
  - **标签**（计数）：tag 列表。
- 点击任意引用 → 设为当前 revision 过滤条件，提交列表回到顶部并重新查询；工具栏右侧同步显示 `分支 <name>`。
- 初始选中：当前分支（来自 ref tree 的 `current_branch`，无则 `HEAD`）。

### F4 · 工具栏与筛选（P0 / P1 细分）
- 搜索输入框：占位 `Filter by message or commit hash (⌘F)`；输入防抖 250ms 后查询；
  - 支持提交说明子串（不区分大小写）**或**提交号（完整/前缀）匹配；
  - 有内容显示清除 ×；`Esc` 清空；`⌘F` / `Ctrl+F` 聚焦搜索框。
- Revision 筛选 pill：显示当前 `分支 <name>` / `标签 <name>` / `远程 <name>`；点击可下拉切换或清除回 `HEAD`。
- 作者下拉：`Author All` + 唯一作者列表（后端返回，避免只统计当前页）；选中后按 author 过滤。
- 日期下拉：`Date All` + 预设 `今天 / 近 7 天 / 近 30 天 / 近 90 天`；映射为 since 时间传给后端。
- 路径下拉/输入：`Path All`；点击展开文本输入框，输入仓库相对路径（回车应用），后端严格校验相对路径合法性（拒绝绝对路径/`..` 越界）；可清除。
- 提交计数：显示当前结果总数（如 `512 commits`；总数超过加载上限时 `500+ commits`）。
- 右侧 `⟳` 刷新按钮：重新拉 ref tree + 当前查询；加载中旋转态。
- 所有筛选条件组合生效（AND）；任一条件变化时列表重置到第一页并保持选中提交若仍在结果中（否则选第一条）。

### F5 · 提交图谱列表（P0）
- 单行紧凑行高（建议 28px），虚拟滚动（只渲染视口 + overscan）。
- 行结构（从左到右）：
  1. 图谱 gutter：复用 DAG 布局算法，lane 数动态宽度（上限保护，超出裁切/可横向滚动，与现有规范一致）；
  2. commit 说明首行（单行截断，`title` 显示完整 header）；
  3. 内联 ref pills（`main`、`main +2`、`origin/main`、`v1.0.15` 等，复用 `formatRefsList` 与 ref 配色 token）；
  4. 作者：彩色首字母圆形头像 + 作者名（窄宽度截断）；
  5. 右侧相对时间（如 `今天 14:39` / `昨天 22:12`；`title` 显示绝对时间）。
- 选中行高亮（accent-blue 背景 + 圆点选中环）；hover 高亮；点击选中并加载右侧详情。
- 无限滚动加载下一页（每页 50/100 条按 IPC 预算；带 1 条 overlap 并按 hash 去重，保证图连线连续、React key 唯一）。
- 加载态：首屏骨架/空态；翻页底部 loading；错误态可重试。
- 搜索结果为空：显示空态 + 清除筛选入口。

### F6 · 右侧提交详情面板（P0）
- 与提交列表可拖拽分栏（默认约 30%，min 320px；宽度偏好持久化，沿用 `usePersistedSplit` 或 localStorage 同款）。
- 顶部：提交标题（首行）+ 正文（按行显示，超过阈值折叠，提供 `展开其余 N 行 / 收起`）；ref pills。
- 作者信息：头像 + 作者名 + 邮箱。
- 元信息：绝对时间 + 相对时间（如 `2026-12-15 14:39 · 2 分钟前`）；`提交 <short_hash>`（可复制完整 hash）；`父提交 <short_hash ...>`（多父用空格分隔）；`所在分支 <branches>`。
- 变更文件区：
  - 标题 `更改了 N 个文件  +A  -D`（由 `CommitFileChange[]` 汇总），右侧列表折叠/展开图标；
  - 文件行：文件类型图标（按扩展名）+ 文件名 + 目录（muted、单行截断）+ `+A -D` + 迷你变更条（按增删比例着色的小方块/条）；
  - 支持数量较多时虚拟滚动或滚动容器；
  - **单选**：普通点击选中文件；**多选**：`⌘/Ctrl + 点击` 切换选中；**打开差异**：双击文件行或选中后按 Enter；
  - 底部提示条固定显示（英文）：`Tab File list` · `Double-click Open diff` · `⌘Click Multi-select`。
- 加载态：详情/文件加载骨架或占位；失败显示错误文本 + 可重试。

### F7 · 键盘与焦点（P0）
- `⌘F / Ctrl+F`（视图激活时）聚焦说明/提交号搜索框。
- 提交列表焦点内 `↑/↓`（或 J/K 兼容）切换选中提交并保持可见；`Enter` 进入文件列表焦点。
- `Tab` 在提交列表与文件列表间切换焦点（并拦截默认 tab 焦点逃逸到提示条）。
- 文件列表 `↑/↓` 切换活动文件；`Enter` 打开差异。
- `⌘/Ctrl+单击` 多选文件；多选后双击/Enter 打开所选文件子集的合并 diff（单选退化为单文件 diff）。
- 输入框内不触发列表导航；视图不可见时不注册全局监听。

### F8 · 工作区/环境与刷新（P0）
- 全部读取走 `WorkspaceSession` 寻址的 `ProjectCommands`（本地 / WSL / SSH 共用同一路径）；
- 切换项目或 worktree 时重置查询/选中并重新加载，禁止串台上一个工作区的提交或详情；
- 可见性门控：视图隐藏时停止加载/订阅；切回时如已过期则刷新；
- `git-changed` 事件可触发轻量刷新（P1，先保证手动刷新与打开时加载）。

---

## Requirements（契约化）

**R1 · 状态栏入口**
新增 `GitLogItem` 并只通过 `status-bar/registry.ts` 注册（右簇 order=25）；图标走
`@/shared/components/icons`（12px）；无 props、自订阅；非 git 项目 `return null`；点击
`useBottomPanelStore.togglePanel(activeProjectId, 'git-log')` 切换并同步高亮
（owner === 'git-log'，与 ProblemsItem/ConsoleItem 同一判据）。

**R2 · 底部面板槽集成**
`BottomPanelId` 联合加 `'git-log'`；`app/panels/registry.ts` 新增 lazy 固定面板 entry
（`id:'git-log', placement:'bottom'`）；面板零 props（经 `app/dock/wrappers/GitLogPanelWrapper.tsx`
适配 activeProject/commands/workspaceKey）；不新增 appView、不改 AppCenter/dock 布局。

**R3 · 新页布局与交互基线**
按 `prototype.md` 的四区布局实现：活动栏 + 引用树 + 工具栏/提交列表 + 详情/文件区；
不新增硬编码颜色，使用现有 design tokens；组件/hook 文件均 ≤300 行。

**R4 · 引用树数据与交互**
新增后端 ref tree 查询（locals / remotes / tags + current_branch）；左侧搜索、分组折叠、
`/` 路径分组、当前分支标记、点击按 revision 过滤；树构建与过滤提取纯函数并单测。

**R5 · 过滤查询（后端）**
新增分页过滤查询（revision / search / author / since / until / path / skip / limit）与总数；
revision 与 path 必须在后端校验（拒绝 leading `-`、非法相对路径）；search 支持说明子串与
提交号前缀；参数构建为纯函数并测试；所有 git 调用走 `GitTransport`（Local/WSL/SSH 一致）。

**R6 · 提交列表与图谱**
单行虚拟列表（行高可配置，复用 `commitGraphLayout.ts` 几何；不得复制第二套图算法）；
分页加载按 hash 去重；选中/高亮/键盘导航；空/加载/错误态。

**R7 · 提交详情与文件**
复用现有详情/文件查询；新增 `get_commit_branches`（或等价契约）展示所在分支；正文折叠、
提交/父 hash、文件统计与变更条、文件多选；打开差异沿用现有 DiffTabData/单例 diff 机制
（扩展支持选中文件子集），diff 在主工作区 tab 打开并激活；**底部 Git 日志面板保持打开**。

**R8 · 状态与串台**
查询 hooks 必须对 workspace 变化重置；搜索/筛选变化防抖且丢弃过期响应；
面板仅在占用底部槽时挂载（挂载即可见，关闭即卸载）；再次打开重新加载。

**R9 · 安全与 IPC 预算**
单次查询返回 JSON ≤2MB（分页上限受控）；diff 等大载荷保持既有二进制/塌缩护栏；
不新增 `std::process::Command` / 前端散落 `invoke`（只走 `gitApi` → `ProjectCommands`）。

**R10 · 不回退既有能力**
Git Control dock 的 Changes/History/Stash、既有单测与状态栏项行为不回归；现有
`get_commit_log` 契约保留兼容（新页用新查询命令或兼容扩展）。

---

## Constraints

- 前后端分层红线（红线 1/2/3/6/8/12/15 等）全部适用；命令层极薄，git 逻辑落 `common/git/operations`。
- 前端新增/改动遵循 `src/AGENTS.md`：feature 边界、store 直导、无全局 barrel、组件 ≤300 行。
- 后端不引入新依赖；复用现有 `GitTransport` + parser；不写 shell 拼接（参数数组形式）。
- 语言/文案：界面中文文案与效果图一致；代码标识符与 commit message 英文。

---

## Acceptance Criteria

- [ ] **A1** 底部状态栏右簇出现 `Git 日志` 入口；非 git 项目隐藏；点击在底部槽打开 Git 日志面板
      （与 Console 同一 Island 形态，可拖拽顶缘调高并持久化），再点或点面板关闭按钮收起；
      面板占用时入口高亮；占用期间与 Console/Debug/Problems 的单槽互斥语义正常。
- [ ] **A2** 引用树正确显示本地/远程/标签及计数；`/` 分支按文件夹层级分组；当前分支有 check 与
      ahead/behind 徽标；搜索可过滤树；点击分支/标签切换 revision 并刷新列表。
- [ ] **A3** 工具栏支持说明/提交号搜索、作者、日期、路径过滤及清除/刷新；组合过滤正确；
      提交计数与 `500+ commits` 展示规则正确；`⌘F` 聚焦搜索框。
- [ ] **A4** 提交列表单行紧凑渲染、虚拟滚动、无限分页；图线/圆点与单行行高对齐；选中行与详情联动；
      `↑/↓` 切换提交并滚动可见。
- [ ] **A5** 详情面板展示标题/正文折叠（`展开其余 N 行`）、ref pills、作者/邮箱、时间、
      提交/父提交、所在分支、文件汇总 `更改了 N 个文件 +A -D` 及逐文件增删与变更条。
- [ ] **A6** 文件行支持单击选中、`⌘/Ctrl+单击` 多选、双击/Enter 打开差异；多选打开所选子集的
      合并 diff；diff 在主工作区 tab 打开并激活，**底部 Git 日志面板保持打开不关闭**。
- [ ] **A7** `Tab` 在提交列表与文件列表间切换焦点；提示条文案与快捷行为一致；输入框聚焦时不误触。
- [ ] **A8** 工作区切换不串数据；过期请求响应被丢弃；关闭面板卸载、再次打开按当前工作区重新加载；
      面板宽度/高度等布局不破坏主工作区 tab 与右侧 dock。
- [ ] **A9** 后端新增查询命令有 Rust 单测（参数构建、过滤组合、非法输入拒绝、search hash 解析）
      与前端纯函数/组件/hook 单测；变异验证点见 `implement.md`。
- [ ] **A10** `pnpm check:quick` 全绿；既有 Git Control / 状态栏测试不回归；新增文件不触发
      组件规模护栏。

---

## Out of Scope / 后续可选（P1+）

- 提交右键菜单动作（cherry-pick / revert / 创建标签等）——现有 Git Control 已有入口，本页先只读浏览 + 打开差异；
- 引用树内联操作（新建/删除/重命名分支、checkout）；
- 自定义日期范围选择器（先做预设）；
- 路径过滤的仓库文件选择器（先文本输入 + 校验）；
- 提交间 diff 对比（选中两个 commit 比较）；
- 远程/本地分支全量 ahead/behind 计算（先当前分支复用现有 snapshot）；
- drag & drop、标签/分支的快捷键操作。

## 已确认决策（评审回复 2026-12-15）

1. **路径过滤**：先做「文本输入 + 后端相对路径校验」，不做仓库文件树选择器。
2. **打开 diff**：沿用当前方式在主工作区 tab 打开，Git 日志面板在底部打开与 tab **不冲突、不需要关闭**。
3. **面板位置**：Git 日志面板与现有 History tab **并行存在**（不同使用场景）；它与 Console 一样
   在**底部面板**打开（底部单槽，与 Console/Debug/Problems 互斥），不是在中心 tab 页打开。
4. 引用树不做 Stash 分组；提交号搜索默认「能解析就返回该提交（遵守 revision 范围，范围外空态提示）」——
   作为实现默认，如后续需要再调。

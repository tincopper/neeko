# 原型分析：Git 日志面板

> 对应效果图：`Git 日志` 面板。**它并不占主工作区 tab**：像 Console 一样在底部固定面板槽打开
> （`PanelHost` + `Island` 外壳，可拖拽顶缘调高），与主工作区 tab（含打开的 diff tab）和右侧 Git Control
> （含 History tab）并行共存。本文件把效果图拆成区域、组件、状态与交互，作为实现与验收的共同语言。
> 视觉取值以现有 Neeko design tokens 为准（`src/styles`、`.trellis/spec/frontend/design-tokens.md`），不新增魔法色。

---

## 1. 总体布局

```
┌── 底部面板槽（Island，外层 mx-11 px-px pb-0.5；顶缘可拖拽调高，默认 480px）────────────┐
│ ══════════════════ 顶缘拖拽把手（h-3，hover 显示蓝条） ══════════════════ │
│ Header: [⑂ Git 日志]                                              [×]  （h-8）      │
├──────┬────────────────┬───────────────────────────────────┬───────────────────────────┤
│ A    │ B              │ C                                 │ D                         │
│ Rail │ 引用树         │ 工具栏（搜索/筛选/计数/刷新）     │ 提交详情                   │
│ 40px │ 220px          │ ───────────────────────────────── │ 360px                     │
│      │ （可拖 180-320）│ 提交列表（虚拟滚动 + 图谱）       │ 标题/正文/作者/元信息      │
│      │                │                                   │ ─────────────────         │
│      │                │                                   │ 变更文件列表               │
│      │                │                                   │ ─────────────────         │
│      │                │                                   │ 底部快捷键提示条           │
└──────┴────────────────┴───────────────────────────────────┴───────────────────────────┘
```

- 面板高度：`Island` 定高（默认 480px，min 240px，max 视口 70%），顶缘拖拽调高并持久化
  `neeko.gitLog.panelHeight`；面板内容 `min-h-0` 占满剩余高度，禁止整面板外层滚动。
- 面板关闭按钮（Header 右侧 ×）→ `closePanel(projectId, 'git-log')`；关闭后组件卸载，再次打开重新加载。
- 打开 diff 不会关闭本面板（diff 在 Neeko 主工作区 tab 打开）。
- B / C 之间、C / D 之间为可拖拽分栏（`ResizablePanelGroup`，同 Library 的岛式分栏惯例；
  若按效果图贴边边框风格，则用 `border-border` 分隔线 + 同款 split 持久化）。
- 尺寸建议：
  - A 活动栏固定 `40px`；
  - B 引用树默认 `220px`，min `180px`，max `40%`；
  - C 主区 `min 420px`，`flex-1`；
  - D 详情默认 `360px` 或 `30%`，min `320px`。

---

## 2. 逐区域规格

### 2.1 底部面板外壳与 Header
- 外壳对齐 `TaskConsolePanel` / `ProblemsPanel`：
  `div.shrink-0 mx-11 px-px pb-0.5 > Island.relative(style.height)`
  - 顶缘 `h-3` 拖拽把手（`role="separator"`，`cursor-row-resize`，悬停/拖动高亮 + 中间短圆条）；
  - Header `h-8`：`border-b border-border bg-bg-secondary rounded-t-lg`；
    左侧：git 日志图标 + `Git 日志`（`font-medium text-text-primary`）；
    右侧：`×` 关闭按钮（title `Hide git log`，`data-testid="git-log-panel-close"`）。
- 面板主体：`flex min-h-0 flex-1`，承载四区布局（不使用页面级 TabStrip/路由）。

### 2.2 A · 活动栏（Rail）
- 顶部：面板图标按钮（侧栏 B 显隐切换，激活/未激活透明态）。
- 下方：当前激活的「引用」图标（branch/commit 图标，`text-accent-blue` 或 `bg-bg-selected`）。
- 规则：**不渲染无行为按钮**；后续若要加「工作树 / Stash」视图再按同模式扩展。

### 2.3 B · 引用树
- 顶部搜索框：占位 `分支或标签`，左侧搜索图标；即时过滤（本地过滤，不发 IPC）。
- 分组（手风琴）：
  - `⌄ 本地  7`：条目 / 文件夹；当前分支行有 `✓` 与强背景；有 ahead/behind 时显示 `↑2`（绿）/`↓n`（蓝）。
  - `› 远程  6`：折叠态展示计数。
  - `› 标签  15`。
- 本地分支 `a/b/c` 按 `/` 建树：中间段为文件夹行（chevron 折叠），末段为分支行；无 `/` 为叶。
- 选中行 = 当前 revision 过滤项（蓝色/选中背景）。
- 搜索时自动展开命中分组与文件夹；无结果显示 `无匹配的分支或标签`。
- 交互：点击分支/标签 → `revision` 过滤生效 + 列表滚回顶部（不自动切 git 分支）。

### 2.4 C · 顶部工具栏
一行排列（空间不足时中间搜索框优先收窄）：
1. 搜索框（`flex-1 min-w-[140px]`）：`🔍 Filter by message or commit hash (⌘F)`，带清除 ×。
2. Revision pill：`Branch main ∨`（或 `Tag v1.0.15 ∨`），点击弹菜单：`HEAD` / 当前引用可清除。
3. 作者：`Author All ∨`（菜单：All + 作者列表）。
4. 日期：`Date All ∨`（All / Today / Last 7 days / Last 30 days / Last 90 days）。
5. 路径：`Path All ∨`（点击展开文本输入框，输入仓库相对路径，回车应用，后端校验非法路径；可清除）。
6. 计数：`500+ commits` / `12 commits`（`text-text-muted`，`tabular-nums`）。
7. `⋯`（可选菜单：清空全部筛选 / 复制当前提交 hash）— P1 可省略。
8. 刷新按钮（`RefreshIconButton` 风格，加载中旋转）。

下拉菜单统一复用 `src/ui/DropdownMenu.tsx` 或现有 `AnchoredPopover` 模式；选中态高亮 + 可键盘操作。

### 2.5 C · 提交列表
- 行高建议 `28px`（单行）；虚拟滚动（overscan 同 `virtualScroll.ts` 惯例）。
- 行内布局（`flex items-center`，`pr-2`）：

| 区域 | 内容 | 数据 |
| --- | --- | --- |
| 图谱 gutter | SVG 线/圆点（dot 中心与行文字垂直中心对齐） | 复用 `commitGraphLayout.ts` + 曲线算法，参数化行高 |
| 消息 | 首行 subject，`truncate`，`title=header` | `parseCommitMessage(commit.message)` |
| Ref pills | 内联在消息后：`main`（蓝）、`origin/main`（绿）、tag（黄）、多 ref `+N` | `commit.refs_list` / `formatRefsList` |
| 作者 | 12px 彩色圆形首字母头像 + 作者名（`max-w-[72px] truncate`） | `commit.author` |
| 时间 | 右对齐固定宽度相对时间（`今天 HH:mm` / `昨天 HH:mm` / `N 天前` 等） | `formatRelativeTime`（可扩充当天格式），`title=formatAbsoluteTime` |

- 状态：
  - 默认：透明背景；
  - hover：`bg-bg-hover`；
  - 选中：`bg-accent-blue/10` + 左边 2px accent 指示或整行圆角高亮（与效果图一致）+ dot 选中环；
  - 禁用/加载中：首屏骨架（若干条灰条），翻页底部 `Loading more…`。
- 图例：图谱列宽按 `maxColUsed` 动态；超过最大 lane 上限的横向滚动保护与现有规范一致。
- 列表底部/顶部无额外边框；滚动条细样式沿用应用默认。

### 2.6 D · 提交详情面板
从上到下：
1. **标题**：提交首行（加粗，可换行 2 行以内），后接 ref pills。
2. **正文**：`message` 去掉首行后的内容按行显示；超过 3 行折叠，底部蓝色文字按钮 `展开其余 N 行` / `收起`。
3. **作者行**：头像（首字母/颜色）+ 作者名（`font-medium`）+ 邮箱（muted、截断）。
4. **元信息行**：
   - 时间：`YYYY-MM-DD HH:mm · 相对时间`；
   - `提交 <short_hash>`（点击复制完整 hash，toast/复制反馈）；
   - `父提交 <p1> <p2>...`（点击父 hash 可跳转到该提交，若不在当前列表则更新搜索/revision 或在列表定位；P0 只展示 + 复制）；
   - `所在分支 <branches>`（来自 `get_commit_branches`，空显示 `—`）。
5. **分隔线**。
6. **变更统计头**：`更改了 6 个文件` + 绿色 `+557` + 红色 `-399`；右侧图标按钮（折叠/展开文件列表）。
7. **文件列表**（可滚动）：
   - 行：类型图标（TS/JS/#/≡ 等扩展名映射） + 文件名（primary） + 目录（muted、truncate） + 右侧 `+N -M` + 迷你变更条（绿/红小方块，按改动量比例）；
   - hover / selected / multi-selected 状态（多选显示勾选或 accent 背景）；
   - 空变更（merge/空提交）显示 `No file changes` 占位。
8. **底部提示条**（sticky 底部）：
   - `[Tab] File list` · `[Double-click] Open diff` · `[⌘Click] Multi-select`（kbd 样式浅底小圆角）。

详情面板加载态：标题/元信息骨架 + 文件行骨架；错误态：`加载提交详情失败` + 重试。

---

## 3. 关键交互流程

### 3.1 打开 / 关闭
1. 点击状态栏 `Git 日志` → `useBottomPanelStore.togglePanel(activeProjectId, 'git-log')`：
   - 项目底部单槽占用者切为 `git-log`（Console/Debug/Problems 自动被替换，同槽互斥）；
   - `PanelHost` 懒加载并挂载 `GitLogPanelWrapper`（挂载即可见）；
   - 挂载后并行加载：ref tree（一次）+ 当前 revision 的第一页提交；
   - 默认选中第一条提交 → 加载详情 + 文件 + 所在分支。
2. 点击面板 Header `×` 或再次点状态栏入口 → `closePanel(projectId, 'git-log')` / `togglePanel`；
   组件卸载；再次打开重新加载（仅高度偏好持久化）。
3. 面板打开期间切换项目/worktree：按新 workspace 重置并加载，不保留上一个工作区数据。

### 3.2 引用 / 筛选
- 点击左树分支/标签 → 更新 `revision` → 重置分页并请求第一页 → 选中当前 hash 若仍存在，否则第一条。
- 搜索框输入：250ms 防抖 → 请求第一页；清空（× / Esc）立即请求。
- 作者/日期/路径选择：立即请求第一页；所有筛选变化同时重置 `skip=0` 并丢弃过期响应。
- 刷新：并行重拉 ref tree + 当前过滤第一页，保持选中 hash（若不存在回落第一条）。

### 3.3 提交选中与键盘
- 点击行 → `selectedHash` 变化 → 右侧并行 `get_commit_detail`、`get_commit_files`、`get_commit_branches`。
- 列表聚焦时 `↑/↓` 移动选中并滚动到可视；`Tab` → 焦点移入文件列表（若无文件则留在列表）；
- 文件列表聚焦时 `↑/↓` 移动活动文件；`Enter` 打开 diff；`Tab` 返回提交列表；
- `⌘F` / `Ctrl+F` 在视图激活时聚焦说明/提交号搜索框。

### 3.4 文件多选与打开差异
- 单击文件：替换选区为 `{file}`（活动文件 = 该文件）。
- `⌘/Ctrl + 单击`：切换该文件在选区中的去留（多选）。
- 双击文件或选区上按 `Enter`：
  - 单选 → 打开该 commit 该文件 diff；
  - 多选 → 打开所选文件子集的合并 diff（`DiffTabData.combined=true, combinedFiles=选中子集`）；
  - diff 仍在主工作区 tab 打开并激活，**底部 Git 日志面板保持打开**（二者不冲突）。

### 3.5 无限滚动
- 滚动接近底部（或 sentinel 可见）→ `loadMore`：`skip = loadedCount - 1`（overlap 1），
  返回结果按 `hash` 去重追加；`has_more` 由后端给出；加载中不重复触发。

---

## 4. 组件树（原型 → 实现映射）

```
GitLogPanelWrapper              （app/dock/wrappers：activeProject/commands/workspaceKey 注入）
└─ GitLogPanel                   （Island 外壳 + 状态编排 + 数据 hooks）
   ├─ PanelHeader + DragHandle   （顶缘调高把手 + 标题/关闭）
   ├─ GitLogActivityRail         （侧栏折叠 + 引用图标）
   ├─ GitLogRefSidebar           （搜索框 + 分组树）
   │  ├─ RefTreeSearch
   │  └─ RefTreeGroup / RefTreeRow
   ├─ CommitListArea
   │  ├─ GitLogToolbar           （搜索 + 4 个筛选 + 计数 + 刷新）
   │  └─ CommitRowsList          （虚拟滚动 + 键盘）
   │     ├─ CommitGraph          （复用几何，metrics=rowHeight 28/dotCenterY 14）
   │     └─ CommitRow            （消息 + refs + 作者 + 时间）
   └─ CommitDetailPane
      ├─ CommitDetailHeader      （标题/正文折叠/作者/元信息）
      ├─ CommitFilesSummary      （文件数 + 总增删）
      ├─ CommitFileList          （多选/活动态/变更条）
      └─ CommitDetailHintBar     （快捷键提示）
```

状态与数据流（详见 `design.md`）：
- 容器持 `filters / selectedHash / activeFile / selectedPaths / focusZone` 等本地状态；
- 数据 hooks：`useGitRefTree`、`useCommitLogQuery`、`useCommitDetail`（复用）、`useCommitBranches`；
- 动作 hooks：`useCommitLogKeyboard`、`useLogDiffOpen`（包装现有 diff tab 机制）。

---

## 5. 视觉与 token

- 背景：主区 `bg-bg-primary`；面板分区用 `border-border` 分隔；选中用 `bg-bg-selected` / `bg-accent-blue/10`；
  hover 用 `bg-bg-hover`；文字 `text-text-primary / text-text-secondary / text-text-muted`；
  accent：blue（主选中/引用）、green（新增/ahead/远程）、red（删除）、yellow（tag）。
- 圆点/图线：复用 Lane 颜色与 `NODE_RADIUS`（4px）；单行行高下 dot 半径不变，线宽 1.5。
- 字体：`text-[var(--font-size)]` 系列，不写死 px；hash 用 `font-mono`；数字 `tabular-nums`。
- 圆角：搜索框/下拉/高亮行沿用现有 `rounded-md`；头像圆形。
- 图标：`lucide-react` / `@/shared/components/icons`；文件类型图标按扩展名映射为小方块/文字标记（TS、JS、#、≡ 等）。

---

## 6. 状态与空态清单

| 场景 | 表现 |
| --- | --- |
| 非 Git 项目 | 状态栏入口隐藏；若由历史占用被切项目，面板内显示「当前项目不是 Git 仓库」空态 |
| 首次加载提交 | 列表骨架（若干行） |
| 首次加载 ref tree | 分组占位/空 |
| 无提交（空仓库） | 空态「暂无提交」 |
| 搜索/筛选无结果 | 空态「没有匹配的提交」+ 清除筛选按钮 |
| 加载更多 | 列表底部 `Loading more…` |
| 详情加载中 | 右侧骨架 |
| 详情加载失败 | 错误文本 + 重试按钮 |
| 无变更文件 | 文件区「No file changes」 |
| 提交很老 | 相对时间退化为绝对日期（复用 `formatRelativeTime` 规则） |
| 长分支名 / 长路径 | 单行 truncate + `title` 全文 |

---

## 7. 原型阶段收口（P0/P1）

- **P0**：F1–F8 中带 P0 的项（状态栏入口 + 底部面板外壳、四区布局、引用树、搜索/4 筛选、单行图谱列表、详情+文件、多选与打开 diff、键盘基线、工作区隔离）。
- **P1**：`⋯` 菜单动作、`git-changed` 自动刷新、引用树内联操作、日期自定义范围、父提交点击跳转。
- **明确不做（本任务）**：路径文件选择器（先文本输入 + 后端校验）、提交写操作（cherry-pick/revert/tag）、diff 双提交对比、Stash 视图。

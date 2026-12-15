# 设计：Git 日志面板（状态栏入口）

> 配套：`prd.md`（需求与验收）、`prototype.md`（原型拆解）。本文件只写技术边界、契约、数据流与取舍。

---

## 1. 架构总览与关键决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 入口形态 | **底部固定面板 `git-log`**（`BottomPanelId` 扩展 + `fixedPanelRegistry` 注册 + `PanelHost` 渲染），状态栏按钮经 `useBottomPanelStore.togglePanel(projectId, 'git-log')` 切换 | 需求明确与 Console 一样在下方打开，与主工作区 tab / 右侧 History tab 并行；复用底部单槽 Island 外壳、互斥模型与高度拖拽模式 |
| 代码归属 | 面板 UI/数据放 **`src/features/git/`** 子目录（`components/log-page/` + `hooks/log-page/`）；零 props 适配层放 `app/dock/wrappers/GitLogPanelWrapper.tsx`；`app/panels/registry.ts` lazy 注册 | 复用 git 域 API / 类型 / 图几何 / 提交解析工具；跨域 glue 留在 app 层（与 GitControlPanelWrapper 同模式） |
| 生命周期 | 面板由 `PanelHost` 按底部槽占用状态挂载：**关闭即卸载，再开重新加载**；只有面板高度偏好持久化 | 与 Console/Problems 现有语义一致；不需要 appView/保活机制 |
| 图渲染 | 参数化现有 `CommitGraph` / `commitGraphLayout.ts` / `commitGraphCurves.ts`（新增 `GraphMetrics`，默认值保持旧页不变） | 禁止复制第二套 DAG 布局；单行页只需 `rowHeight=28, dotCenterY=14` |
| 列表数据 | **后端过滤 + 分页查询**（新命令），前端防抖 + 序号丢弃过期响应 | 只在前端过滤只能覆盖已加载的 50 条；500+ 提交需服务端 grep/author/date/path + count |
| 打开 diff | 复用 `DiffTabData` + `useSingletonDiff`（扩展支持文件子集），diff 在主工作区 tab 打开并激活，**底部面板保持打开** | 保持全应用只有一套 diff tab 铸造逻辑；底部面板与主工作区 tab 不冲突 |
| 后端执行 | 新查询走 `GitTransport::run_git`（参数数组），落 `common/git/operations/` | Local / WSL / SSH 同一路径；红线 1/2/3/6 |

---

## 2. 底部面板集成与状态栏入口

### 2.1 状态栏入口 `GitLogItem`
- 文件：`src/features/status-bar/items/GitLogItem.tsx`
- 注册：`src/features/status-bar/registry.ts` 右簇（与 Console/Debug/Problems 同类动作项）：
  ```ts
  { id: 'gitLog', side: 'right', order: 25, component: GitLogItem },
  ```
  （`console`=20 < `gitLog`=25 < `debug`=30）
- 组件：无 props、自订阅、hooks 无条件调用在前；
  - `activeProjectId = useProjectStore(s => s.activeProject?.id ?? null)`；无项目或当前项目 `git_info == null` → `return null`（自守卫，与 ProblemsItem/ConsoleItem 同款）；
  - active 判据：`useBottomPanelStore(s => selectBottomPanelOwner(s, activeProjectId) === 'git-log')`；
  - `onClick` → `useBottomPanelStore.getState().togglePanel(activeProjectId, 'git-log')`；
  - 图标走 `@/shared/components/icons`（12px），文案 `Git 日志`；active 时 `text-text-primary`。

### 2.2 底部面板槽注册
- 领域类型：`src/shared/ui-scope/types.ts` 的 `BottomPanelId` 联合增加 `'git-log'`（值域与 `fixedPanelRegistry[].id` 由 tsc 对齐）。
- 面板注册：`src/app/panels/registry.ts` 增加：
  ```ts
  const LazyGitLogPanelWrapper = lazy(() => import('@/app/dock/wrappers/GitLogPanelWrapper'));
  { id: 'git-log', placement: 'bottom', Component: LazyGitLogPanelWrapper },
  ```
  `PanelHost` 无需修改：它已按 `selectBottomPanelOwner` 只渲染当前占用者（挂载即可见）。
- 适配层 `src/app/dock/wrappers/GitLogPanelWrapper.tsx`（零 props，薄）：
  - `useActiveProject()` → `project/commands/connectionContext/worktreePath`；
  - `useActiveWorkspaceKey(project?.id ?? null)` → `workspaceKey`；
  - 无 project/commands/workspaceKey → 空态占位；否则渲染 `GitLogPanel`（经 `@/features/git` 门面导出）；
  - 不处理关闭逻辑（面板头部按钮直接 `closePanel(projectId, 'git-log')`）。

### 2.3 面板外壳与高度（复用底部面板惯例）
- 对齐 `TaskConsolePanel` / `ProblemsPanel` 的外壳：
  ```tsx
  <div className="shrink-0 mx-11 px-px pb-0.5" data-testid="git-log-panel">
    <Island className="relative" style={{ height: panelHeight }}>
      {/* 顶缘 h-3 拖拽把手：role=separator aria-orientation=horizontal */}
      {/* Header h-8：icon + 「Git 日志」 + 右侧 × (closePanel(projectId,'git-log')) */}
      <div className="flex flex-1 min-h-0">…四区布局…</div>
    </Island>
  </div>
  ```
- 高度：复用「顶缘拖拽 + localStorage」模式；当前 `useDragResize` 仅在 `features/runner/hooks/` 内部（DebugPanel 用），
  TaskConsole/Problems 各有一份手写实现（已有 3 处同构）。本次把 `useDragResize` 提到
  **`src/shared/hooks/useDragResize.ts`**（`runner` 改为从 shared 导入，删除旧文件），Git 日志面板直接复用：
  ```ts
  useDragResize({
    storageKey: 'neeko.gitLog.panelHeight',
    defaultSize: 480,
    min: 240,
    max: () => Math.floor(window.innerHeight * 0.7),
    axis: 'vertical',
    cursor: 'row-resize',
  })
  ```
- 底部单槽语义：打开 `git-log` 会替换同项目 Console/Debug/Problems 的占用（既有互斥，不改 `bottomSlice` 行为）。

### 2.4 与主工作区 tab / History tab 的关系
- 不新增 `AppView`，不改 `appViewStore` / `AppCenter` / `DOCK_VIEW_META` / dock 布局；
- Git 日志面板打开时主工作区（编辑/终端/diff tab）与右侧 Git Control（Changes/History/Stash）照常可用；
- 双击文件打开 diff：沿用 `useSingletonDiff` / `useOpenDiffTab` 在当前 workspace 的 `editorStore` tab 组里打开并激活 diff tab，**不切换 appView、不关闭底部面板**；
- 关闭面板（Header × / 状态栏再次点击）→ `PanelHost` 卸载组件，会话内筛选/选中清空；高度偏好保留。

---

## 3. 后端设计（Rust）

### 3.1 新增/调整命令（`git/commands/history.rs`，全部 `State<AppStateWrapper>` + `WorkspaceSession`）

| 命令 | 入参 | 返回 | 说明 |
| --- | --- | --- | --- |
| `get_git_ref_tree` | `workspace` | `GitRefTree` | `git for-each-ref` 一次列出 heads/remotes/tags；`git branch --show-current` 取当前分支 |
| `query_commit_log` | `workspace, query: CommitLogQuery` | `CommitLogPage` | 过滤 + 分页 + 总数 |
| `get_git_log_filter_options` | `workspace, revision: Option<String>` | `{ authors: Vec<String> }` | 唯一作者列表（按 revision 范围） |
| `get_commit_branches` | `workspace, commit_hash` | `Vec<String>` | `git branch -a --contains <hash> --format=%(refname:short)`（含本地+远程，去重排序） |

- 全部只在命令层做参数校验 + 调 `common/git/operations/`；不写业务逻辑（红线 6）。
- 注册：`src-tauri/src/lib.rs` 的 `neeko_invoke_handler!` 列表同步加入 4 个命令（显式清单，不能漏）。
- 类型落 `src-tauri/src/common/types.rs`（`project/types.rs` 的 re-export 同步），TS 侧 `src/shared/types/git.ts` 镜像（snake_case 字段，沿用现有 `CommitEntry` 风格）；经 `features/git/types.ts` re-export。

### 3.2 数据契约（TS 镜像，后端 serde 同名 snake_case）

```ts
export interface GitRefEntry {
  name: string;        // 短名：main / origin/main / v1.0.15
  kind: 'local' | 'remote' | 'tag';
  target_hash: string; // objectname
}
export interface GitRefTree {
  current_branch: string | null; // detached/ unborn -> null
  locals: GitRefEntry[];
  remotes: GitRefEntry[];
  tags: GitRefEntry[];
}

export interface CommitLogQuery {
  revision: string | null; // null/空 = HEAD；分支/远程/tag 短名
  search: string | null;   // 说明子串或提交号（≥4 hex）
  author: string | null;
  since: string | null;    // ISO 时间字符串（前端预设换算）
  until: string | null;
  path: string | null;     // 仓库相对路径
  skip: number;            // 默认 0
  limit: number;           // 服务端 cap MAX_LOG_PAGE_SIZE=100
}
export interface CommitLogPage {
  commits: CommitEntry[];
  total: number;           // 过滤后的总条数（git rev-list --count）
  has_more: boolean;
}
export interface CommitLogFilterOptions { authors: string[] }
```

`CommitEntry` 复用现有结构（`hash/short_hash/author/timestamp/message/refs/parents/refs_list`）；
`message` 目前 `%s` 单行，够列表/详情首行；详情完整正文仍走 `get_commit_detail`（`%B`）。

### 3.3 操作实现（`common/git/operations/log_query.rs` 新文件）

复用 `GitTransport`（`run_git`）；参数构建抽**纯函数**（同文件 `build_log_args(&CommitLogQuery) -> Result<Vec<String>, AppError>` + `build_count_args`）供单测：

1. **校验（在命令层/operations 入口各一道，核心在 operations 纯函数）**
   - `revision`：trim；空 → `HEAD`；拒绝以 `-` 开头、含空白/控制字符；
   - `path`：`validate_repo_relative_path(&transport, repo_root, &path)`（红线 8；可复用现有函数签名）；
   - `author/search/since/until`：trim 空→ignore；拒绝 `\n\r\0` 控制字符；
   - `limit`：clamp `1..=100`；`skip` 由调用方给非负整数。
2. **日志参数**
   ```
   git log --format=%H%x00%h%x00%an%x00%aI%x00%s%x00%D%x00%P
     --decorate=full --topo-order
     [--grep=<search> --fixed-strings --regexp-ignore-case]  // 说明子串
     [--author=<author>] [--since=<since>] [--until=<until>]
     -n <limit> [--skip=<skip>] <revision> [-- <path>]
   ```
   解析复用 `parsers::parse_commit_log_output`（已有 refs 过滤/结构化）。
3. **提交号搜索**：`search` 命中 `/^[0-9a-fA-F]{4,40}$/` 时，先 `git rev-parse --verify --quiet <search>^{commit}`；
   - 解析成功：作为单提交结果返回（若指定 `revision`，先 `git merge-base --is-ancestor <hash> <revision>` 判定可达；不可达 → 空页 `total=0`）；
   - 解析失败/非 hex：走 `--grep` 说明过滤。
   > 语义固定：hash 形态**优先按提交号**匹配，不与说明 grep 做 OR；其它筛选（author/date/path）在 hash 命中时忽略（单提交结果），在 PRD 验收中覆盖。
4. **总数**：`git rev-list --count <同样的过滤参数> <revision> [-- <path>]`；与 `git log` 共用过滤参数构造，避免两边漂移。
5. **ref tree**：
   ```
   git for-each-ref --format=%(refname)%00%(refname:short)%00%(objectname) refs/heads refs/remotes refs/tags
   git branch --show-current
   ```
   解析：按前缀分 locals/remotes/tags；过滤 `refs/remotes/*/HEAD` 符号引用（否则出现 origin/HEAD 重复）；排序：locals 按名称、remotes 按名称、tags 按版本降序或字典序（实现时统一 `sort`，写测试）。
6. **authors**：`git log --format=%an [--skip? no] <revision>` 去重排序；空仓库返回 `[]`（注意大仓库用 `git log --format=%an` 可能慢：可加 `--no-merges`? 保持包含全部作者；后续可缓存，本任务先单次查询 + 产品级缓存 per (workspace, revision) 于 hook）。
7. **branches containing**：`git branch --all --contains <hash> --format=%(refname:short)`；剔除 `HEAD` 重复项、去重；空数组合法。

### 3.4 兼容性
- 既有 `get_commit_log` 不动（Git Control History tab 继续用）；新命令独立、向后兼容。
- 错误沿用 `AppError`；命令层不做静默兜底（空数组仅表示合法空结果，非错误）。

---

## 4. 前端设计

### 4.1 文件布局（单文件 ≤300 行）

```
src/features/git/
  api/gitApi.ts                        + 4 个 invoke 封装
  components/log-page/
    GitLogPanel.tsx                    面板主体：Island 外壳（Header/拖拽）+ 状态编排 + 数据 hooks
    GitLogActivityRail.tsx             活动栏
    GitLogRefSidebar.tsx               搜索 + 分组
    refTreeUtils.ts                    纯函数：buildRefTreeHierarchy/filterRefTree
    GitLogToolbar.tsx                  搜索 + 4 筛选 + 计数 + 刷新
    filterUtils.ts                     纯函数：日期预设→since、search 规范化、计数文案
    CommitRowsList.tsx                 虚拟列表 + 键盘 + 滚动
    CommitRow.tsx                      单行
    CommitDetailPane.tsx               详情容器
    CommitDetailHeader.tsx             标题/正文折叠/作者/元信息
    CommitFilesSummary.tsx             文件汇总 + 折叠
    CommitFileList.tsx                 文件列表（多选/活动/变更条）
    fileChangeUtils.ts                 纯函数：汇总、变更条比例、类型图标
    CommitDetailHintBar.tsx            底部提示条
  hooks/log-page/
    useGitRefTree.ts                   拉 ref tree（workspace 门控）
    useCommitLogQuery.ts               过滤查询/分页/刷新/防抖/过期丢弃
    useCommitBranches.ts               contains 分支（随 selectedHash）
    useLogFileSelection.ts             单/多选/焦点状态
    useLogKeyboardNav.ts               ⌘F/Tab/↑↓/Enter（仅挂载/可见时）
    useLogDiffOpen.ts                  打开单/合并 diff（不关闭面板）
  components/gitlog/commitGraphLayout.ts / commitGraphCurves.ts / CommitGraph.tsx
                                       参数化 GraphMetrics（默认保持旧行为）
src/shared/hooks/useDragResize.ts      （从 features/runner/hooks 上提共享）
src/app/dock/wrappers/GitLogPanelWrapper.tsx
src/features/status-bar/items/GitLogItem.tsx
```

- `features/git/index.ts` 门面导出 `GitLogPanel`（app wrapper 只经门面 import，避免跨 feature 直引内部路径）；
  **不在** feature 内部经 `index.ts` 自环。
- 组件文件均 ≤300 行；`GitLogPanel` 只做 Island 外壳 + 装配，子区域各自成文件。

### 4.2 命令层接线
- `src/shared/types/activeProject.ts` 的 `ProjectCommands` 增加：
  ```ts
  getGitRefTree(): Promise<GitRefTree>;
  queryCommitLog(query: CommitLogQuery): Promise<CommitLogPage>;
  getGitLogFilterOptions(revision?: string | null): Promise<CommitLogFilterOptions>;
  getCommitBranches(commitHash: string): Promise<string[]>;
  ```
- `features/git/api/gitApi.ts` 新增 4 个 invoke；`features/project/hooks/use-active-project/commandFactory.ts` 委托（纯委托，不写第二份 invoke）。
- 测试：`commandFactory.test.ts` 补 4 条参数断言。
- 面板挂载时 `PanelHost` 已确保只挂当前占用者；`PanelHost` 不传 props，wrapper 内部 `useActiveProject` 拿 commands。

### 4.3 状态与数据流

`GitLogPanelWrapper`（薄，零 props）：
- `useActiveProject()` → `project`, `commands`, `connectionContext`, `worktreePath`；
- `useActiveWorkspaceKey(project?.id ?? null)` → `workspaceKey`；
- 空态：无项目 / 非 git 显示占位；正常时渲染 `<GitLogPanel projectId commands workspaceKey connectionContext checkoutPath />`；
- 不处理关闭：Header × 直接 `useBottomPanelStore.closePanel(projectId, 'git-log')`。

`GitLogPanel` 本地状态（组件随面板关闭卸载，重开重新初始化；`workspaceKey` 变化时 reset）：
```
filters: { revision: string | null, searchInput: string, search: string (debounced),
           author: string | null, datePreset: 'all'|'today'|'7d'|'30d'|'90d', path: string | null }
selectedHash: string | null
activeFilePath: string | null
selectedPaths: ReadonlySet<string>
focusZone: 'commits' | 'files'
windowExpanded: boolean (正文折叠)
```
派生/请求：
- `useGitRefTree(commands, enabled, workspaceKey)` → `{ tree, loading, error, refresh }`；
- 初始 `revision`：`null`（HEAD），UI 显示 `branch: tree.current_branch ?? 'HEAD'`；点击树叶子设 `revision = 短名`；
- `useCommitLogQuery({ commands, enabled, workspaceKey, revision, search, author, since, until, path })`：
  - `search` 防抖 250ms（输入 → debounce）；其它筛选变化立即触发；
  - `skip=0` 第一页请求；请求序号 `seqRef` 递增，响应回来时 `seq !== seqRef.current` 丢弃（防串台/竞态）；
  - `loadMore(skip = commits.length - 1)` 追加 + 按 hash 去重；`has_more` 以服务端为准；
  - 返回 `{ commits, total, loading, loadingMore, error, hasMore, refresh, loadMore }`；
  - `commands/workspaceKey/filters` 变化自动重置 commits + selectedHash 回落；
- `selectedHash`：当结果到达且当前 selected 不在列表中，选第一条（无结果则 null）；
- `useCommitDetail(commands, selectedHash)`（复用现有 hook：detail + files + loading/error）；
- `useCommitBranches(commands, selectedHash, enabled)`；
- `useLogFileSelection(files, activeFilePath, selectedPaths, focusZone)`：
  - click → `activeFilePath=path; selectedPaths=new Set([path])`；
  - meta/ctrl click → toggle path in set（活动文件跟随最后一个选中；若空则清空）；
  - `openSelectedPaths` → 单选路径或 selectedPaths 数组传给 `useLogDiffOpen`；
- `useLogKeyboardNav`：仅 `active` 时挂 window keydown；输入控件/可编辑元素聚焦时跳过；负责 `⌘F`、列表 `↑↓/J/K`、`Tab` 焦点区切换、文件 `↑↓/Enter`；阻止默认行为仅针对本视图激活且焦点在视图内。

### 4.4 图谱参数化（`commitGraphLayout.ts` / `commitGraphCurves.ts` / `CommitGraph.tsx`）
- 新增：
  ```ts
  export interface GraphMetrics { rowHeight: number; dotCenterY: number; branchSpacing: number; nodeRadius: number; }
  export const DEFAULT_GRAPH_METRICS: GraphMetrics = { rowHeight: ROW_HEIGHT, dotCenterY: DOT_CENTER_Y, branchSpacing: BRANCH_SPACING, nodeRadius: NODE_RADIUS };
  export const LOG_PAGE_GRAPH_METRICS: GraphMetrics = { ...DEFAULT_GRAPH_METRICS, rowHeight: 28, dotCenterY: 14 };
  ```
  - `computeLayout` 不依赖 metrics（只算行列）；
  - `nodeXY/rowCenterY/mergeCurveEnd/curvePath/computeRowMaxX` 增加可选 `metrics = DEFAULT_GRAPH_METRICS` 参数（或接受 metrics 对象），`CommitGraph` props 增加 `metrics?: GraphMetrics`；
  - 现有调用方不传 → 结果逐字节等价（旧单测全绿是回归证明）。
- 单行页复用 `<CommitGraph commits={commits} metrics={LOG_PAGE_GRAPH_METRICS} selectedHash hoveredHash .../>` 作为 overlay，行高 28，行文字左内边距 `computeRowMaxX(commits, LOG_PAGE_GRAPH_METRICS)[row] + TEXT_AFTER_DOT_GAP + 额外间距`。
- 虚拟滚动：泛化 `gitlog/virtualScroll.ts` 纯函数增加 `rowHeight` 参数（默认 32）；新增通用 `useFixedVirtualScroll({ rowCount, rowHeight, overscan })`（或复用现有 `useVirtualScroll` 的测量/滚动逻辑抽共享），新页使用 rowHeight=28；不在新页写第二套 window 计算。

### 4.5 打开 diff（`useLogDiffOpen`）
- 复用 `useSingletonDiff` 的 tab 身份/更新逻辑，但需支持**文件子集**：
  - 在 `useSingletonDiff` 的 `openCombined`/`refreshOpenDiff` 增加可选 `selectedFiles?: CommitFileChange[]`（默认全量 `files`，既有调用不受影响）；
  - 单选路径走 `openFileInDiff(path)`；多选（>1）走 `openCombined(firstSelected, selectedFiles)`；
  - diff 在主工作区 tab 打开并激活（现有 `editorStore.addTab/activateTab` 行为），**不切换 appView、不关闭底部 Git 日志面板**；
  - `useSingletonDiff` 现有 `refreshOpenDiff` 在 commit/files 变化时刷新已打开的 singleton diff；新面板同样遵循（即使面板重新打开，若 diff tab 仍打开也不受影响）。
- `DiffView` 的 `combinedFiles` 已有渲染支持（现有 `useSingletonDiff` 产出的 DiffTabData）；不改 DiffView 协议。

### 4.6 渲染性能与可访问性
- 列表虚拟化 + memo 行组件（`React.memo(CommitRow)`，props 原语化；避免每次 render 新建 callback 导致全行重渲染）；
- 图 SVG overlay 独立 `React.memo(CommitGraph)`；hover 状态单独下沉避免整表重渲染（沿用现有 hoveredHash 模式）；
- 文件列表 memo；多选 Set 变化只重渲染受影响行（用 `selected` boolean 传入）；
- ARIA：搜索 input `aria-label`，树用 `role="tree"/treeitem`（可访问名称），列表 `role="listbox"/option` + `aria-selected`，快捷键提示用 `<kbd>`。

---

## 5. 测试与验证策略

| 层 | 用例 |
| --- | --- |
| Rust 纯函数 | `build_log_args` 过滤组合 / limit cap / 拒绝非法 revision/path/控制字符 / hash 形态判定；`parse_ref_tree` 分组与过滤 origin/HEAD；`parse_commit_branches` 去重 |
| Rust 操作 | 复用 `common/git/operations/tests.rs` 临时仓库夹具：过滤（author/date/path/grep）、分页 skip/limit、total、hash 搜索、ref tree 计数、branches contains |
| 前端纯函数 | `buildRefTreeHierarchy`（`feature/x` 分组/排序/过滤）、`filterUtils`（日期预设→since、计数文案）、`fileChangeUtils`（汇总/变更条比例/图标映射）、虚拟滚动 rowHeight 参数、`computeRowMaxX` 自定义 metrics |
| 前端 hooks | `useCommitLogQuery`：防抖、分页去重、过期响应丢弃、workspace 重置、无结果清选中；`useLogFileSelection`：单选/多选/清空；键盘映射 |
| 组件 | `GitLogItem`（显隐/高亮/`togglePanel(projectId,'git-log')`）；`GitRefSidebar`（折叠/搜索/点击）；`GitLogToolbar`（筛选回调/⌘F/清除/计数）；`CommitRowsList`（虚拟窗口/选中/键盘）；`CommitDetailPane`（正文折叠/文件多选/双击）；`GitLogPanel`（Island 外壳/高度拖拽/关闭 → `closePanel`）；`PanelHost`/`fixedPanelRegistry` 集成（占用即挂载） |
| 变异验证 | 去掉请求 seq 守卫 → 竞态/过期用例红；去掉分页 hash 去重 → 重复 key/图布局用例红；去掉 path 校验 → 拒绝用例红；去掉 `GitLogItem` 的 git 守卫 → 非 git 用例红；去掉 `BottomPanelId`/registry entry → 面板无法挂载 |
| 验收 | `pnpm check:quick`；手测清单见 `implement.md` Step 8 |

---

## 6. 风险与回滚

- **大仓库性能**：`rev-list --count` + `for-each-ref` + filtered log 在本地/SSH 延迟可能高；缓解：分页 limit 50、搜索防抖 250ms、请求序号丢弃、ref tree/authors 按 workspace 缓存于 hook（组件内 ref）；E2E 用 500+ 提交仓库测一遍。
- **路径/参数注入**：参数数组 + 纯校验函数单测；path 严格过 `validate_repo_relative_path`；revision 拒绝 `-` 开头。
- **图几何回归**：metrics 默认值保证旧页零变化，旧 `commitGraph.test.ts` 全量必须绿；新增 metrics 用例。
- **键盘冲突**：`⌘F` 仅在 Git 日志面板挂载（=可见）且非输入态时拦截；不全局劫持编辑器/主工作区快捷键（`useLogKeyboardNav` 单测断言卸载/输入态不响应）。
- **底部单槽互斥**：打开 Git 日志会替换 Console/Debug/Problems 的占用（既有 `bottomSlice` 行为，不是回归）；状态栏入口高亮沿用 owner 判据。
- **共享 hook 上提**：`useDragResize` 移到 `shared/hooks/` 时保持 runner 行为/测试不变（纯搬迁 + import 更新）。
- **回滚**：后端新命令与前端新面板独立，可按 Step 粒度回退；移除 `GitLogItem` registry entry + `BottomPanelId`/`fixedPanelRegistry` entry 即恢复原状；不动既有 `get_commit_log`/Git Control 契约。

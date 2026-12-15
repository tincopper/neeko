# 执行计划：Git 日志面板（状态栏入口）

> 本任务当前处于 **Phase 1 · Plan**：功能分析（`prd.md`）+ 原型分析（`prototype.md`）+ 技术设计（`design.md`）
> 已完成，等评审确认后再 `python3 ./.trellis/scripts/task.py start .trellis/tasks/12-15-git-log-panel` 进入 Phase 2。
>
> TDD 强制：每步先写失败测试 → 单个测试文件跑确认 Red → 实现 → 确认 Green。
> 开发中只跑**单个**测试文件；收尾跑一次 `pnpm check:quick`。commit message 用英文。

---

## Step 0 · 后端契约与纯函数（Rust）

- [ ] `src-tauri/src/common/types.rs` 新增 `GitRefEntry/GitRefTree/CommitLogQuery/CommitLogPage/CommitLogFilterOptions`（`#[derive(Debug, Clone, Serialize, Deserialize)]`，字段 snake_case；`CommitLogQuery` 的 Option 字段 `#[serde(default)]`），`src-tauri/src/project/types.rs` re-export；
- [ ] `src-tauri/src/common/git/operations/log_query.rs`：
  - 纯函数 `build_log_args` / `build_count_args` / `validate_query_inputs`（revision 拒 `-` 前缀与控制字符；author/search/since/until 拒控制字符；limit clamp `1..=100`）；
  - `is_hex_search(search) -> bool`；
  - 解析 `for-each-ref` 输出（按 refs/heads / refs/remotes / refs/tags 分组，过滤 `refs/remotes/*/HEAD`）；
  - `parse_commit_branches`（去重、剔除 `HEAD`）。
- [ ] **Red**：在 `common/git/operations/tests.rs` 或新 `log_query_tests` 写单测：
  - 默认参数仅 `log --format ... --decorate=full --topo-order -n 50 HEAD`；
  - 每个过滤组合（grep/author/since/until/path）都出现对应参数且顺序稳定；`path` 在 `--` 后；
  - `limit=0/1000` clamp；`revision="-x"` / 含换行 → Err；`search` 含控制字符 → Err；
  - hex 判定：`fbb2bc3` true、`release` false、`abc` (<4) false、40 位 false/true 边界；
  - ref tree 分组 + origin/HEAD 过滤 + 排序；
  - branches 去重 + 剔除 HEAD。
- [ ] **Green**：实现并通过；`cargo test --manifest-path src-tauri/Cargo.toml log_query`（或对应过滤名）。
- [ ] 变异验证：删掉 revision 校验 → 非法参数用例必须红；删掉 origin/HEAD 过滤 → 分组用例红。

**验证**：`cargo test --manifest-path src-tauri/Cargo.toml log_query`

---

## Step 1 · 后端操作与命令注册（Rust）

- [ ] `operations::get_git_ref_tree`（`for-each-ref` + `branch --show-current`）；
- [ ] `operations::query_commit_log`：
  - hash 形态 `search` 先用 `git rev-parse --verify --quiet <q>^{commit}`；命中且 revision 非空时 `git merge-base --is-ancestor <hash> <revision>` 判定可达；命中返回单提交 + `total=1/has_more=false`；
  - 非 hash 走 `--grep --fixed-strings --regexp-ignore-case`；`total` 由 `rev-list --count` 同参数计算；`has_more = skip + commits.len() < total`；
  - 复用 `parsers::parse_commit_log_output`；
- [ ] `operations::get_git_log_filter_options`（authors 去重排序）；
- [ ] `operations::get_commit_branches`（`branch --all --contains`）；
- [ ] 命令层 `src-tauri/src/git/commands/history.rs` 新增 4 个 `#[tauri::command]`：只做 `resolve_workspace_target` + 必要路径校验调度（path 校验在命令层按现有 `get_commit_file_diff` 先例传 `&t, repo.root()`，operations 入口再校验一次或在命令层一次完成——保持与现有 history 命令一致）；
- [ ] `src-tauri/src/lib.rs` 的 `neeko_invoke_handler!` 显式加入 4 个命令；
- [ ] **Red/Green**：临时仓库集成测试（复用 `operations/tests.rs` helper）：
  - 过滤：`--author`、`--since/--until`、`--grep`、`-- path` 各命中正确提交；
  - 分页：`skip=2,limit=2` 与 `total` 一致，末页 `has_more=false`；
  - hash 搜索：完整/短 hash 命中；指定 revision 外 hash 返回空页；
  - ref tree：locals/remotes/tags 计数；detached HEAD 时 `current_branch=null`；
  - branches contains：包含当前分支名；
  - 走 `GitTransport`（若测试夹具用本地 transport 即可）。
- [ ] 变异验证：去掉 hash 优先级判定 / has_more 计算 → 对应用例红。

**验证**：`cargo test --manifest-path src-tauri/Cargo.toml git::`（或定向测试名）

---

## Step 2 · 前端 API / 类型 / commands 接线

- [ ] `src/shared/types/git.ts` 新增设计 §3.2 类型（snake_case）；`features/git/types.ts` re-export；
- [ ] `features/git/api/gitApi.ts` 新增 4 个 invoke 封装；
- [ ] `src/shared/types/activeProject.ts` `ProjectCommands` 新增 4 方法；`features/project/hooks/use-active-project/commandFactory.ts` 纯委托；
- [ ] **Red**：`commandFactory.test.ts` 补 4 条（参数 workspace/query 透传断言）。
- [ ] **Green**：实现 + 类型检查。

**验证**：`pnpm vitest related src/features/project/hooks/use-active-project/commandFactory.ts`

---

## Step 3 · 图几何参数化 + 虚拟滚动泛化

- [ ] `commitGraphLayout.ts`/`commitGraphCurves.ts` 增加 `GraphMetrics` 与默认值；`nodeXY/rowCenterY/mergeCurveEnd/computeRowMaxX` 接受可选 metrics；`CommitGraph.tsx` props 增加 `metrics?`；默认不传时输出与原实现等价；
- [ ] `virtualScroll.ts` 纯函数增加 rowHeight 参数（默认 32）；新增通用 fixed 行高虚拟滚动 hook（可在 `gitlog/` 或 shared hooks；不复制 window 计算）；
- [ ] 共享拖拽 hook：把 `features/runner/hooks/useDragResize.ts` 上提到 `src/shared/hooks/useDragResize.ts`（同步 `DebugPanel` / 测试 import；删旧文件），供底部 Git 日志面板复用；旧 runner 测试全绿；
- [ ] **Red**：`commitGraph.test.ts` 新增 metrics=28/14 下节点中心 Y、行采样、曲线端点用例；`virtualScroll.test.ts` 新增 rowHeight=28 窗口/偏移用例；
- [ ] **Green**：实现；**旧用例全绿**（默认行为零漂移）。
- [ ] 变异验证：把 `dotCenterY` 改回 `rowHeight/2` → 对齐用例红。

**验证**：`pnpm vitest related src/features/git/components/gitlog/CommitGraph.tsx`

---

## Step 4 · 状态下沉：query / ref tree / selection / keyboard hooks

- [ ] `hooks/log-page/filterUtils.ts`：`datePresetToSince(preset, now)`（today/7d/30d/90d 返回 ISO；all→null）、`formatCommitCount(total, loaded?)`（≥500 → `500+ commits`）等；纯函数 100% 覆盖；
- [ ] `hooks/log-page/refTreeUtils.ts`：`buildRefTreeHierarchy(locals)` 按 `/` 分组（folder/branch 节点）、`filterRefTree(tree, query)`（大小写不敏感、命中自动展开）；纯函数测试；
- [ ] `useGitRefTree(commands, enabled, workspaceKey)`：加载/刷新/错误；workspace 变化重置；隐藏不拉；
- [ ] `useCommitLogQuery(...)`：防抖 250ms、立即筛选、分页 `skip=loaded-1` + hash 去重、`seqRef` 过期丢弃、workspace 重置、`hasMore`、`refresh`、`loadMore`；
  - **Red**：hook 测试（mock commands deferred）：乱序响应丢弃、分页去重、防抖只发一次、workspace 切换清空；
- [ ] `useCommitBranches`（随 selectedHash 拉取，隐藏/空跳过）；
- [ ] `useLogFileSelection`：单击替换、⌘/Ctrl 单击 toggle、活动文件跟随、空选区处理；测试全路径；
- [ ] `useLogKeyboardNav`：`⌘F`、`↑↓/J/K`、`Tab` 焦点切换、文件 `↑↓/Enter`；输入框/不可见不响应；测试键盘事件；
- [ ] `useLogDiffOpen`：单选/多选打开 diff tab（**不退出/不关闭面板**）；测试断言 `editorStore` tab 数据（combinedFiles 子集）与面板仍可继续使用（无 appView 变更）。
- [ ] **变异验证**：去掉 seq 守卫 → 竞态用例红；去掉去重 → 重复/图用例红；去掉 input 聚焦守卫 → 键盘用例红。

**验证**：分别 `pnpm vitest related` 到对应 hooks/utils 文件。

---

## Step 5 · 组件：四区 UI

按 `prototype.md` 区域拆组件（每文件 ≤300 行；先写组件测试）：

- [ ] `GitLogPanel` 外壳：`div.shrink-0 mx-11 px-px pb-0.5 > Island(style height)`、顶缘拖拽把手（`useDragResize` + `neeko.gitLog.panelHeight`，默认 480/min 240/max 0.7 视口）、Header（图标 + `Git 日志` + 右侧 × → `closePanel(projectId,'git-log')`）；测试渲染/关闭/Tab 可访问性；
- [ ] `GitLogActivityRail`：侧栏折叠按钮 + 活跃引用图标（无死按钮）；
- [ ] `GitLogRefSidebar`：搜索框、分组计数、折叠、文件夹层级、当前分支 check/ahead-behind 徽标、点击回调；
- [ ] `GitLogToolbar`：搜索输入（placeholder/清除/Esc/⌘F 聚焦 ref）、revision/author/date/path 下拉（复用 DropdownMenu/AnchoredPopover）、计数、刷新；测试交互回调；
- [ ] `CommitRow` + `CommitRowsList`：单行布局、复用 `CommitGraph` overlay（metrics 28/14）、`computeRowMaxX` textLeft、avatar/refs/时间、选中/hover、虚拟窗口、无限滚动 sentinel、`↑↓` scroll into view；
- [ ] `CommitDetailPane`：`CommitDetailHeader`（正文折叠 `展开其余 N 行/收起`、hash 复制、父提交/所在分支）、`CommitFilesSummary`（`更改了 N 个文件 +A -D`）、`CommitFileList`（类型图标、增删、变更条、单选/⌘多选/双击）、`CommitDetailHintBar`（`Tab File list / Double-click Open diff / ⌘Click Multi-select`）；
- [ ] `fileChangeUtils.ts`：汇总、bar 比例（避免全 0 除）、扩展名→图标映射；纯函数测试；
- [ ] 组件测试：`@testing-library/react` 交互（筛选回调/树点击/行选中/文件多选/双击打开/键盘焦点切换）；mock `ProjectCommands`（组件级 mock invoke 或注入 commands 接口）。

**验证**：逐文件 `pnpm vitest related src/features/git/components/log-page/<file>.tsx`。

---

## Step 6 · 容器装配、入口与路由

- [ ] `GitLogPanel` 容器（`features/git/components/log-page/`）：状态（filters/selectedHash/activeFile/selectedPaths/focusZone/expanded）、workspace 变化重置、结果到达选中回落第一条、并发重复请求保护；面板挂载即可见（无 VisibilityScope 门控），关闭即卸载；
- [ ] `GitLogPanelWrapper`（`app/dock/wrappers/`，零 props）：`useActiveProject` + `useActiveWorkspaceKey`；空态占位或传 props 给 `GitLogPanel`；
- [ ] 底部面板槽：`BottomPanelId` 加 `'git-log'`；`app/panels/registry.ts` lazy 注册 `{ id:'git-log', placement:'bottom', Component: LazyGitLogPanelWrapper }`；无需改 `PanelHost`；
- [ ] `GitLogItem`（状态栏）：显隐守卫、active 高亮（`selectBottomPanelOwner === 'git-log'`）、`togglePanel(activeProjectId, 'git-log')`；`status-bar/registry.ts` 加 entry（right, order 25）；
- [ ] `features/git/index.ts` 门面导出 `GitLogPanel`（供 wrapper 经门面 import）；
- [ ] **Red/Green**：
  - `GitLogItem` 测试：无项目/非 git return null；点击 togglePanel 使 owner 变 `git-log`；active 高亮；
  - `fixedPanelRegistry` / `PanelHost` 集成测试：底部槽占用 `'git-log'` 时懒加载渲染面板；切回 `'problems'` 卸载；关闭按钮 `closePanel` 后卸载；
  - 集成测试：打开面板 → mock commands 返回 refs/log/detail/files → 默认选中第一条 → 双击文件打开 diff（断言 editorStore 创建/激活 diff tab，**面板仍挂载**）。
- [ ] 变异验证：删 `GitLogItem` 守卫 → 非 git 用例红；删 `fixedPanelRegistry` entry / `BottomPanelId` → 挂载用例红；让双击后关闭面板 → 集成用例红。

**验证**：`pnpm vitest related src/features/status-bar/items/GitLogItem.tsx src/app/panels/registry.ts`

---

## Step 7 · 规范同步与视觉收尾

- [ ] 确认用法：`features/git/index.ts` 门面、无跨 feature 内部直引、无新增全局 barrel、store 直导；`check_feature_firewall_coverage` / `check_component_size` 绿；
- [ ] 检查颜色全部走 tokens（`check_ui_style_tokens`）；
- [ ] 更新 spec：
  - `.trellis/spec/frontend/git-graph.md`：补充 `GraphMetrics` 参数化与单行行高（default 不变、单行页 28/14）；
  - `.trellis/spec/frontend/status-bar.md`：补充右簇动作项（toggle 底部面板）的实例说明（可选）；
  - `.trellis/spec/backend/git-domain.md`：记录过滤查询/ref tree/contains 新命令的契约与安全校验（revision/path）。
- [ ] 页面手测清单（真实仓库 + 500+ 提交）：
  - 状态栏入口打开底部面板（与 Console 同槽位，替换 Console/Problems/Debug）；顶缘拖拽调高并重启后保持高度；Header × 关闭后重开重新加载；
  - 面板打开时主工作区 tab 与右侧 Git Control History tab 可正常使用；
  - 分支/远程/标签切换、树搜索、文件夹折叠；
  - 说明/提交号搜索（大小写、前缀、无效 hash）、作者/日期/路径（文本输入 + 非法路径拒绝）组合、无结果清除；
  - 虚拟滚动/翻页无重复、图线连续且 dot 与单行文字对齐；
  - 详情正文折叠、文件增删统计与变更条、多选打开合并 diff（在主工作区 tab 打开并激活，**底部面板保持打开**）；
  - `⌘F`、`↑↓`、`Tab`、Enter、⌘单击；
  - 切 worktree / 切项目不串数据；WSL/SSH 项目可用（如环境具备）。

**验证**：`pnpm check:quick`

---

## Step 8 · 收尾

- [ ] 全量回归：`pnpm check:quick` 绿；如触及后端未跑全 `cargo test` 的部分，至少跑 crate 内相关模块测试（CI/push 兜底全量）；
- [ ] 评审 `prd.md` Acceptance Criteria 逐条勾选证据；
- [ ] commit（英文，Conventional Commits）：建议拆分：
  1. `feat(git): add backend queries for git log panel`（Step 0–1）
  2. `feat(git): add bottom git log panel and status bar entry`（Step 2–6）
  3. `docs(spec): document git log panel contracts`（Step 7，如独立）
- [ ] `python3 ./.trellis/scripts/add_session.py --title "Git log panel" --commit <hash>`；归档任务。

---

## 回滚点

- Step 1 之后：后端命令独立，可单独回退不影响既有功能；
- Step 4 之后：hooks/utils 纯新增；
- Step 6 之后：入口/面板可回退（移除 `GitLogItem` registry entry + `fixedPanelRegistry` entry + `BottomPanelId` 中的 `'git-log'` 即恢复原状）。

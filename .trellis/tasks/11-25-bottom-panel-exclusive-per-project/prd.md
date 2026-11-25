# 底部固定面板：单槽互斥 + 按项目记忆可见性

## 背景（实测症状）

1. **可叠加**：Console（Task Console）、Debug、Problems 三个底部固定面板会**同时**展开，上下堆叠。
   打开 Console 后再打开 Problems，Console 不会让位。
2. **跨项目泄漏**：在项目 A 打开某底部面板，切到项目 B 时该面板**仍然展开**（尽管 B 从未打开过它）；
   切回 A 才应恢复 A 自己的开合状态。

## 现状根因

- 三个面板各自持有一个**全局单布尔**开关：`taskStore.consolePanelOpen`、
  `debugStore.panelOpen`、`lspStore.problemsPanelOpen`。
- 互斥只在 `src/shared/utils/bottomPanelExclusive.ts` 里覆盖 **两个**面板（console ↔ debug），
  靠模块初始化时注册的 closer 回调在写入时互相「补刀」；Problems 完全没接入，反向的 closer
  也不关它。
- `PanelHost` 把 registry 里三个面板**全部平铺渲染**，各自 `if (!panelOpen) return null`，
  于是两个布尔同时为 true 就是两座岛叠着。
- 可见性状态没有项目维度，而数据侧已经按项目切分（console 会话按 `projectId` 过滤、
  diagnostics 按 `projectPath` 分槽、debug 按 `projectId` 投影）—— 于是出现「空面板仍展开」的错配。

## 需求

### R1 底部区域是**单槽**，同一时刻只有一个固定面板可见

打开任一面板（用户点状态栏、命令式流程自动打开、快捷键）都必须让其它面板让位 —— 不是靠
「打开 A 时顺手关 B」的补偿调用，而是**结构上只能有一个占用者**。

### R2 可见性按项目记忆

- 每个项目各自记住自己当前占用哪个底部面板（或都不占用）。
- 切换项目后，新项目的可见性**只由它自己的记忆决定**；从未打开过的项目 = 全部收起。
- 切回原项目时恢复它离开时的状态。

### R3 现有自动打开行为保持不变（除互斥语义外）

- 跑任务 / git 控制台 / LSP 日志 → 打开 console。
- Debug 启动、DAP 输出到达、启动失败 → 打开 debug（失败时定位到 console 页签）。
- `View Problem`（F2 / quickfix）→ 打开 problems。
- 关闭 console 最后一个 tab → console 收起（仅当该项目的会话清空时）。

### R4 状态栏入口语义不变

三个状态栏 item 的点击仍是「当前项目下开/关该面板」，高亮态反映「当前项目是否占用该面板」。

## 约束

- 不得保留第二份「面板是否打开」的副本：旧的三个布尔字段删除，而不是与新状态并存
  （`.trellis/spec/frontend/state-management.md`「同一事实只有一个表示」）。
- 新状态归 `shared/store/`（跨 task / runner / lsp 三域共享），不得让任一 feature store
  持有其它 feature 的面板可见性。
- 面板开合不持久化到 localStorage（重启后全部收起，与现状一致）。
- `debugStore.panelTab`（面板内部页签）不属于槽位占用语义，本轮不迁移。

## 验收标准

- [x] AC1：console 打开时点 Problems → 只剩 Problems 一座岛；反之亦然；Debug 参与同样互斥
      （三种两两组合 + 三者轮转，均只有一个面板可见）。
- [x] AC2：项目 A 打开 console → 切到 B（B 从未开过面板）→ B 无任何底部面板；
      切回 A → console 恢复展开。
- [x] AC3：项目 A 打开 console、项目 B 打开 problems，A↔B 来回切换各自恢复自己的面板，互不影响。
- [x] AC4：跑任务 / 启动 debug / `View Problem` 的自动打开仍生效，且落在**当前项目**上。
- [x] AC5：关闭 console 最后一个 tab 时面板收起；仍有其它会话时保持展开。
- [x] AC6：删除 `consolePanelOpen` / `panelOpen`（debug 槽位语义）/ `problemsPanelOpen`
      三个字段与 `bottomPanelExclusive.ts` 注册表机制，全仓 grep 无残留（测试夹具除外）。
- [x] AC7：`pnpm check:quick` 通过。

## 追加：全仓搜索排除构建产物（2026-11-25，本轮实测事故）

### 症状

AC6 的残留核查（`grep -rn -E "<已删符号>" src/ src-tauri/`）跑了 **25 分 53 秒**才结束，
全程无输出。用户以为进程卡死并主动中止。

### 根因

`src-tauri/target/` 有 **328,200 个文件 / 198 GB**、`node_modules/` 有 45,046 个文件。
`grep -r` 不读 `.gitignore`，逐字节扫过整个 `target/`。

### 已落地的规则

| 落点 | 内容 |
| --- | --- |
| `docs/best-practices/general.md` §6 | 规则全文：`rg` 为默认；`grep -r` 必须 `--include` + 限界源码子树；不确定规模先量；长任务包 `timeout` |
| `AGENTS.md`「业界最佳实践」 | 一段指针（root 体积已顶格，故压缩该章节腾出空间） |
| `.trellis/spec/guides/index.md`「修改前规则」 | 反例改写为 `rg`，并链到 §6 |
| `.trellis/spec/guides/code-reuse-thinking-guide.md`「第一步：先搜索」 | 同上 |
| `.agents/skills/neeko-check/SKILL.md` 维度 B | 新增「搜索/脚本卫生」审查项 |
| `.agents/skills/trellis-check/SKILL.md` §B | 搜索示例改为 `rg` + 正确 grep 形态 |
| `tools/guards/checks/check_search_scope_excludes_build_outputs.py` | **机器判据**：文档代码块里的 `grep -r .` / `src/ src-tauri/` / `find .` 命中即红 |
| `tools/guards/ledger/invariants.json` | 不变量 `search-scope-excludes-build-outputs`（guard + test + prose 三档） |

### 判据设计取舍（为何只判文档）

「执行者当次是否给了限界」是运行时命令行，静态扫描看不到 → 归 `prose` + AI 复审。
但**文档里的范本**会被逐个会话照抄，危害更大：本仓三处「修改前先搜索」的示例原本全是
`grep -r "<x>" .` —— 规则与示例自相矛盾。因此护栏只钉这一档，可判定且高杠杆。

护栏上线即抓到 `docs/best-practices/general.md` 自己反例块里漏标的一行（证明判据有判别力）。

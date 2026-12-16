# Implement: console/debug 面板路径跳转与多语言统一解析

> 前置阅读：`prd.md`、`design.md`、`research/vscode-console-links.md`；遵循 TDD
> （Red → Green → Refactor），单个测试文件验证红绿，收尾只跑一次 `pnpm check:quick`。

## 0. 准备

- [ ] 读 `.trellis/spec/frontend/index.md`、`navigation-goal.md`、`state-management.md`、
      `quality-guidelines.md`，`unit-test/frontend-testing.md`、`mock-strategies.md`。
- [ ] 确认现有 `src/features/task/utils/__tests__/consoleLinks.test.ts` 与
      `src/features/runner/components/__tests__/DebugPanel.test.tsx` 基线全绿（按需单跑）。

## 1. 纯解析层（shared）

- [ ] **Red**：新建 `src/shared/utils/console-links/__tests__/parse.test.ts`，覆盖：
  - 通用后缀：`src/main.rs:10:2`、`src/main.rs:10`、`src/main.rs(10,2)`、`src/main.rs[10:2]`、
    `src/main.rs(10)`；
  - Go 栈：`\t/abs/proj/file.go:21 +0x30`（行号正确、不把 `+0x30` 纳入 link）；
  - Java 栈：`at com.foo.Bar.baz(Foo.java:21)`（裸名 + 行号）；带目录 `at x(Foo.java:21:3)`；
  - Rust panic：`thread 'main' panicked at src/main.rs:2:5:`；
  - Python traceback：`File "/a b/x.py", line 21, in foo`（含空格路径）；
  - C/C++ 诊断：`x.c:10:3: error: ...`、`x.c(10,3): error ...`；
  - 无行号路径：`/repo/src/a.ts`、`./src/a.ts`、`../src/a.ts`、`src/a.ts`、
    `C:\repo\src\a.ts`；
  - 边界：URL `http://x/a.ts:1` 不生成文件链接；尾标点（`.`/`]`/`,`）不纳入；裸 `Foo.java`
    无行号不生成候选；重叠仲裁（后缀规则优先于无后缀路径）；`start/end` 精确切分。
- [ ] **Green**：实现 `src/shared/utils/console-links/types.ts`、`rules.ts`、`parse.ts`
      （规则 id/priority/命名组按 design §2；URL 排除；重叠贪心；尾标点处理）。
- [ ] **Refactor**：抽取候选仲裁/区间构造 helper；确认无嵌套量词回溯风险。

## 2. 工作区索引 loader 抽取（quick-open）

- [ ] **Red**：为 `fileIndex`/loader 新增测试（`fileIndexLoader.test.ts` 或并入
      `src/features/quick-open/__tests__/`）：
  - 按 `workspace.key` 缓存 `read_dir_tree` 结果，同 key 并发只发一次 IPC；
  - 失败返回 `[]`；
  - `matchUniqueByBasename`：唯一命中返回相对路径；0 个/多个返回 null。
- [ ] **Green**：抽取 loader（从 `quickOpenStore.ts::loadFileIndex` 提到可复用模块并加缓存/
      in-flight 去重），`quickOpenStore` 改调用它；新增纯函数 `matchUniqueByBasename`。
- [ ] 跑 `quick-open` 既有测试确认不回归。

## 3. Session（校验 + 打开动作，quick-open）

- [ ] **Red**：新建 `src/features/quick-open/__tests__/consoleLinkSession.test.ts`（mock
      `invoke` 的 `read_file_stat` / `read_dir_tree`，mock `openProjectFile` 验激活参数）：
  - 相对路径、绝对路径（工作区内）→ 校验后返回 `filePath/absolutePath/line/column`；
  - 工作区外绝对路径 → `null`；
  - `read_file_stat` 失败（不存在）→ `null`；
  - 裸文件名唯一命中 → 解析；无匹配 / 同名多义 → `null`；裸名无行号 → `null`；
  - worktree 激活时用 `activeWorkspaceSession` / `activeWorkspaceRootOf` 当前单元；
  - 同一候选重复 resolve 命中缓存（`read_file_stat` 只调一次）；
  - `activate`：有行号传 `line/column`；无行号不传 line（交给 `openProjectFile` 默认值）；
  - `reveal` 调 `revealInFileManager(absolutePath)`。
- [ ] **Green**：实现 `src/features/quick-open/console-links/session.ts`（缓存 Map 上限 500），
      在 `src/features/quick-open/index.ts` 导出 `createConsoleLinkSession`。
- [ ] **Refactor**：确保归一全部走 `canonicalFsPath` / `relativeToRootOrNull`（无裸字符串形态重写，
      不触发 `check_path_identity_scope`）。

## 4. 适配器（shared）

- [ ] **Red**：`src/shared/utils/console-links/__tests__/xterm.test.ts`
  - provider 回调仅包含 `session.resolve` 成功的 span（异步 resolve 后回调）；
  - modifier + mousedown 命中链接 → `session.activate` 且 `preventDefault`；
  - 普通 mousedown 且 `plainClickReveal` → `session.reveal`；未开该选项 → 不动作；
  - 未命中 span / resolve 为 null → 不调用 activate/reveal；
  - disposer 后不再响应。
- [ ] **Green**：实现 `src/shared/utils/console-links/xterm.ts`
      （`installXtermConsoleLinks`，几何映射沿用旧 `consoleLinks.ts` 算法）。
- [ ] **Red**：`src/shared/components/__tests__/ConsoleLinkText.test.tsx`
  - 解析成功且 `session.resolve` 成功后渲染可点击链接；
  - modifier 点击调用 `activate`；普通点击不拦截、不调用 activate；
  - resolve 返回 null 时保持纯文本；
  - text 变化/卸载时取消陈旧异步 setState。
- [ ] **Green**：实现 `src/shared/components/ConsoleLinkText.tsx`（按 design §4）。

## 5. 面板接线

- [ ] **Task Console**：修改 `src/features/task/components/TaskConsoleOutput.tsx` 使用
      `createConsoleLinkSession`（@/features/quick-open）+ `installXtermConsoleLinks`
      （@/shared/utils/console-links/xterm，`plainClickReveal: true`），cleanup disposer；
      删除 `src/features/task/utils/consoleLinks.ts` 与旧测试（其覆盖已迁至 xterm 适配器测试）；
      确认 `TaskConsoleOutput.test.tsx` 不回归（`MockTerminal.registerLinkProvider` 保持兼容）。
- [ ] **Debug Console**：为 `DebugConsolePane` 增加 `projectId/projectPath` props（由
      `DebugPanel` 提供），用 `createConsoleLinkSession` + `ConsoleLinkText` 替换纯文本行渲染；
      保持颜色/字体/滚动/空状态行为。
- [ ] **Red→Green**：新增 `DebugConsolePane` 测试（或扩 `DebugPanel.test.tsx`）：
  - mock invoke `read_file_stat` 成功后，包含路径的行渲染出链接；
  - Cmd/Ctrl+click 调用 `openProjectFile`（mock）并带正确 line/column；
  - plain click 不调用打开；不存在路径保持纯文本；
  - 既有 Debug Console 渲染测试不回归。

## 6. 验证与收尾

- [ ] 目标测试单跑通过后，收尾只跑一次：`pnpm check:quick`（静态 + 相关单测；不得逐文件重复
      跑全量门禁）。
- [ ] 确认护栏相关：`check_path_identity_scope` 无需新增台账条目；
      `src/features/runner/__tests__/architecture.test.ts` 通过；ESLint 防火墙无新违规。
- [ ] 按需更新 `.trellis/spec/frontend/`（记录 console 链接三层抽象与规则扩展点，如有新约定）
      并在 `design.md`/任务 notes 记录偏差。
- [ ] `python3 ./.trellis/scripts/add_session.py --title "console/debug 面板路径跳转" --commit "<hash>"`
      记录会话；**不要主动提交代码**（由用户确认）。

## 风险点 / 回滚

- 改动集中：新增 `shared/utils/console-links/*`、`shared/components/ConsoleLinkText.tsx`、
  `features/quick-open/console-links/*`；修改 `quickOpenStore.ts`（索引 loader）、
  `quick-open/index.ts`、`TaskConsoleOutput.tsx`、`DebugConsolePane.tsx`、`DebugPanel.tsx`。
- 删除旧文件 `src/features/task/utils/consoleLinks.ts` + 其测试；若回滚需一并恢复。
- 无后端/IPC 契约变更；`read_file_stat` 既有命令复用。


## 变更追加（用户复议 Q3：外部文件支持与 VS Code 一致）

- [x] 后端新增外部只读通道：`common/file/external.rs`（绝对路径判定 / `probe_regular_file` / `read_external_file` 512 KiB 上限）、
      `file/commands.rs` 命令 `read_external_file_content` / `probe_external_file`、`lib.rs` 注册、前端 `fileApi.ts` 封装。
- [x] `session.ts`：工作区外绝对路径经 `probeExternalFile` 校验，返回 `readOnly: true` 链接；`activate` 分支到
      `openExternalReadOnlyFile`（`quick-open/openFile.ts`：只读 tab，tab 身份 `sourceIdentityOf` 与读取地址
      `canonicalFsPath` 分离，支持 JDK 缓存路径）。
- [x] 测试：`external.rs` 单测 + `session.test.ts` 外部探测/激活 + 新增 `openExternalFile.test.ts` +
      `DebugConsolePane.test.tsx` 外部路径点击；`pnpm check:quick` 与 `cargo test` 目标单测通过。

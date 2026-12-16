# console/debug 面板路径跳转与多语言统一解析

## Goal

Task Console 与 Debug Console 中输出的文件路径（附带行号/列号时）可被识别并点击跳转：
- 有行号 → 打开编辑器并定位到对应行（列）；
- 无行号 → 打开对应文件。

路径识别基于**统一抽象**，能覆盖 Go / Java / Rust / Python / C/C++ 等常见错误、栈回溯、编译诊断格式，并为后续语言扩展预留数据化扩展位。

## Background / Confirmed Facts

- **Task Console** 使用 xterm：`src/features/task/components/TaskConsoleOutput.tsx` 调用
  `src/features/task/utils/consoleLinks.ts::setupConsoleLinks`。现有实现只有一条 `FILE_PATH_REGEX`，
  仅支持 `path(line,col)` / `path[line:col]` 括号后缀；测试注释明确写明裸 `path:10:2` 不捕获
  （`src/features/task/utils/__tests__/consoleLinks.test.ts`）。没有文件存在性校验，不处理
  `~` / `file://` / 平台路径，且逻辑位于 `task` feature 内部。
- **Debug Console** 是纯 DOM 文本列表：`src/features/runner/components/DebugConsolePane.tsx`，
  目前没有任何链接识别与点击跳转。
- **已有文件打开入口**：`src/features/quick-open/openFile.ts::openProjectFile({ projectId,
  filePath, line?, column? })` 已处理 workspace 身份（`sourceIdentityOf`）、worktree 键空间、
  已开 tab 复用 + `navigateGoal`、语言扩展屏障；`src/features/runner/navigate.ts::openSourceAtLine`
  处理带外部只读通道的停点/用户意图跳转（不适用于 Task Console 无会话外部路径）。
- **已有存在性/寻址能力**：`src/shared/api/fileBytes.ts::readFileStat(workspace, path)` 走
  `WorkspaceSession` 地址（Local/WSL/SSH 通用，`FileAccessScope::InProject` 强制工作区内）；
  `src/features/file/api/fileApi.ts::fileExists(path)` 仅宿主本地 stat。
- **已有文件索引**：`src/features/quick-open/fileIndex.ts::flattenFilePaths` +
  `quickOpenStore.ts::loadFileIndex`（`readDirTree(activeWorkspaceSession(projectId), null, 12)`）。
- **语言插件契约**：`src/features/runner/languages/contract.ts` 已有 `LanguageModule` 表驱动模型，
  通用层不得按 `languageId` 分支（红线 15 / `runner/__tests__/architecture.test.ts` 护栏）。
- **VS Code 参考实现**：调研记录见 `research/vscode-console-links.md`
  （Debug Console 的 `LinkDetector` 与 Terminal 的 `terminalLinkParsing` / `terminalLocalLinkDetector`）。

## Requirements

- R1 路径识别：Task Console 与 Debug Console 均能识别文件路径及可选 `line` / `column`；
  至少覆盖 `path:line:col`、`path:line`、`path(line,col)`、`path[line:col]`、`path(line)` 以及
  Go / Java / Rust / Python / C/C++ 常见输出格式（含缩进行与行尾附加信息如 ` +0x3a8`）。
- R2 跳转语义：有行号时打开编辑器并定位到行/列；无行号时只打开文件。路径解析需基于项目/工作区
  根，路径身份走现有 `FileRef`/`WorkspaceSession` 规则，不得自造归一（红线 12）。
- R3 统一抽象：解析层为纯函数（输入行文本 → 链接区间与 `path/line/col`），
  xterm 与 DOM 只是两个渲染/交互适配器；不复用两套正则。
- R4 语言扩展：语言特有格式作为**声明式规则数据**注册（统一规则表描述格式，不按 `languageId`
  分支），通用引擎不出现语言分支。
- R5 有效性：可点击链接须经过文件系统存在性校验；不存在或为目录时不产生误导性跳转。
  **工作区内**路径走 workspace-scoped `readFileStat`（强制 `InProject`，覆盖 Local / WSL / SSH）；
  **工作区外绝对路径**（如 Go 标准库 `/opt/homebrew/...`、JDK 缓存）走 `probeExternalFile`，
  存在则以**只读 tab** 打开（VS Code 式，虚线/只读不可保存），读取走独立外部只读通道（上限 512 KiB）。
  非绝对路径不进入外部通道；外部文件不提供写入/保存能力。
- R6 交互：跳转统一用 `Cmd/Ctrl + Click` 打开编辑器并定位（有行号跳行列，无行号只开文件）。
  普通点击不跳转：Debug Console 保留文本选择/复制，Task Console 保留现有的「普通点击在文件管理器
  reveal」行为（现有测试不回归）；链接有 hover 可见反馈。
- R7 裸文件名解析：无目录的裸文件名（如 Java 栈 `Foo.java:21`）通过工作区文件索引按 basename
  **唯一匹配**解析；无匹配或匹配到多个同名文件时不生成链接。无行号的裸文件名不生成链接（防误配）。

## Acceptance Criteria

- [ ] Task Console 对 `path:line:col` / `path:line` / Java 栈 `at pkg.Cls.fn(File.java:21)` /
      Go 栈 `/abs/file.go:21 +0x30`（行首带缩进）/ Rust `path:2:5` / Python traceback 等格式
      识别出链接并映射正确行列。
- [ ] Debug Console 对上述格式同样识别并可点击跳转。
- [ ] 带行号 `Cmd/Ctrl+Click` 后目标编辑器 tab 打开并定位到正确行/列；无行号点击打开文件不定位行。
- [ ] 普通点击不触发编辑器跳转：Task Console 仍 reveal in file manager，Debug Console 保留文本选择。
- [ ] 不存在的路径不产生可点击跳转；目录不当作文件打开。
- [ ] 工作区外绝对路径（存在）以只读 tab 打开并定位行列（不新增写入能力）；不存在/目录不生成链接。
- [ ] 裸文件名（如 `Foo.java:21`）在工作区索引唯一匹配时跳转到对应文件行；无匹配或多义时不生成链接。
- [ ] worktree 激活时跳转仍落 worktree 键空间（沿用现有 `navigateGoal` 行为）。
- [ ] 纯解析函数单测覆盖各语言格式与边界；xterm/DOM 适配器各有行为测试。
- [ ] 架构护栏（语言分支检查、路径身份检查）通过。

## Out of Scope

- 不支持工作区外文件的编辑/保存（外部文件 channel 只读，上限 512 KiB）；不扩展 DAP 外部只读通道。
- 不改动 DAP 栈帧/断点的现有跳转链路（`navigate.ts` / `stackFrames.ts`），仅复用其能力。
- 不做通用 Markdown/富文本链接渲染。
- 不改 `terminal` feature 的 `terminalLinks.ts`（后续可迁到同一抽象）。
- 不支持 `~` home 展开与 `file://` URI 解析（非需求必需，留待后续）。

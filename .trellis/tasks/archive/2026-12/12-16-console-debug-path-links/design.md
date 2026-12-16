# Design: console/debug 面板路径跳转与多语言统一解析

## 1. 架构与模块边界

三层单向依赖（对齐 `research/vscode-console-links.md` 的三段结构）：

```
[声明式规则数据 + 纯解析函数]  src/shared/utils/console-links/
        ↓ 输入：单行文本；输出：ConsoleLinkSpan[]（区间 + path + line/col）
[解析结果校验 / 打开动作]      src/features/quick-open/console-links/
        ↓ 依赖：workspace-scoped readFileStat + 工作区文件索引 + openProjectFile
[渲染 / 交互适配器]            src/shared/utils/console-links/xterm.ts
                                src/shared/components/ConsoleLinkText.tsx
        ↓ 由调用方注入 ConsoleLinkSession（port）
  TaskConsoleOutput (task) / DebugConsolePane (runner)
```

为什么解析与动作分居两处：

- `shared/` 不得 import features（防火墙），所以纯解析与两个适配器放 shared；解析器只依赖零项目状态的纯函数与 xterm 类型。
- 动作层必须用 `quick-open` 的工作区文件索引与 `openProjectFile`（已有唯一文件打开入口，跨 feature 已被广泛经门面消费：search / lsp / git / symbol-nav），因此解析校验 session 放 `features/quick-open/console-links/session.ts`，经 `@/features/quick-open` 门面导出 `createConsoleLinkSession`。这样 `task` 与 `runner` 都只依赖既有 feature 门面，不新增跨域耦合方向（task↛runner）。

## 2. 纯解析层（shared）

文件：

- `src/shared/utils/console-links/types.ts`
  ```ts
  export interface ConsoleLinkSpan {
    start: number;   // 0-based, inclusive
    end: number;     // 0-based, exclusive
    text: string;    // line.slice(start, end)
    path: string;    // 原始路径（未归一，交给 fileRef 归一）
    line?: number;
    column?: number;
    ruleId: string;
  }
  export interface ConsoleLinkRule {
    id: string;
    pattern: RegExp;   // global; named groups: path, line?, column?, link?
    priority: number;  // 数字越大越优先
  }
  ```
- `rules.ts`：`CONSOLE_LINK_RULES: readonly ConsoleLinkRule[]`，**声明式数据**，按优先级分组：

  | 优先级 | 规则（id 语义） | 覆盖格式 |
  | --- | --- | --- |
  | 100 | `python-traceback` | `File "/path/x.py", line 21, in foo`（路径可含空格，link 仅引号内路径） |
  | 90 | `generic-suffix-colon` | `path:line:col` / `path:line`（Go 栈 `\t/abs/x.go:21 +0x30`、Rust panic `src/main.rs:2:5`、clang `x.c:10:3: error`） |
  | 90 | `generic-suffix-bracket` | `path(line,col)` / `path(line:col)` / `path[line:col]` / `path(line)` / `path[line]`（MSVC 诊断、旧 consoleLinks 兼容格式） |
  | 70 | `bare-filename-with-line` | 无目录裸文件名 + 行号后缀：`(Foo.java:21)`、Java 栈 `at pkg.Cls.fn(Foo.java:21)`；**必须带行号**才产生候选 |
  | 30 | `generic-path-no-suffix` | 带目录分隔符与扩展名的路径（绝对/相对/`./`/`../`/`C:\...`），允许无行号 |

  规则模式统一支持 POSIX 与 Windows 形态（不引入 OS 参数，避免目标 OS 选择错误）：
  - 路径字符类排除空白、`<>?"|*`、末尾标点；路径段可含 `-_.$@()[]{}` 等；
  - 正则避免嵌套量词回溯（VS Code 的 `terminalLinkParsing` 教训）；
  - `link` 命名组 = 下划线区间（缺省为整 match），`path` = 真实路径原文（不含行号后缀/引号）。这使 Go 的 ` +0x30` 不进入链接、Java 的括号不在路径里、Python 的 `, line 21, in fn` 不在下划线内。
- `parse.ts`：`parseConsoleLinks(text: string): ConsoleLinkSpan[]`（纯函数）
  1. 先收集 URL 区间（`https?://` 等），任何与 URL 重叠的候选丢弃；避免 `http://x/a.ts:1` 被当文件路径。
  2. 逐规则执行 global regex，产出候选：`start/end` 取 `link` 组（通过 `match[0].indexOf(link)` 定位），`path/line/column` 取命名组，解析为整数。
  3. 重叠仲裁：按 `priority` 降序、`span 长度`降序、`start`升序排序后贪心保留不重叠候选；同规则内长后缀优先于其内部短路径。
  4. 尾部清洗：`generic-path-no-suffix` 裁掉尾部 `.,;:、)]'"` 等标点（`link` 已由规则收口，必要时二次 slice 不改变 `path`）。
  5. 输出按 `start` 升序。
  6. 裸文件名规则只在带行号时产生候选；解析不做 FS 访问（正确性由动作层校验兜底）。
- 新增语言格式 = 在 `rules.ts` 追加一条规则数据 + 解析测试；引擎与适配器零改动（满足 R4，无 `languageId` 分支；红线 15 与 runner 架构护栏不受影响）。

## 3. 校验 / 动作层（quick-open feature）

文件：

- `src/features/quick-open/console-links/fileIndex.ts`（或抽出 `fileIndexLoader.ts`）
  - 把 `quickOpenStore.ts` 中私有 `loadFileIndex(projectId)` 提为可复用 loader：按 `workspace.key` 缓存 + in-flight Promise 去重，失败返回 `[]`；`quickOpenStore` 改为调用它（保持行为，不重复 `readDirTree`）。
  - 纯函数 `matchUniqueByBasename(paths: readonly string[], name: string): string | null`：`basename(path) === name` 且恰有 1 条才返回，否则 `null`。
- `src/features/quick-open/console-links/session.ts`
  ```ts
  export function createConsoleLinkSession(ctx: {
    projectId: ProjectId;
    projectPath?: string;
  }): ConsoleLinkSession
  ```
  接口定义在 shared types（适配器只依赖 port）：
  ```ts
  export interface ResolvedConsoleLink {
    filePath: string;       // workspace 相对路径（已校验在工作区内且存在）
    absolutePath: string;   // canonical 绝对路径（reveal 用）
    line?: number;
    column?: number;
  }
  export interface ConsoleLinkSession {
    resolve(span: ConsoleLinkSpan): Promise<ResolvedConsoleLink | null>;
    activate(link: ResolvedConsoleLink): Promise<void>;
    reveal?(link: ResolvedConsoleLink): void;
  }
  ```
  **resolve(span)**（缓存键 = `${workspace.key}\0${span.path}\0${span.line ?? ''}\0${span.column ?? ''}`，session 内 `Map<string, Promise<...>>`，上限 500 条简单淘汰最旧）：
  1. 取当前上下文：`workspace = activeWorkspaceSession(projectId)`，`root = activeWorkspaceRootOf(projectId, projectPath ?? '')`（每次 resolve 时取当前值，worktree 切换后不落旧单元；与既有链接点击语义一致）。
  2. 裸文件名（`!/[/\\]/.test(span.path)`）：
     - `span.line === undefined` → `null`（防误配）；
     - `paths = await loadWorkspaceFileIndex(workspace)`（懒加载，首次触发一次 `readDirTree(workspace, null, 12)`）；
     - `relPath = matchUniqueByBasename(paths, span.path)`；`null`（无匹配/同名多义）→ `null`。
  3. 含目录路径：`canonical = canonicalFsPath(root, span.path)`（`shared/utils/fileRef`，红线 12 唯一归一入口）；
     - `relPath = relativeToRootOrNull(root, canonical)` 有值 → 工作区内，进入步骤 4；
     - 否则若原始路径是绝对形态（`/…`、`C:\…`、`C:/…`）→ 工作区外：`probeExternalFile(workspace, canonical)`（后端 `probe_external_file`：Local canonicalize+metadata / WSL·SSH `test -f`，目标环境由 WorkspaceSession 解析）为真则返回 `{ filePath: canonical, absolutePath: canonical, line, column, readOnly: true }`，否则 `null`；
     - 否则（相对路径但越界）→ `null`。
  4. 工作区内存在性校验：`await readFileStat(workspace, relPath)`（`shared/api/fileBytes`，WorkspaceSession 寻址、强制 `InProject`、Local/WSL/SSH 通用）；抛错/失败 → `null`。
  5. 返回 `{ filePath: relPath, absolutePath: canonicalFsPath(root, relPath), line: span.line, column: span.column }`。
  **activate(link)**：
  ```ts
  if (link.readOnly) {
    await openExternalReadOnlyFile({ projectId, filePath: link.filePath, line: link.line, column: link.column });
  } else {
    await openProjectFile({ projectId, filePath: link.filePath, line: link.line, column: link.column });
  }
  ```
  - 工作区内复用既有：`sourceIdentityOf` 身份、已开 tab 复用 + `navigateGoal`、语言扩展屏障、recent files。
  - 工作区外：`openExternalReadOnlyFile`（`quick-open/openFile.ts`）建 `readOnly: true` tab：
    tab 身份走 `sourceIdentityOf`（JDK 缓存路径归为 `jdt:/…` 与停点同身份），读取地址取
    `canonicalFsPath(root, rawPath)` 真实绝对路径；内容经 `readExternalFileContent`（后端
    `read_external_file_content` → `common/file/external.rs::read_external_file`：`Trusted` +
    `FileAddress::absolute(target)` + `max_bytes = 512 KiB` + binary detect；红线 4/8）；
    只读 tab 不可编辑/不进入保存流。
  - 无行号时两者均按既有默认（line=1, col=0）设 `navigateGoal` → 打开文件并定位首行。
  - 失败（文件被删/目录/读失败）在读取前/中抛出，不建 tab；调用方 catch 后 `console.error`。
  **reveal(link)**：`revealInFileManager(link.absolutePath)`（`@/features/file/api/fileApi` 直导 `api/` 白名单），供 Task Console 普通点击沿用现有行为；Debug Console 不提供 plain-click 动作。
- 后端外部只读通道（新增）：
  - `src-tauri/src/common/file/external.rs`：`is_absolute_external_path`（仅绝对路径）、
    `probe_regular_file`（Local canonicalize+metadata / WSL·SSH `test -f`，不抛错）、
    `read_external_file`（复用 `reader::read_file`，`FileAccessScope::Trusted`、`max_bytes=512KiB`、
    binary detect）；
  - `src-tauri/src/file/commands.rs` 两个薄命令 `read_external_file_content` / `probe_external_file`
    （`resolve_workspace_target` 解析 Local/WSL/SSH 目标环境后委派）；
  - `src-tauri/src/lib.rs` 注册；前端 `fileApi.ts` 封装；不在 `capabilities` 放开任意 fs。
- `src/features/quick-open/index.ts`：导出 `createConsoleLinkSession`（公开门面）。

## 4. 渲染 / 交互适配器（shared）

- `src/shared/utils/console-links/xterm.ts`
  ```ts
  export function installXtermConsoleLinks(
    term: Terminal,
    session: ConsoleLinkSession,
    options?: { plainClickReveal?: boolean },
  ): () => void; // disposer: remove mousedown listener
  ```
  - **下划线 provider**：`term.registerLinkProvider({ provideLinks(bufferLineNumber, cb) })`：读 xterm buffer 行文本 → `parseConsoleLinks` → 对每个 span `session.resolve` → 仅保留解析成功的 span，回调 xterm links（`range` 沿用现有 1-based `x` 换算；`activate: () => {}` 空实现，真实激活由手动 mousedown 处理，避免 read-only terminal 的 xterm 内部激活问题）。
  - **手动 mousedown**：沿用现有 `.xterm-rows` 几何算法映射到 buffer line + column；命中 span 时同步 `preventDefault/stopPropagation`，再异步 `session.resolve(span)`：
    - `Cmd/Ctrl`（`metaKey || ctrlKey`）→ `session.activate(resolved)`；
    - 普通点击且 `plainClickReveal && session.reveal` → `session.reveal(resolved)`（Task Console 保留现有 reveal in file manager）；
    - 解析失败（不存在/工作区外）→ 不动作；
    - 未命中任何 span → 不拦截事件（保留默认选择/终端行为）。
  - 返回 disposer 移除 mousedown 监听（TaskConsoleOutput cleanup 调用）。
  - 已知沿用限制：xterm 超过列宽换行的逻辑行只按单个 buffer line 映射（现有实现同款，不在本次扩范围）。
- `src/shared/components/ConsoleLinkText.tsx`
  ```tsx
  interface Props { text: string; session: ConsoleLinkSession | null; }
  ```
  - `parseConsoleLinks(text)` 以 `useMemo` 缓存；`useEffect` 对候选逐个 `session.resolve`（cancelled 标志防陈旧 setState）；已解析结果存入 `Map<span index, ResolvedConsoleLink>` state。
  - 渲染：按 span 切分文本片段；已解析的 span 渲染为链接元素（hover 下划线 + pointer，`title` 提示 `Cmd/Ctrl+Click 打开`；用可聚焦元素满足 a11y，Enter/Space 也可激活）；未解析/解析失败保持纯文本。
  - 点击：仅 `metaKey || ctrlKey` 调用 `preventDefault` + `session.activate(resolved)`（catch 后 `console.error`）；普通点击不拦截、不调用 activate（文本选择/复制保留）。
  - 解析结果复用 session 缓存：同一路径多行（栈回溯/编译重复行）只发一次 IPC。

## 5. 调用方接线

- **Task Console** `src/features/task/components/TaskConsoleOutput.tsx`
  - 移除 `setupConsoleLinks` 引入；在终端创建 effect 内：
    ```ts
    const session = createConsoleLinkSession({ projectId: run.projectId, projectPath: run.projectPath });
    const disposeLinks = installXtermConsoleLinks(term, session, { plainClickReveal: true });
    ```
    cleanup `disposeLinks()`。`@xterm/addon-web-links` URL 行为保留。
  - 删除 `src/features/task/utils/consoleLinks.ts`（及旧测试），xterm 适配器测试迁至 shared。
- **Debug Console** `src/features/runner/components/DebugConsolePane.tsx`
  - Props 增加 `projectId: ProjectId | null`、`projectPath: string`（父级 `DebugPanel` 传 `projectId` 与选中会话/项目路径；无 projectId 时不做链接）。
  - `const session = useMemo(() => projectId ? createConsoleLinkSession({ projectId, projectPath }) : null, [projectId, projectPath])`。
  - 每行文本渲染改为 `<ConsoleLinkText text={line.kind === 'in' ? \`› ${line.text}\` : line.text} session={session} />`；颜色/字体/滚动不变。

## 6. 兼容性 / 权衡 / 风险

- **红线 12（路径身份）**：新代码不写 `replace(/\\/g...)` 等形态重写；归一全走 `canonicalFsPath` / `relativeToRootOrNull` / `sourceIdentityOf`；`check_path_identity_scope` 台账无需新增条目。
- **防火墙**：shared 模块不 import features；适配器只依赖 session port；`quick-open` 门面新增导出；task/runner 经门面消费，无跨 feature 深导。
- **红线 15 / 架构护栏**：语言格式是 `rules.ts` 数据表，引擎与 runner 通用层无语言分支；`runner/__tests__/architecture.test.ts` 不触及。
- **IPC 成本**：校验与索引加载均懒执行（hover / DOM 行解析时），session 缓存 + 索引按 workspace 缓存 + in-flight 去重。
- **无行号跳转语义**：复用 `openProjectFile` 默认 line=1 col=0（打开并定位首行），不新增导航入口；已开 tab 会被带到行 1，符合「点击无行号文件链接」预期。
- **目录误判**：`readFileStat` 不返回 is_dir；靠扩展名规则 + 索引只含文件 + 打开失败不建 tab 兜底。
- **索引深度**：裸文件名解析受 `readDirTree(..., 12)` 深度限制；更深文件无匹配 → 不生成链接（安全降级）。
- **回滚**：无数据/schema 变更；后端新增 2 个只读命令（可随 commit revert）；回滚前端时恢复 `consoleLinks.ts` 与 `DebugConsolePane` 原渲染并移除外部只读通道注册。

## 7. 测试策略

| 层 | 测试文件 | 覆盖 |
| --- | --- | --- |
| 纯解析 | `src/shared/utils/console-links/__tests__/parse.test.ts` | 各语言格式、行列提取、区间精确、重叠仲裁、URL 排除、尾标点、裸名必须带行号、Windows/POSIX 路径 |
| 索引/session | `src/features/quick-open/console-links/__tests__/session.test.ts`、`.../fileIndexLoader.test.ts`、`.../openExternalFile.test.ts` | 相对/绝对/工作区外探测（存在/不存在）、裸名唯一/歧义/无匹配、worktree 键空间、缓存去重、activate 传参（有/无行号、外部只读）、reveal 路径、外部只读 tab（jdt 缓存路径身份/读取地址分离） |
| 后端 | `src-tauri/src/common/file/external.rs` 单测 | 绝对路径判定、Local 探测文件/目录/缺失/相对路径、Local 只读读取、相对路径拒绝 |
| xterm 适配器 | `src/shared/utils/console-links/__tests__/xterm.test.ts` | provider 仅返回解析成功链接、modifier 点击 activate、plain 点击 reveal / no-op、未命中不拦截 |
| DOM 适配器 | `src/shared/components/__tests__/ConsoleLinkText.test.tsx` | 异步解析后渲染链接、modifier 点击 activate、plain 点击不触发、未解析纯文本 |
| 面板集成 | `src/features/task/__tests__/TaskConsoleOutput.test.tsx`、`src/features/runner/components/__tests__/DebugPanel.test.tsx` / 新增 `DebugConsolePane.test.tsx` | 接线后既有行为不回归 + Debug Console 链接可点 |

Mock 约定（`.trellis/spec/unit-test/mock-strategies.md`）：组件/适配器测试 mock `@tauri-apps/api/core` 的 `invoke`（`read_file_stat` / `read_dir_tree`），不 mock 解析纯函数；session 测试 mock `openProjectFile` 仅验证激活参数、其余走真解析。

## 8. 执行与验证

- 收尾只跑一次 `pnpm check:quick`；TDD 红绿阶段仅跑单个测试文件（如 `pnpm vitest run src/shared/utils/console-links/__tests__/parse.test.ts`）。
- 完成后按 Phase 3.3 把「console 链接三层抽象 / 规则数据扩展点」写入 `.trellis/spec/frontend/` 相关规范（若实施中发现新约定）。

# Show Git commit author information in the editor

## Goal

在代码编辑器中显示当前代码行的 Git 提交归属，帮助用户不离开编辑器就能了解谁提交了这行代码以及对应的提交信息，展示参考 VS Code / GitLens。

## Confirmed facts

- 编辑器使用 CodeMirror 6，现有 `src/features/editor/git-change/` 提供相对 HEAD 的行级变更状态与 Decoration 渲染链路。
- Git 历史数据已有 `CommitEntry` / `CommitDetail` 类型与 transport-aware `GitTransport` 操作，但尚无 editor 行级 blame/author 读接口。
- Git 命令必须通过统一 `GitTransport` 支持 Local、WSL、SSH；前端 IPC wrapper 必须留在 git feature 的 `api/`。
- 编辑器文档是非受控 CodeMirror 文档；光标状态由编辑器视图同步，扩展配置需保持稳定，动态展示数据不能加入 extensions memo 触发重配置。
- 既有源码行变更高亮任务将 blame/author 装饰列为独立范围，本任务可以在其上新增能力，但不得改变现有变更高亮语义。
- 保存前会经 `flushEditorAsync` 把 CodeMirror 文档同步到 store；外部修改在 dirty tab 上先置 `externallyModified`，由用户选择 reload 或保留编辑。

## Requirements

- 仅在光标所在行显示 Git blame 注释，不为每行持续渲染作者信息。
- 行尾主信息显示作者身份与相对提交时间；悬浮提示提供提交摘要、完整时间及短哈希。
- 必须按编辑器所属 Workspace（主仓或 worktree）和当前文件读取，避免跨工作树混用。
- 支持 Local、WSL、SSH 三种项目环境；仓库外文件、无 Git 历史或无法归属的行应平稳隐藏/退化。
- 读取操作不修改文件、索引或 Git 仓库状态；不影响现有编辑、保存和 Git 变更高亮行为。
- 未保存编辑期间隐藏 blame 注释；保存成功后使用已保存磁盘版本重新读取，避免 CodeMirror 缓冲区行号与磁盘 blame 行号错位。外部文件修改尚未 reload 或保留编辑确认前也隐藏。
- MVP 无单独设置开关；仅在可显示源码的文本编辑器中启用，预览、二进制、超大文件和不可归属行不显示。

## Out of scope

- 每行显示 blame / 作者信息；只显示光标所在行。
- 未保存缓冲区的 blame、修改行内的新行归属推测、提交历史面板改造、编辑器设置开关。
- 不修改文件内容、索引、提交历史或现有行级变更高亮的语义。

## Acceptance Criteria

- [x] 干净且已提交的文件中，只有光标所在行末显示作者与相对提交时间；hover 可见提交摘要、完整时间和短哈希。
      （`git-blame/__tests__/gitBlame.test.ts`：文案 / tooltip 字段 / 仅一行有 widget）
- [x] 光标移至另一行后显示对应 blame，旧行注释立即移除；滚动/编辑器重建时不会显示其他文件或其他 Workspace 的数据。
      （同文件：选择迁移 + 无对应行零渲染 + reconfigure 回归；hook 按 `workspace_key` 定址）
- [x] dirty 或 externally modified 文件隐藏 blame；保存/reload 后基于落盘文件重读并恢复，且 dirty 前的异步响应不得覆盖新状态。
      （`useFileEditorGitBlame` 三条 false 门控；`useGitBlameEditor` 世代令牌丢弃 in-flight）
- [x] 未跟踪文件、空文件、无 HEAD 提交、无 blame 行和 Git 查询失败时隐藏注释，不阻断编辑器操作。
      （后端 `NO_BLAME_PATTERNS` → 空 Vec；鉴权/网络上浮；前端失败即清空）
- [x] Local、WSL、SSH 使用统一 GitTransport 与同一 blame 语义，worktree 隔离正确。
      （命令走 `state.resolve_workspace_target` + `GitTransport::run_git`，无裸进程调用；argv 由
      `operations/blame.rs` 单测钉住。WSL/SSH 未做端到端实机验证，仅共用同一代码路径）
- [x] 单元测试覆盖 blame 解析、line 限定、CodeMirror 注释渲染/更新、dirty gate 与过期响应；现有编辑器与 Git 变更高亮测试保持通过。
      （`cargo test blame` 13 例；前端 31 例；`pnpm check:quick` 34 条护栏全绿；`pnpm test` 全量绿）

## Verification

| 判据 | 结果 |
| --- | --- |
| `cargo test --manifest-path src-tauri/Cargo.toml blame` | 13 passed |
| `pnpm vitest run src/features/editor/git-blame src/features/editor/hooks/__tests__/useGitBlameEditor.test.ts src/features/editor/hooks/__tests__/useFileEditorGitBlame.test.ts src/styles/__tests__/gitBlameWidget.test.ts` | 31 passed |
| `pnpm check:quick` | 34 条护栏全绿（含 eslint / tsc / fmt / clippy） |
| `pnpm test` | 前端全量 + Rust 全量通过 |

**变异验证（断言真的能红）**：

- 去掉 `useGitBlameEditor` 派发前的世代判据 → 「dirty 前的 in-flight 响应」用例红；
- 把「当前行查找」改成 `rows[0]` → 「只有当前行 / 选择迁移」用例红；
- 把解析器的 `self.author?` 改成 `unwrap_or_default()` → 「缺 author 丢弃」红；
- 去掉 `!isDirty` → 「dirty 时隐藏」红；删 `white-space: nowrap` → 样式用例红。

**修复记录（2026-12-13 实机反馈「没有显示」）**：门控曾写成 `previewMode === 'source'`，
而 `useFileEditorState` 的 `previewMode` 是**记住的偏好**（代码文件默认 `'preview'`），于是普通
代码文件的 blame 从未启用。现判据改为 `canEdit && !isDirty && !externallyModified`；预览 / 译文
下 CodeMirror 未挂载，视图引用为空天然不拉取。回归：`FileEditor.compose.test.tsx` 新增
`initialPreviewMode: 'preview'` 的代码文件仍显示 blame 的用例（修复前红、修复后绿）。

**已知缺口（如实登记）**：WSL / SSH 的 blame 未做端到端实机（同一 `GitTransport::run_git` 路径，
附带统一错误分类）；窄栏下注释按 `max-width: 40ch` 省略，完整内容在原生 title 中。

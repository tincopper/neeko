# 插入当前按激活输入端口仲裁

## Goal

状态栏 Prompts 与 Insert Prompt 对话框的插入不再写死终端（或只写死 agent），改为插入到**当前激活的输入框**：焦点所在输入端口 → 焦点普通文本控件 → 布局激活端口（agent-composer → 代码编辑器 → 终端）；都没有时显式降级。

## Requirements

- **R1 仲裁顺序（「插入当前」的唯一实现）**：新增 `shared/inputs/activeInput.ts::insertIntoActiveInput(sessionKey, text): boolean`：
  1. 焦点所在已注册插入端口（`resolvePortAtFocus`）→ 调其 `insert(text)`；返回 `false` 继续下一级；
  2. 焦点所在普通文本控件（`focusedTextControl()`）→ `execCommand('insertText')` 真落地才算成功；
  3. 本 session 内 `isActive()` 为真的已注册端口，按 `agent-composer` → `code-editor` → `terminal` 顺序逐个试，首个 `insert()` 返回 `true` 的胜出；
  4. 以上都没有落地 → 返回 `false`（调用方降级 / 提示）。
  - 只考虑本 session 的端口；非激活（后台 tab）端口不参与；不复用 pointer 级。
  - 端口的 `isActive()` 判据改用 `selectCurrentTabId`（`lastTabActivation` 指向且存活的 tab 优先，覆盖中心 / dock / pinned；无则回落 `selectActiveTabId`）—— 只用 `selectActiveTabId` 会漏掉默认停靠右栏的 agent-chat / 终端。
  - 与 `useFileDrop.arbitrate()` 的 ②③④⑤⑥ 同序同判据（无指针级），不新造一套端口/激活口径。
- **R2 上下文能力**：`TerminalInsertApi` 新增 `insertToCurrentInput?: (text: string) => boolean`；`ProjectView` 注册时现取 `activeProject` → `activeWorkspaceSession(id).key` → `insertIntoActiveInput`，异常返回 `false`。
- **R3 状态栏 Prompts**：点击行 / Enter 选择 prompt 后走 `insertToCurrentInput`；成功静默；失败 toast 可见提示（不再是「无活动终端」）；不再强制激活/切到终端 tab（删除 `revealTerminalTab` 及其依赖）。
- **R4 Insert Prompt 对话框**：Enter / 左键点击 = 插入当前（`target: 'current'`）；Shift+Enter / 右键仍显式插入终端（`target: 'terminal'`）；title 与底部快捷键提示同步更新。
- **R5 `useInsertPromptToWorkspace` 支持 `'current'` 目标**：`insertToCurrentInput` 成功即返回；失败直接走 clipboard 兜底 + toast（不回落 agent 目标）。`PromptInsertTarget` 增加 `'current'`；`usePromptInsert` 对 `'current'` 同样解析 `{{variables}}`（去掉只枚举 `agent`/`terminal` 的旧条件）。
- **R6 选择器自身搜索框不得被当成目标输入框**：两个选择器（状态栏下拉、Insert Prompt 对话框）在打开前记住 `document.activeElement`，投递前 `rememberInsertFocus(el)` 登记给仲裁（单次消费；仲裁只认该元素、跳过实时焦点，再回落激活端口）。`PromptInsertDialog` 用 `flushSync` 同步关闭对话框后恢复焦点并投递（Radix 模态焦点陷阱否则挡住文本控件聚焦）。

## Acceptance Criteria

- [ ] 新增 `src/shared/inputs/__tests__/activeInput.test.ts`：焦点端口优先于 active 端口、端口返回 false 继续降级、聚焦文本控件落地、active 端口按 composer → editor → terminal 顺序、非激活端口不接、跨 session 不接、全失败返回 false。
- [ ] `useInsertPromptToWorkspace.test.ts` 新增 `'current'` 目标用例：成功零 toast / 不碰 clipboard；失败落 clipboard；能力缺失落 clipboard。
- [ ] `PromptsStatusSection.test.tsx` 改为断言 `insertToCurrentInput`；更新失败 toast 断言；删除终端露面相关用例；补「搜索框聚焦时 Enter 投递前先失焦」用例。
- [ ] `PromptDialogHost.test.tsx` 选择器左键/Enter 断言 `insertToCurrentInput`；补 Shift+Enter / 右键仍断言 `insertToTerminal`；断言投递时选择器搜索框已失焦。
- [ ] `usePromptInsert.test.ts` 补 `'current'` 目标的变量解析用例。
- [ ] 相关单测通过（实现完成前不自动运行 `pnpm check:quick`，等人工确认后运行）。

## Out of Scope

- Library 面板的 `Insert to Agent` / `Insert to Terminal` 菜单与 `useInsertPromptToWorkspace` 现有 `'agent'` / `'terminal'` 语义不改。
- 命令面板 recent prompts（`libraryActionProvider`）仍走 `insertToAgentInput`。
- 文件拖拽仲裁（`useFileDrop.arbitrate`）不改。
- 不改变 `PromptDialogHost` 的常驻挂载 / 变量表单流程。

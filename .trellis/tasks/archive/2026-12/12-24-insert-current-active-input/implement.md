# Implement — 插入当前按激活输入端口仲裁

## 顺序清单（TDD：先红后绿）

1. **仲裁纯函数（R1）**
   - 新增 `src/shared/inputs/__tests__/activeInput.test.ts`：焦点端口优先、端口 false 继续、聚焦文本控件、active 端口顺序（composer → editor → terminal）、非激活不接、跨 session 不接、全失败 false。
   - 跑该测试文件确认红。
   - 新增 `src/shared/inputs/activeInput.ts` 实现 `insertIntoActiveInput(sessionKey, text)`。
   - 跑该测试文件确认绿。

2. **上下文能力 + 注册（R2）**
   - `src/shared/contexts/TerminalInsertContext.tsx`：`TerminalInsertApi` 增 `insertToCurrentInput?: (text: string) => boolean`。
   - `src/app/components/ProjectView.tsx`：注册 `insertToCurrentInput`（现取 store → `activeWorkspaceSession(...).key` → `insertIntoActiveInput`，异常 `console.error` + false）。
   - 补/改 `TerminalInsertContext.test.tsx`（可选）与 ProjectView 注册断言（若测试结构允许，在 `ProjectView.center.test.tsx` 捕获 register 入参）。

3. **目标类型 + 工作区投递（R5）**
   - `src/shared/types/library.ts`：`PromptInsertTarget = 'agent' | 'terminal' | 'current'` + 更新注释。
   - `src/features/library/hooks/useInsertPromptToWorkspace.ts`：`'current'` → `insertToCurrentInput` 成功返回；失败走 clipboard；不回落 agent。
   - `src/features/library/hooks/usePromptInsert.ts`：变量解析对所有 target 生效（去掉仅 `agent`/`terminal` 的条件）。
   - 先补测试（`useInsertPromptToWorkspace.test.ts` 的 `'current'` 用例、`usePromptInsert.test.ts` 的 `'current'` 变量用例）确认红，再实现确认绿。

4. **Insert Prompt 对话框（R4 + R6）**
   - `src/features/library/components/PromptInsertDialog.tsx`：默认/Enter/左键 → `'current'`；Shift+Enter/右键 → `'terminal'`；`deliver` 先 blur 搜索框；更新 title 与底部提示。
   - 更新 `PromptDialogHost.test.tsx`：左键/Enter 断言 `insertToCurrentInput`；补 Shift+Enter / 右键断言 `insertToTerminal`；断言投递时搜索框失焦。

5. **状态栏 Prompts（R3 + R6）**
   - `src/features/status-bar/PromptsStatusSection.tsx`：`handleInsertPrompt` 走 `insertToCurrentInput`，失败 toast；`handleRowClick` 先 blur 搜索框再 `close(); insert(prompt, 'current')`；删除 `revealTerminalTab` 及其 imports；更新 chip title 与注释。
   - 更新 `PromptsStatusSection.test.tsx`：mock 从 `insertToTerminal` 换 `insertToCurrentInput`；更新 toast 断言；删除终端露面 3 条用例；补搜索框聚焦 Enter 投递前失焦用例。

6. **Spec 同步（Phase 3.3）**
   - `.trellis/spec/frontend/interaction-patterns.md`：插入端口模型节补「插入当前」仲裁（无指针级 + 仅 active 端口）与选择器搜索框 blur 契约。
   - 如需要，`.trellis/spec/frontend/status-bar.md` 补 Prompts chip 新行为一句。

7. **验证**
   - 只跑相关单测文件（vitest 单文件 / 相关目录）确认全绿。
   - **不自动运行 `pnpm check:quick`**：等用户人工确认后再跑。
   - 收尾：`task.py archive` 与 `add_session.py --no-commit` 合并 bookkeeping 提交；不主动提交业务代码（按仓库约定）。

## 回滚点

- 每个步骤独立成文件改动，可按文件回退；`PromptInsertTarget` 扩展向后兼容，旧 `'agent'`/`'terminal'` 路径不受影响。

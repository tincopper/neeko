# Design — 插入当前按激活输入端口仲裁

## 背景

现状两条「插入 prompt」入口都写死了目标：

- 状态栏 `PromptsStatusSection`：`api.insertToTerminal(prompt.content)`，成功后还 `revealTerminalTab` 把终端推到前台。
- `PromptInsertDialog`：Enter / 左键 → `target: 'agent'`（`insertToSessionAgent`：agent-chat composer 优先 → Agent CLI 终端）；Shift+Enter / 右键 → `target: 'terminal'`。

用户要求：插入当前不应写死终端，只要是**当前激活且是输入框**的面都能接。仓内已有现成的插入端口模型（`shared/inputs/insertPorts.ts` + `textControlPort.ts`，拖文件用）恰好表达这件事：端口由渲染方注册，自带 `isActive()` / `el` / `insert()`，成败由 `insert()` 返回值回答。

## 架构

```
shared/inputs/activeInput.ts（新增，唯一仲裁实现）
  insertIntoActiveInput(sessionKey, text): boolean
    ① resolvePortAtFocus(sessionKey)        // 焦点所在已注册端口
    ② focusedTextControl()                  // 焦点普通 <input>/<textarea>
    ③ portsOf(sessionKey, kind) 中 isActive() 的端口
       kind 顺序: agent-composer → code-editor → terminal
    全部 false → return false

shared/contexts/TerminalInsertContext.tsx
  TerminalInsertApi += insertToCurrentInput?: (text: string) => boolean

app/components/ProjectView.tsx（注册方）
  insertToCurrentInput(text):
    activeProject = useProjectStore.getState().activeProject
    → insertIntoActiveInput(activeWorkspaceSession(id).key, text)

消费方
  PromptsStatusSection  → api.insertToCurrentInput(prompt.content)
  PromptInsertDialog    → onInsert(prompt, 'current') → usePromptInsert
    → useInsertPromptToWorkspace: 'current' → api.insertToCurrentInput ?? clipboard 兜底
```

## 关键决策

1. **为什么复用插入端口而不是另写一套**：端口身份（sessionKey / el / isActive / PTY 或 editor 实例）只有渲染方持有；`insertPorts.ts` 已是全仓唯一登记点。新增的 `insertIntoActiveInput` 只是「无指针级 + 仅激活端口」的仲裁组合，复用 `resolvePortAtFocus` / `portsOf` / `focusedTextControl`，不碰 `useFileDrop`（其 ④⑥ 有非激活兜底与 `tried` 调试，语义不同，不强合并）。
2. **为什么 `'current'` 失败不回落 agent**：`insertToAgentInput` 会去挑后台 agent-chat / Agent CLI tab，与「当前激活」语义冲突。失败直接 clipboard + toast，与 `'agent'` 分支「没落地 → clipboard」的可见失败原则一致。
3. **为什么选择器投递前要 blur 自己的搜索框**：两个选择器打开时都会把焦点放到自己的搜索输入框；按 Enter 确认时 `document.activeElement` 仍是它，`focusedTextControl()` 会把它认成目标（把 prompt 插进搜索框）。点击行时 macOS WKWebView 的按钮不保证抢焦点，同样可能残留。投递前 `inputRef.current?.blur()` 让焦点回到 body，仲裁落到激活端口。
4. **为什么不保留 `revealTerminalTab`**：`terminal` 端口只有在它是布局激活 tab 时才会被 ③ 命中；焦点在终端端口时它本来就可见。插入不再需要切换 tab。
5. **`PromptInsertTarget` 扩展而非替换**：`'agent' | 'terminal'` 仍被 Library 面板与对话框的显式终端入口使用；新增 `'current'` 只改变这两处入口的默认/主路径。`usePromptInsert` 的变量解析条件改为无条件（所有 target 都解析 `{{variables}}`）。

## 兼容性与影响面

- `TerminalInsertApi` 新增可选字段，旧注册方（无该字段）→ 消费方按「不可用」处理（clipboard 兜底 / toast），不会静默。
- `useInsertPromptToWorkspace` 的 `'agent'` / `'terminal'` 行为逐字不变（现有测试保持绿）。
- `PromptDialogHost` / `VariableDialog` / `libraryStore` 不改。
- 状态栏 `PromptsStatusSection` 删除 `foregroundTerminalTab` / `activeTabIdOf` / `useEditorStore` / `activeWorkspaceSession` / `ProjectId` 依赖。

## 测试策略

- 纯仲裁：`src/shared/inputs/__tests__/activeInput.test.ts`（真实注册表 + jsdom DOM；`execCommand` 替身同 `useFileDrop.test.ts`）。
- 目标分发：`useInsertPromptToWorkspace.test.ts`（mock api）。
- 组件：`PromptDialogHost.test.tsx`、`PromptsStatusSection.test.tsx`、`PromptInsertDialog.test.tsx`（真实 `insertIntoActiveInput` + 注册端口 / 文本控件，断言投递落点）。
- `usePromptInsert.test.ts` 补 `'current'` 变量解析。
- TDD：先写失败用例再实现；只跑单测文件观察红绿，不自动运行 `pnpm check:quick`（等用户确认）。

## 实测修复（2026-12-24，用户反馈「还是提示没有可插入的输入框」）

1. **端口 `isActive()` 只覆盖中心激活组**：右侧 dock 里的 agent-chat（`docksNewTabs: true` 默认停靠右栏）/ 终端被 `selectActiveTabId` 判为非激活 ⇒ 仲裁跳过全部端口。修法：新增 `editorTabSelectors.selectCurrentTabId`（`lastTabActivation` 指向且存活的 tab 优先，覆盖中心 / dock / pinned；无则回落 `selectActiveTabId`），三处端口注册（`TerminalView` / `RichComposer` / `editorInsertPort`）改用它。
2. **选择器占着焦点**：状态栏下拉与 Insert Prompt 对话框打开后焦点在搜索框上（Radix 模态还把焦点锁在对话框内），实时焦点仲裁会把搜索框当目标 / 丢掉打开前聚焦的输入。修法：选择器打开前记住 `document.activeElement`（状态栏 chip 在 `mousedown` 捕获；对话框在 `open` 翻转的独立 effect 捕获），投递前 `rememberInsertFocus(el)` 登记，仲裁优先用该元素（端口 / 文本控件）并跳过实时焦点，再回落激活端口；`PromptInsertDialog` 用 `flushSync` 同步关闭对话框后恢复焦点再投递。
3. **HMR 提示**：`ProjectView` 的注册 effect 依赖稳定，开发期热更新不会重跑 → 旧注册对象没有 `insertToCurrentInput`；改完需刷新/重启 dev 应用。

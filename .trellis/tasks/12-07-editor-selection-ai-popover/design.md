# Design — 编辑器选中 AI 弹窗重设计

## 1. 边界与模块

```
editor 域（发起方）                                  agent-chat 域（接收方）          terminal 域（低层仲裁）
─────────────────────────────────────────────       ─────────────────────────       ─────────────────────
components/selectionAi/                              api/openChatTab.ts（已有）       components/terminalRouting.ts
  SelectionAiTrigger.tsx   紧凑胶囊                   api/deliverChatPrompt.ts（新）     + agentCliTabs(session)（新）
  SelectionAiPanel.tsx     展开面板                   hooks/usePendingPromptConsumer.ts  foregroundAgentChatTabs（已有）
  DispatchTargetPicker.tsx 目标/Agent/模型选择                                          insertToTerminalTarget（已有）
selectionAi/（纯逻辑，无 React）
  dispatchTarget.ts        目标 union + 候选枚举 + 默认目标解析
  dispatchSelectionAi.ts   按目标 switch 派发
store/selectionAiPrefs.ts  zustand persist 偏好（按 projectId）
```

依赖方向：editor → agent-chat `api/` / terminal 门面或 `api/`（防火墙允许直导 `api/`）；agent-chat、terminal 不反向依赖 editor。

## 2. 核心类型（Enum + match，策略集固定）

```ts
// 派发目标：策略集已知且固定 → discriminated union + 穷举 switch（AGENTS.md 开闭原则条款）
export type AiDispatchTarget =
  | { kind: 'cli-terminal'; tabId: string }              // 已打开的 Agent CLI 终端
  | { kind: 'chat-tab'; tabId: string }                  // 已打开的 Agent Chat tab
  | { kind: 'new-chat'; agentId: string; modelId: string | null }
  | { kind: 'new-cli'; agentId: string };                // 保留现有「打开 Agent 终端」能力，模型不可选

export interface SelectionAiPref {           // 按 projectId 持久化
  target: AiDispatchTarget;                  // 上次所选（tabId 可能已失效 → 解析期回落）
  newChat: { agentId: string; modelId: string | null };  // 新建 Chat 的上次 Agent/模型
  autoSend: boolean;                         // 默认 true
}
```

## 3. 数据流

1. 选区变化 → `useFileEditorState` 设置 `selectionLines` / `toolbarPos`（已有）→ 渲染 `SelectionAiTrigger`。
2. 点击胶囊或 ⌘K（CodeMirror keymap，仅选区非空时生效）→ host 状态 `aiPanelOpen = true` → 渲染 `SelectionAiPanel`。
   展开态提升到 host hook（⌘K 与点击是同一状态的两个入口，单一事实源）。
3. 面板打开时计算候选：`listDispatchTargets(session)` = `agentCliTabs(session)` + `foregroundAgentChatTabs(session)`
   （同一有序序列上 filter，**不自带 sort**，遵守 terminalRouting 唯一顺序口径）+ 两个「新建」项。
4. 默认目标：`resolveDefaultTarget(pref, candidates)` 纯函数：
   上次目标仍存在 → 用它；否则前台 CLI 终端；否则 `new-chat(pref.newChat)`。
5. 发送：`buildCodeMessage(action, ctx, question)`（不变）→ `dispatchSelectionAi(session, target, message, { autoSend })`：

| target.kind | 实现 | autoSend |
| --- | --- | --- |
| `cli-terminal` | `insertToTerminalTarget` 精确目标 + 回车提交（与现行为一致） | 不适用（恒发送） |
| `chat-tab` | `deliverChatPrompt(session, tabId, { text, autoSend })` | 生效 |
| `new-chat` | `openAgentChatTab(session, { agentId, data: { modelId, pendingPrompt } })` | 生效 |
| `new-cli` | 现有 `createTaskTerminal` + `buildAgentPromptCommand`（抽出复用 `sendAfterBoot`） | 不适用 |

   成功 → 写回偏好、关闭面板与选区；失败 → 面板保留并显示内联错误（不静默）。

## 4. Chat 投递：单一机制 `pendingPrompt`

`AgentChatTabData` 新增可选字段：

```ts
/** 外部投递的一次性 prompt（编辑器 AI 动作）。被 composer 消费后清空。 */
pendingPrompt?: { text: string; autoSend: boolean; nonce: string };
```

- `deliverChatPrompt`：`mergeTabData({ pendingPrompt })` + `activateTab`。已有 tab 与新建 tab **走同一条路**：
  不区分 composer 是否已挂载（`PaneContent` 只渲染激活 tab，未挂载的 composer 收不到注册表投递）。
- `usePendingPromptConsumer`（agent-chat 内，`AgentChatTabView` 调用）：当 `pendingPrompt` 存在 **且** composer 编辑器已登记
  **且** 模型选择已落定（`modelId` 为空 / 目录非 `available` / `selectedModel.id === modelId` / 目录加载完成）时：
  1. 插入文本到 composer；
  2. `autoSend && !streaming` → `submitComposer(editor, onSend)`；streaming 中则只预填（不丢弃、不排队）；
  3. 清空 `pendingPrompt`（按 `nonce` 幂等，StrictMode 双挂载不重复发送）。
- `handleSend` 会带 `modelId` 懒启动会话（`useAgentChat.ts:267`），故新建 Chat 无需额外等待会话握手。

## 5. 偏好持久化

- `store/selectionAiPrefs.ts`：zustand `persist`，`partialize` 只存 `byProject: Record<projectId, SelectionAiPref>`。
- 不存候选列表（每次从 editor store 读 —— 避免红线 17 影子副本）；失效的 `tabId` 由第 3 步解析回落。

## 6. UI 细节

- **Trigger**：`✦ Ask AI  ⌘K │ ⧉ │ ✕` 小胶囊，位于选区附近（沿用 `toolbarPos`）。
- **Panel**（宽 ~420px）：
  - 头部：选区位置 `path:12-30`（只读标签）+ 关闭；
  - 快捷动作：Explain / Review / Fix 胶囊按钮（点即派发到当前目标）；
  - 多行 textarea（自动增高，最多 ~6 行）：⌘↵ / Ctrl↵ 发送，Esc 收起回胶囊（第二次 Esc 关闭）；
  - 底栏：目标选择（分组：已打开终端 / 已打开 Chat / 新建 Chat / 新建终端）→ 视目标显示 Agent 与模型选择
    （模型仅 `new-chat`；模型目录状态按 `useAgentModels` 四态显示原因）→「自动发送」开关（仅 Chat 类目标）→ 发送按钮。
- 打开面板时焦点进 textarea；关闭时焦点回编辑器。
- 组件每个文件 ≤ 300 行（`check_component_size`）。

## 7. 兼容与回滚

- `EditorAction` / `buildCodeMessage` 不变；诊断 UI 的 AI 动作（`aiActionRegistry` 路径）不变。
- 旧 `needsAgentTab` / "Open Agent Terminal" 分支被「默认目标回落 + new-cli 目标」取代；`useEditorAgentActions.pending`
  仍供诊断路径使用，不删除。
- `pendingPrompt` 为可选字段，旧持久化 tab data 无此字段 → 无影响。
- 回滚：还原 `SelectionToolbar.tsx` 与 host 接线即可；新增模块无他处依赖。

## 8. 风险

| 风险 | 缓解 |
| --- | --- |
| 新建 Chat 时模型目录迟迟不加载 → 永不消费 | 落定条件含「目录非 loading」；error 态也视为落定（用 agent 默认模型发送） |
| 自动发送时 Chat 正在 streaming | 只预填，不丢弃 |
| 指定 `modelId` 不在目录中 | 交给已有 `useSelectedModelSync` 回落首项（现有语义） |
| ⌘K 与 CodeMirror 默认 keymap 冲突 | 仅选区非空时拦截；测试覆盖空选区不拦截 |

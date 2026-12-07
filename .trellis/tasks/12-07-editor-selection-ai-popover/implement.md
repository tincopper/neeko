# Implement — 编辑器选中 AI 弹窗重设计

每步严格 TDD：先写失败测试（单文件 `vitest related <file>` 观察红→绿），再实现，再重构。

## 有序清单

1. **terminal 路由**：`terminalRouting.ts` 新增 `agentCliTabs(session)`（有序序列 filter，全量候选）
   - 测试：顺序与 `foregroundAgentCliTab` 一致（首项相同）；跨 session 不串
2. **纯逻辑** `editor/selectionAi/dispatchTarget.ts`
   - `listDispatchTargets`、`resolveDefaultTarget`（上次存在 → 前台 CLI → new-chat）
   - 测试：三档回落、失效 tabId、空候选
3. **偏好 store** `editor/store/selectionAiPrefs.ts`（persist + partialize，按 projectId）
   - 测试：读默认值、写入、partialize 仅含 byProject
4. **agent-chat 投递**
   - `shared/types/tab.ts`：`AgentChatTabData.pendingPrompt`
   - `agent-chat/api/deliverChatPrompt.ts`（mergeTabData + activateTab）
   - `agent-chat/hooks/usePendingPromptConsumer.ts` + 接入 `AgentChatTabView`
   - 测试：挂载后插入；autoSend 提交；streaming 只预填；nonce 幂等；模型未落定不消费
5. **派发器** `editor/selectionAi/dispatchSelectionAi.ts`（switch 穷举 4 种 kind）
   - 从 `useFileEditorState.sendAfterBoot` 抽出 new-cli 逻辑共用
   - 测试：每种 kind 调用正确端口；失败返回 `{ ok: false }`
6. **UI 组件** `editor/components/selectionAi/{SelectionAiTrigger,SelectionAiPanel,DispatchTargetPicker}.tsx`
   - 测试：⌘↵ 发送、Esc 收起/关闭、快捷动作派发、目标切换时显示/隐藏 Agent·模型·自动发送、模型目录四态文案
   - `SelectionToolbar.tsx` 改为容器（trigger ↔ panel），保留 Copy（`COPIED_FEEDBACK_MS` 及其测试）
7. **host 接线**：`useFileEditorState`（`aiPanelOpen`、派发、偏好写回）、`FileEditorView` props、⌘K keymap（`useEditorExtensions`）
   - 测试：更新 `useFileEditorState.aiAction.test.ts`、`SelectionToolbar.test.tsx`；⌘K 空选区不拦截
8. **文档**：`docs/keyboard-shortcuts.md` 增 ⌘K；必要时更新 `.trellis/spec/frontend/interaction-patterns.md`

## 验证

- 开发中：单文件 `pnpm vitest related <file>`（红绿观察）
- 收尾一次：`pnpm check:quick`
- 手动：`pnpm tauri dev` 依次验证 4 种目标 + 自动发送开/关 + 重启后偏好恢复

## 风险文件 / 回滚点

- `src/shared/types/tab.ts`（持久化 tab data 形状）—— 仅新增可选字段
- `src/features/agent-chat/components/AgentChatTabView.tsx`（接入消费 hook，注意 300 行 ratchet）
- `src/features/editor/hooks/useFileEditorState.ts`（261 行，抽出 new-cli 逻辑避免膨胀）

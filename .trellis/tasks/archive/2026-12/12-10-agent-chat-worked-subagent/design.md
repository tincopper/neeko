# Worked 与子 agent 输出设计

## 数据流

保持现有统一工具流：

```text
adapter task/tool events
  → ToolStart / ToolOutput / ToolEnd
  → useTurnStream.updateToolBlock
  → WorkRows task 分支
  → TaskCard
```

`WorkedCard` 是 turn_end 追加的摘要块，与 task ToolCard 的展开态分离。Worked 默认关闭不影响 task 卡片在运行期间的查看。

## 实现边界

- `WorkedCard` 将 `open` 初始值改为 `false`。
- `TaskCard` 初始展开判据只看 `tool.status === 'running'`；历史 done/failed 仍默认收起，用户可手动查看 output。
- `TaskCard` 不增加 child session 字段；标题继续消费 adapter 已生成的 `general Task: ...` 文本。
- 如果 OpenCode progress 原始载荷无法可靠提取 call id + 文本，本子任务不修改 Rust translator；不以标题猜测 progress。

## 测试

- 新增/调整 `WorkedCard` 组件测试或在 `AgentChatTabView` 中断言 Worked header 的 `aria-expanded`。
- 扩展 `TaskCard.test.tsx`：running output 初始可见、done output 初始不可见、点击后可见。
- 保留 AgentChatTabView task 工具事件/重复 call id/turn_end 测试。

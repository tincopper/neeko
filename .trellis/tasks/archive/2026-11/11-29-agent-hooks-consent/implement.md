# Agent CLI hooks：首次征询 + 入口归位 —— 实施记录

## 已完成（2026-11-30，`ef11ce02`）

| 需求 | 落点 |
| --- | --- |
| R1 入口归位 | 新增 `AgentHooksSettingsSection`（Agents 分区），`NotificationSettingsSection` 移除 hooks 块 |
| R2 首次征询 | 新增 `AgentHooksHint`（工作项执行区一次性提示条，Enable / Not now） |
| R3 记住已问过 | `NotificationSettings.cli_hooks_prompted` + wire `cliHooksPrompted` |
| R4 文案指向新位置 | `RunRowActions` 的灰态文案改为 `Settings → Agents` |

## 两条承重判据

1. **写入门内先读现值再合并**（`runConfigWrite` + `getNotificationSettings`）：
   `saveNotificationSettings` 是整份 load-modify-save，用挂载快照当基线会静默吃掉别的面板
   期间改过的键。用例：`merges onto the value read inside the write gate…`。
2. **保存失败不收起提示条**：假装记住会让「问过了还问」变成用户的困惑。
   用例：`保存失败 ⇒ 提示条留着 + 可见错误`。

## 验收

- 前端 settings + work-items：**601 通过**
- Rust `notification`：**47 通过**（含 camelCase 契约 + 老配置补 false）
- `pnpm check:quick`：**27 条护栏全通过**；pre-commit 29 条全通过

## 明确未做

- 默认值仍是 `false`（未经同意不写用户 CLI 配置，这是既有红线级约束）。
- 不拆「状态 hook」与「通知 hook」两份物理安装面（安装的是同一份上报器）。
- 不改善 hook 关着时**状态推断的准确度**（`IDLE_AFTER` 等参数），需要真机证据另开。

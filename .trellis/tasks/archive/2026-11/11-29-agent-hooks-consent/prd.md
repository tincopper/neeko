# Agent CLI hooks：首次征询 + 入口归位

## 背景

「是否允许 Neeko 把状态上报器装进用户自己的 CLI 配置目录」这件事，今天被塞在
**Settings → Notifications** 的一个开关里（`NotificationSettings.cli_hooks`，默认 `false`）。

两个后果：

1. **入口错位**：它决定的是「Neeko 能不能看到 agent 的状态 / 标题 / 可恢复入口」，
   与「系统横幅要不要弹」是两件事。用户要去通知菜单里找一个状态开关。
2. **默认关且没有出口**：主开关默认关（理由正当：会写用户全局配置），但关着的时候
   UI 只给一句含糊的「不可用」——用户不知道「开个开关就能看」。

## 事实（已核对代码）

- agent 状态**不依赖** hook：终端字节推断（`wiring/pty.rs:238`）与 CLI 自报
  （`CliStatus`，`:256`）各自驱动；hook 提供的是**更权威**的信号（`turn_completed` /
  `approval_requested` / `session_failed`），并会开启「权威门」压掉字节推断。
- hook 还提供两件**别处拿不到**的东西：`native_session_id`（`--resume` 与 transcript 的
  唯一入参）与 CLI 自述标题。
- 主开关默认关的原因**不是通知**，而是「写用户全局配置须显式同意」
  （`agent-hooks-domain.md`：客人不喧宾 / 不覆盖他人条目 / 保留 0600）。

## 目标

| # | 目标 |
| --- | --- |
| G1 | 把 CLI hooks 的设置入口从 Notifications 移到 **Settings → Agents**（它服务的是 agent 能力，不是通知） |
| G2 | 真正第一次需要它时**征询一次**，并记住已问过（同意或拒绝都不再打扰） |
| G3 | 征询出现在**真的相关的位置**，不做启动即弹的模态 |
| G4 | 默认值不变：仍未同意前**不写**用户配置目录 |

## Non-goals

- **不改默认值**：`cli_hooks` 仍默认 `false`。未经同意改写用户 `~/.claude/settings.json`
  不在本任务范围（那是一条既有的红线级约束）。
- 不拆「状态 hook」与「通知 hook」两个物理安装面：安装的是同一份上报器，拆开会变成
  两套文件管理。只拆**设置入口与措辞**。
- 不动 `agentHookSources` 逐 CLI 覆盖的语义。

## Requirements

### R1. 入口归位（G1）

`CliHooksSection` 从 `NotificationSettingsSection` 移到 `AgentsPanel`。移动后：

- Notifications 分区只剩通知相关（总开关 / 类别 / 事件 / 测试通知）；
- Agents 分区拥有「外部 agent 状态上报」的整块设置（主开关 + 逐 CLI）。

### R2. 首次征询（G2/G3）

当**同时**满足：

- 当前在看的工作项详情里有 `single` 执行记录；
- `cliHooks === false` 且 `cliHooksPrompted === false`；

在 Runs 区上方渲染一条**一次性提示条**（不是模态）：

> Agent CLI hooks are off — Neeko cannot read live status, titles or resume for these sessions.
> `[Enable]` `[Not now]`

- `Enable` → 置 `cliHooks: true` + `cliHooksPrompted: true`，并触发文件面同步（既有链路）。
- `Not now` → 只置 `cliHooksPrompted: true`，提示条消失，不再打扰。
- 两条路径都**先持久化再消失**；保存失败则提示条留着并报错（不假装记住）。

### R3. 记住已问过（G2）

新字段 `NotificationSettings.cli_hooks_prompted: bool`（默认 `false`，wire `cliHooksPrompted`）。

- 它是**意图记录**，不参与 `effective()` 判定（那只看 `cli_hooks` 与逐 CLI 覆盖）。
- 老配置无此键 ⇒ serde `default` 补 `false` ⇒ 会再问一次（可接受：旧用户本来就没被问过）。

### R4. 文案指向新位置（G1）

执行记录 `≣` 的灰态文案从 `Settings → Notifications` 改为 `Settings → Agents`。

## Acceptance Criteria

- [ ] Settings → Agents 能看到并操作 CLI hooks 主开关与逐 CLI 开关；Notifications 分区不再有它。
- [ ] 有 single 执行记录 + hooks 关着 + 未问过 ⇒ Runs 区出现提示条。
- [ ] 点 `Enable` ⇒ 主开关落盘为开、提示条消失、文件面按既有链路同步。
- [ ] 点 `Not now` ⇒ 提示条消失，主开关仍关，刷新后不再出现。
- [ ] 保存失败 ⇒ 提示条仍在 + 可见错误（不假装记住）。
- [ ] `≣` 灰态文案指向 `Settings → Agents`。
- [ ] Rust：`cli_hooks_prompted` 有 serde 默认值与 camelCase 契约用例。
- [ ] `pnpm check:quick` 通过。

## 边界（诚实标注）

- 提示条**只**在最相关的一处出现（工作项执行区）。其他入口（例如侧栏）不重复弹 ——
  一次没同意就不该被反复打扰。
- 本任务不改善「hook 关着时状态准不准」。那是 `IDLE_AFTER` 等推断参数的问题，与入口无关；
  若实测仍不满意，另开任务并需要具体真机证据。
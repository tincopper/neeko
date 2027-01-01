# 会话标题域（live-sessions 标题的事实层与观测层）

> 唯一正文：本文件回答「一个会话的标题从哪来、谁来判、永远为空可不可以」。
> 相关正文：`.trellis/spec/backend/conversation-adapter.md` §4.6.5 / §4.6.7（标题素材净化、
> conversation → live 的纯内存回落）、`.trellis/spec/backend/agent-hooks-domain.md`（hook 面）。
> 红线引用：15（CLI 差异落数据）、17（禁止影子副本）。

## 1. 第一性原理

标题是**用户意图的一次投影**，真相在用户脑子里。系统能做的只有「不丢掉已经观测到的那次投影」，
所以质量上限 = 观测通道的覆盖与保真，而不是标题算法。

三条推论（违反任一条都会重新长出「静默丢标题」这一类 bug）：

1. **事实与观测分层**：阶梯 + 唯一判据是稳定层；per-CLI 的载荷字段、存储布局是易腐层，
   只允许以**数据**出现。
2. **空标题不可表示**：空串把「还没观测到」变成不可渲染状态，下游必然各编兜底。
3. **可见性与命名正交**：能不能进侧栏不得由「有没有标题」决定 —— 否则一次观测缺口
   直接变成「会话消失」。

## 2. 阶梯与判据（稳定层）

```
User（用户改名） > Native（CLI 自述 / conversation provider title）
                 > Prompt（首条用户意图行：chat prompt / 纯 shell 首条输入 / hook 的 prompt 字段）
                 > Placeholder（身份标签，**非空**）
```

- 准入 + 覆盖序只有一个落点：`common::agent::title::{admit, should_upgrade}`
  （`live_sessions::title` / `live_sessions::entry::TitleSource` 都是 re-export，保持既有路径）。
  放在中立域的理由：判据有**两个消费者** —— 实时侧栏（`live_sessions`）与历史列表
  （`conversation`），而后者不能反向依赖前者。
- 适配器只产出**原始候选**：`ParsedMeta.title` → `TitleCandidate::CliNative`、
  `first_user_message` → `TitleCandidate::Prompt`（由 `ParsedMeta::title_candidates()` 给出，
  按质量序排列）。历史列表与实时侧栏都经 `admit_candidates` 取值，**不得自己挑一条**。
  回归钉子：`manager::tests::history_and_live_paths_share_one_verdict`
  （同一串 `claude` / `Terminal 3` / cwd / 状态词在两条路径上都必须判负）。
- 净化与判决分两步：`common::agent::title::clean`（标题特有的 markdown 标记 + 对
  `common::agent::transcript_noise` 的编排）→ 来源策略。`User` 来源两者都不套（用户说了算）。
  「哪些字节不是语义」的词表与剥离实现**只有一份**（`transcript_noise`，预览管线消费同一份）；
  两份手抄曾导致 panic：手写扫描器把 `to_lowercase()` 的字节偏移用在原文上，遇到 `İ` / `ẞ`
  这类小写展开改变长度的字符会越界（2026-11-10 实测，已由正则实现取代）。
- `Placeholder` 的文本由 `live_sessions::title::placeholder_label` 合成
  （`<agent> · <cwd 末段>` / 纯 shell 用 cwd 名 / 退化 `<agent> <短id>`），
  **不猜测主题**，因此不构成红线 17 的影子副本 —— 它就是该会话的显示身份。
- wire 形态（`SessionView.title`）**永远非空**；`SessionEntry.title` 仍只在有真标题时非空
  （持久化不变量 `Placeholder ⟺ title == ""` 不动）。
- **换会话时只有 `User` 存活**（`title::survives_conversation_switch`）：CLI 内 `new` / `/new`
  换了会话之后，`Native` / `Prompt` / `Placeholder` 都是**旧会话**的投影，必须回落；用户改名
  属于**这一行**（那个终端），不属于某一条 CLI 会话，因此不动。与 `should_upgrade` 同向：
  换会话不是「自动来源胜过 `User`」的例外。详见 `live-sessions-state.md` §13。

## 3. 观测通道（易腐层，全部是数据）

| 通道 | 时机 | 落点 |
| --- | --- | --- |
| 用户改名 | 点击改名 | `Registry::set_title(User)`（自动来源永不覆盖） |
| Neeko 发出的 prompt | chat / prompt 参数 | `TitleSource::Prompt` |
| CLI hook | CLI 生命周期事件 | shim → `/hook/{source}` → `wiring::hooks::project`（来源由载荷声明） |
| 转录扫描 | 打开 History / 后台扫描 / 磁盘索引 hydrate | adapter `parse_meta` → conversation 缓存 → **标题观察回调** → `Registry::set_title_for_native`（来源随候选；`user_title` 为 `User`） |
| CLI 会话改名 | pi `session_info_changed` | 模板发 `title_changed`（信息事件）→ `report`（不置 `has_user_input`、不改状态） |
| CLI 换会话 | pi / omp `session_start`；claude 兼容面 `SessionStart`（含 Codex hooks.json） | 模板 / shim 发 `session_started` → identity-only 改绑 native id；标题按换会话规则回落（`User` 保留）或立即命名，不置 `has_user_input` / 不改状态 |
| **写回 CLI**（反向） | 用户改名后、下一个回合边界 | 模板 `GET /hook/{source}/session-name` → CLI 自己的改名 API（pi / omp）。只写 `User` 来源，能力缺失即跳过。判据与能力表见 `agent-hooks-domain.md` §名字写回 |

三条硬约束：

1. **推送优先**：实时标题必须来自事件或观察回调。转录扫描的标题一旦被观测到就经 observer 回调
   推给已绑定 native id 的 live 行（不要求用户停留在 History），但扫描不负责给没有 native id 的
   会话凭空绑定身份；`cached_title_for_native` 的 hydrate 时机见 conversation-adapter.md §4.6.7。
2. **Claude 兼容面的 prompt 字段是 `prompt`**：`UserPromptSubmit` 事件是 claude / codebuddy /
   qoder 唯一携带主题文本的事件（载荷字段名三家相同，故 shim 里是一条数据而非分支）。
   没有它，三源的 `topic` 恒为 `null`，标题只剩占位。
3. **来源必须随文本一起上报**（`HookEvent::title_source`：`"native"` / `"prompt"`）。判据按来源
   定质量序，服务端猜不出「这串字是 CLI 自述还是用户敲的」：猜错就是同一句
   `Can you please fix X` 在侧栏（Native，不剥包装）与历史列表（Prompt，剥成 `fix X`）拿到
   两种判决。缺字段（旧 shim 未重装）一律按 `Native` 解释，不丢标题。
   prompt 是**逐轮**事件，所以 `wiring::hooks::project` 只让它给**还没有真标题**的会话命名 ——
   否则侧栏标题会随每条消息跳一次。
4. **启动 agent 的那一行不命名**：纯 shell 里手敲 `claude` 会让这一行的身份升级成该 agent
   （`live-sessions-state.md` §14），而升级发生在标题裁决**之前** —— 于是这行命令不是标题素材。
   它回答的是「启动了谁」，不是「这次会话在聊什么」。行标题只能来自 hook `topic` /
   conversation 缓存 / 用户改名；否则无 hook 的 agent 会永久叫 `claude`（那是 `Prompt` 档，
   只能被更强的来源覆盖）。

> 仍然**先有标题再进侧栏**的判据不变（§6）：升级那一刻行不一定出现在侧栏，等 agent 自己的标题。

**已知缺口（登记，不是缺陷）**：`gemini` / `grok` / `reasonix` 没有 hook 上报面
（`descriptor.hook_source = None`），而缓存回落本身由 hook 事件驱动 ⇒ 它们的实时标题只能来自
用户改名，会话在侧栏停在占位标签。修法不是放宽标题门，而是给这些 CLI 加一条上报面。

**Codex / pi 的观测补充（2026-12-28）**：Codex 的 hook 由共享 app-server daemon 拉起，
`NEEKO_SESSION_ID` 不在其环境里，`wiring::hooks` 对 `HookProcessEnv::SharedDaemon` 来源按
native id 或同 `(agent_id, cwd)` 的未绑定存活终端做有界归属（见 agent-hooks-domain.md）；
pi / OMP 模板在 `before_agent_start` 缓存首条 prompt、`agent_start` 携带主题并监听 `session_info_changed`。两者都复用同一条标题
准入与观察回调链路。

## 4. 身份脊柱：一个 CLI 一行数据

`src-tauri/src/common/agent/descriptor.rs` 的 `AGENTS` 表是**唯一**声明处：

```rust
AgentDescriptor {
    id: "qoder",                                  // AgentConfig.id / adapter.agent_id / 缓存键
    hook_source: Some("qoder"),                    // /hook/{source} 路由段
    config_root: qoder_config_root,                // hook 落地 + 转录根的锚点
    transcripts: Some(TranscriptSpec {
        root: TranscriptRoot::UnderConfig("projects"),  // 「与配置同根」这条关系写进类型
        pattern: "**/*.jsonl",
    }),
}
```

- **为什么 `UnderConfig` 是枚举变体而不是字符串**：qoder / codebuddy / claude 的会话就在
  `<配置根>/projects/` 下 —— 「hooks 装这儿、会话在别处」曾经是两个独立字面量，漂移后
  表现为「扫到 0 条会话」（合法结果，无人报警）。
- 新增一个 CLI = **加一行** + 一个真实样本夹具；判据函数、shim 主体、前端组件零改动。
- 三个护栏（缺一则表会退化）：
  - `descriptor::tests`：`id` / `hook_source` 唯一；每行要么声明 transcripts、要么显式声明
    为自供源（DSH）；转录根必须在配置根之下或显式 `Elsewhere`；
  - `agent::hooks::targets::tests::hook_targets_and_descriptors_agree_on_hook_sources`
    （两表双向一致）；
  - `conversation::adapters::registry::tests::every_adapter_has_a_descriptor_row`
    （注册的 adapter 必须有行，且 `session_root` / `file_pattern` 非空）。

## 5. 漂移必须可见（否则同类问题还会活半年）

- `ScanReport` 带 `transcript_root` + `root_exists`；根不存在时**进 `errors` 并 `log::warn`**。
  此前「根不存在」安静返回 0 条 —— 这是 qoder 丢失全部历史却无人发现的直接原因。
- `real_transcripts_still_resolve_a_human_title`（`conversation/adapters/registry.rs`）：
  用真实落盘样本（截断正文、保留形态）断言仍解析出人类可读标题，口径是 `≥`（存在一条真标题），
  不断言具体文字（见 `unit-test/real-source-determinism.md`）。

## 6. 前端约束

- 渲染层**只消费**后端字符串：不得出现 `title || agentId || 'Conversation'`、
  「无标题就只画图标」这类兜底（红线 17 的影子副本，且让「后端没给」永远看不见）。
- `titleSource` **是 UI 的判据**（`isNamedSession`：`≠ placeholder` = 有真标题），不是展示字段。
  文档里「不进 UI」的旧说法已废止 —— 它与代码互斥，而互斥的文档比没有文档更糟。
- **两套界面用两个判据，不要混用**：
  - **tab / 历史列表**：永远有字可读 → 直接用 wire 上的 `title`（没有真标题时就是占位标签）；
  - **侧栏行**：`hasUserInput && titleSource ≠ placeholder`。
  即「打开 CLI 不出行；用户提交指令、标题到手的那一帧出现」。
  占位标签**不是**进列表的许可，否则一条没有信息量的行会常驻侧栏（第 35 轮的教训）。
- **不拿回合数当门槛**（2026-11-10 定案「拿到标题就出现」）：`turn_count` 不落盘，
  按它判会逼出「native|user 直通」特例，而特例让判据分叉。删掉依赖后特例一起消失，
  回填的历史行也不再需要任何特殊待遇。

## 7. 不做

- 不做标题「生成」（模型摘要）：它会把「丢观测」伪装成「有标题」，与可见性冲突。
  将来要做，它是阶梯上新增一级 + 独立的采样预算，不是替换判据。
- 不恢复 OSC 标题通道（第 35/37 轮已证伪）。

## 8. 多 tab 行标题投影（2026-12，任务 `12-21-opencode-multi-tab-live-sessions`）

opencode 2.x 一个 TUI 进程（一个 Neeko PTY）可同时运行多个 session tab，每个 tab 是一份独立
会话且各有自己的标题（AI 自动命名或用户手动改名）。行级 `title` / `title_source` 的语义仍是
**这一行当前展示的标题**，tabs 模式下它是 active tab 的投影，而不是单个原生会话的别名。

### 8.1 行标题优先级（R3）

1. **`TitleSource::User`**：用户给行改的名，永不被他源覆盖（`refresh_line_projection` 见到
   `User` 原样保留行级 title/title_source）。
2. **active tab 的真标题**（`Native` / `Prompt`）：active tab 有真标题时逐字投影到行级。
3. **active tab 无真标题时保留该行上一个真标题**（不闪、不消失；不改成占位）。
4. **从未有真标题**（或 tab 集合清空且非 User）：`Placeholder`（空标题；侧栏不列出由
   `isListedSession` 判据决定，未放宽）。

行级展示的唯一写点是 `registry.rs::refresh_line_projection`；tab 标题写点是
`upgrade_tab_title`（复用 `title::admit` + `title::should_upgrade` + 同值不写，不复制策略）。
测试锚点：`user_title_survives_tab_switch_rename_and_delete`、
`deleted_last_tab_resets_placeholder_projection_but_keeps_user_title`。

### 8.2 目标 tab 判据与 `Prompt` 只命名一次

`wiring/hooks.rs::resolve_title` 在单次 `registry.entry(session_id)` 快照上判断
`target_has_real_title`：

- 行已进入 tab 模式（`has_tabs()`）⇒ 看目标 tab `tabs.get(native_id.trim())` 是否已有真标题；
- 单会话（含首次进入前的行）⇒ 看行级 `has_real_title()`（旧行为逐字不变）。

`Prompt`（模板 `prompt` 字段）只命名一次：目标已有真标题则丢弃该 `Prompt`。因此：
- tab A 已有真标题后，tab A 的后续 `Prompt` 不再改名；
- tab B 无真标题时，tab A 的标题不阻碍 tab B 首次 `Prompt` 命名。
测试：`tabs_prompt_names_only_once_per_target_tab`、
`renamed_prompt_names_only_once_and_weak_source_does_not_overwrite`。

### 8.3 conversation 缓存回落

仅当事件无自带 topic 且**目标没有真标题**时才查 `cached_title_for(&agent_id, native_id.trim())`
（仍只读内存缓存，红线 3）；缓存键 `(agent_id, trim 后 native_id)` 天然按 tab 分区，返回
`TitleSource::Native`。「先到者胜」对已有真标题的目标同样成立。真机 `session.viewed` 载荷
无 title（缺省）时不得覆盖已有标题、不得触发缓存回落。测试：
`tabs_cache_fallback_is_scoped_per_target_tab_and_trimmed`、
`session_viewed_without_title_keeps_existing_title_and_skips_cache`。

### 8.4 事件驱动（`session.renamed` 等）

| 事件 | 标题行为 | 备注 |
| --- | --- | --- |
| `session_renamed` → `report_tab_event(Renamed)` | 更新**目标 tab** 标题（`upgrade_tab_title`）；不改 active | 后台 tab 改名不抢行标题；active 恰为目标 tab 时行标题随投影更新（`renamed_updates_target_tab_without_changing_active`） |
| `session_viewed` → `report_tab_event(Viewed)` | 更新 active 到目标 tab；载荷带 title 时更新目标 tab，缺省不覆盖不查缓存 | title 无值时行标题保持上一个真标题或新 active tab 的已有真标题 |
| `session_deleted` → `report_tab_event(Deleted)` | **不消费载荷标题、不查缓存**；删除 tab 后按 active 变化重投影 | `session_deleted_ignores_payload_title_and_cache` |
| 权威事件（`turn_started` / `turn_completed` / 审批 / 失败） | 在 tabs 模式经 `report_authoritative_tab` 写目标 tab；不改 active（`turn_started` 除外） | 后台 `turn_completed` 不改 active/不抢行标题 |
| 未知信息事件 | tabs 模式不得绕过 `refresh_line_projection` 直接改行级标题；`Registry::report` 拒绝 tabs 模式非 `User` 标题 | `tabs_informational_event_cannot_bypass_line_projection` / `report_in_tabs_mode_cannot_bypass_line_projection` |

### 8.5 与持久化 / 恢复的关系

`tabs` 集合与 tab 标题不落盘（opencode TUI 退出后 tab 状态本就丢失）。持久化保存的是 active
tab 的 `native_session_id` 与投影后的行级 `title` / `title_source` / `state`；恢复出的行只有
行级字段，`tabs` 为空（`persistence_projects_active_tab_and_restore_never_creates_tabs`）。

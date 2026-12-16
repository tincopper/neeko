# 右侧面板会话不进入左侧项目会话列表（跨重启）

## Goal

右侧 dock 承载的 Agent Chat / Terminal 会话，**无论应用是否重启过**，都不出现在左侧项目会话列表；
中心工作区（含 pinned）承载的会话行为与今天逐字一致。

## Background

**已发生的事实（2026-12-13 任务 `12-13-sidebar-session-surface-visibility`）**

左侧列表的「不列 dock-only 会话」判据是 `src/shared/store/editorTabSelectors.ts` 的
`selectDockedOnlySessionRefs`（dock 有、中心没有），消费点是
`src/shared/selectors/liveSessionSelectors.ts` 的 `sessionsByUnit` / `selectLatestSessionForUnit` /
`unitsWithListedActiveSession`，订阅在 `useSessionsByUnit` / `useUnitsWithActiveSession`。
该判据的输入是 **`editorStore.editorLayout`**。

**问题（本次要修的）**

1. `editorStore` 不持久化（全仓唯一 `persist` 是 `uiStateStore`，只存面板可见性 / 尺寸 / 落位，不存 tab；
   后端 `sessions.json` 的 `SessionStore` 也没有 tab 字段）。重启后 `tabs` / `editorLayout` 为空
   ⇒ `dockedOnly` 恒为空集。
2. 后端启动时 `app/boot.rs::on_setup` → `live_sessions::boot::restore` → `Registry::restore_from_store`
   把 `agent_sessions.db` 里所有可恢复行回填成 `Stopped` 条目；**持久化行不带任何 surface 信息**
   （写门只有 `has_user_input` + 非团队成员，`ResumeCursor` 无相关字段）。
3. 于是重启后每条回填行都符合「没有 tab」的形状，按 12-13 的规则第 3 行被列进左侧
   （`.trellis/spec/frontend/state-management.md`「左侧列表只列「中心工作区」的会话（2026-12-13）」：
   没有 tab（关闭后 / 重启恢复）→ ✅）。**这条「重启恢复」被当时当成了和「关掉 tab」同一种情况**。
4. 相邻缺口（同一根因）：dock **Terminal** 关 tab 时进程被回收、注册表条目被摘，但持久化行保留
   （Agent Chat 不一样：`agentChatTabCleanup` 在 dock surface 关闭时 `delete_live_session` 连行一起删）
   ⇒ 那一行当帧就以「没有 tab」出现在左侧，不必等重启。

**为什么不能靠「重启后不列没有 tab 的行」来修**

那是 12-13 明确要保留的能力：关闭中心 tab 后，左侧那一行是「点回来」的恢复入口（PRD R3）。

## Requirements

### R1 · dock-only 事实必须可持久

「这条会话当前只由 dock tab 承载」必须是**会话自身的可持久字段**，不再是只能从内存布局派生的信息。
写入方向唯一：前端（唯一知道 tab 归属的一侧）在承载关系变化时写回后端；后端只存不猜、不做归因。

### R2 · 左侧判据唯一

`isListedSession` + 团队成员过滤 + **dockedOnly 字段** 三者是左侧列出的完整判据。
左侧会话子列表、单元计数、最近会话选择（种类入口接回）、父单元选中态必须全部读**同一份**字段，
禁止保留「布局派生」与「持久字段」两套等价判据（那正是本轮缺陷的成因）。

### R3 · 中心语义不变

- 中心 / pinned tab 承载的会话仍列出；关闭中心 tab 后（没有 tab）仍是恢复入口。
- 同一会话同时有中心 tab 与 dock tab 时按中心算（列出）。
- 团队成员会话过滤、`isListedSession`（有真标题 + 用户输入过）判据不变。
- 把中心 tab 拖进 dock ⇒ 从左侧消失；拖回中心 ⇒ 重新出现。

### R4 · 跨重启一致

- 上次退出时**只由 dock 承载**的会话，重启后不出现在左侧（无论当时 dock tab 是否还开着）。
- 上次由中心承载、或曾有中心 tab 后被关闭的会话，仍按现行为回填为可点回的恢复行。
- 状态仍是 `Stopped`、不建 tab、不起进程（恢复链条不变）。

### R5 · dock Terminal 关 tab 不落回左侧

关闭 dock terminal tab 后，该会话不得出现在左侧；不得依赖「下次重启才消失」。
（Agent Chat 的既有 dock 关闭语义不变。）

### R6 · 不损伤历史与恢复入口

- 不删对话历史：conversation 面板仍按自己的数据源扫描 / 恢复这些会话（`session_cursors` 行只是侧栏行）。
- 不新增后端父子会话模型，不改团队归属、不改终端 `Stopped` 关闭契约。

## Acceptance Criteria

- [x] 在右侧面板打开 Agent Chat（或 Terminal）并输入内容 → 左侧列表不出现该会话。
- [x] 上述状态退出应用再启动 → 左侧列表**仍不出现**该会话。
- [x] 右侧 Terminal 输入内容后关闭该 dock tab → 左侧列表不出现该会话。
- [x] 中心区打开的 Agent Chat / Terminal → 左侧照常出现。
- [x] 关闭中心 Terminal / Agent Chat tab → 左侧仍有可点回的恢复行，点击行为不变。
- [x] 把中心 tab 拖进 dock → 左侧隐藏；拖回中心 → 左侧重新出现。
- [x] 同一会话同时有中心 tab 与 dock tab → 左侧只出现一次（按中心算）。
- [x] 团队成员会话、单元计数、种类入口「接回上一次」全部按同一份判据，不出现「右侧会话被接回」。
- [x] 旧数据库（无新列）启动时自动补列，历史行为不丢行；`cargo test` / `vitest` 相关用例覆盖。
- [x] 收尾 `pnpm check:quick` 通过。

> 覆盖说明：第 1–3 条的**整机**表现（真实重启一次）需人工确认；其余全部由
> `cargo test --lib live_sessions` / `--lib session_store` 与相关域 vitest 用例钉住。
> 人工验收步骤：右侧面板开一条 Agent Chat 与一条 Terminal 并输入内容 → 左侧不出现 →
> 退出应用再启动 → 左侧仍不出现；随后在中心区开一条 → 左侧照常出现。

## Out of Scope

- tab 布局本身跨重启恢复（本任务只持久化「会话被哪种 surface 承载」这一条事实，不恢复 tab）。
- 右侧面板会话在重启后继续出现在右侧（tab 不恢复 ⇒ 右侧没有可恢复的载体）。
- 主会话 / 副会话的后端父子模型。
- Agent Chat dock 关闭语义的调整（当前 `delete_live_session` 保持）。

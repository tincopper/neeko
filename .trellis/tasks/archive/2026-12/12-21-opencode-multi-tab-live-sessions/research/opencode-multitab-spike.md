# opencode 2.x 多 tab Spike 报告（阶段 0 / T1）

> 任务：`12-21-opencode-multi-tab-live-sessions`
> 环境：macOS arm64 · opencode `v2.1.4`（`/Users/tomgs/.opencode/bin/opencode`）· tmux 隔离驱动
> 资产：`research/spike-assets/probe-plugin.js`（探针插件）、`probe-run2.log`（完整事件日志，80 条）
> 隔离方式：临时 `HOME` + `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_STATE_HOME` / `XDG_CACHE_HOME`，
> 不触碰真实 `~/.config/opencode` 与真实后台 service（PID 23970）。

---

## 1. 结论摘要（决策门）

| 问题 | 结论 | 影响 |
| --- | --- | --- |
| Q1 `--standalone` 是否继承 PTY env | ✅ 成立：TUI 拉起 `serve --stdio --port 0` 子进程，探针 `setup` 读到 `NEEKO_SESSION_ID` / `NEEKO_PROJECT_ID` | 落地 A（`--standalone` 注入 + 版本探测） |
| Q2 切 tab 是否广播 `session.viewed` | ⚠️ **部分成立**：切到「已读」tab **无任何事件**；切到「未读完成」的 tab 触发 `session.viewed`；当前 tab 完成时也触发。载荷只有 `{sessionID, idle}`，**无 title** | 修订 R4/D6：active 由 `session_viewed` + `turn_started` 共同更新；切已读 tab 记为已知限制 |
| Q3 `session.renamed` 载荷 | ✅ `{sessionID, title}`（自动命名与手动改名均触发，实时到达） | 模板直接取 `data.title`；`viewed` 无 title 需 `sessionTitles.get(id)` / `sessionField(ctx, id, "title")` 回查 |
| Q4 手敲场景归属策略 | 无 env/config 等价开关（仅 CLI flag）；真实共享 service env 无 `NEEKO_SESSION_ID`。**推荐只做 A + 已知限制**（S 侵入 shell / B 有共享串台风险，均需额外决策） | 待用户确认决策门（design §6.4） |
| Q5 `POST /api/session/{id}/view` 能否切 tab | ❌ 不能：语义是「Mark the idle transition observed by the viewer as viewed」（只写 `time.viewed` 并发 `session.viewed`）；TUI 切 tab 是本地路由 `navigate({type:"session"})`。server→TUI 导航走 `tui.session.select` 事件（实验性，未来多行再验） | 不进本任务 |

**额外事实**：

- `session.deleted` 载荷 `{sessionID}`（durable `aggregateID = sessionID`、`version: 2`），删除会话触发。
- **关闭 tab（`Ctrl+X W`）不触发任何事件**：只更新本地 `state/opencode/latest/tui/tabs.json`（移除该条）+ TUI 本地路由跳到相邻 tab。符合 R7。
- TUI tabs 持久化在 `state/opencode/latest/tui/tabs.json`，**只含 tabs 列表（sessionID + title）与 unread，不含 active tab**；切 tab 不改该文件。
- 2.1.4 的 `session.created` 载荷：`{sessionID, projectID, location:{directory}, slug, agent, model, version}`；
  与旧模板 `pick(info, ["id"])` / `pick(info, ["directory"])` 不匹配（T2 模板需兼容 `sessionID` 与 `location.directory`）。
- 旧模板 `session.execution.started` / `session.execution.succeeded` 在 2.1.4 的 `data` 只有 `{sessionID}`（无 title/directory），模板已用 `sessionField` 回查兜底。
- 自动标题生成（AI 命名）在 `execution.started` 之后约 1–2s 触发一次 `session.renamed`（例如 `"Greeting"`）。

---

## 2. Q1 证据：`--standalone` 私有 server 继承 PTY env

隔离环境命令（示例）：

```bash
env -i PATH=... HOME=$ROOT/home XDG_CONFIG_HOME=$ROOT/config ... \
  NEEKO_SESSION_ID=spike-pty-1 NEEKO_PROJECT_ID=spike-project \
  NEEKO_SPIKE_LOG=$ROOT/probe.log \
  /Users/tomgs/.opencode/bin/opencode --standalone
```

进程树（隔离 tmux 内）：

```
tmux(89564) → opencode --standalone (89565, TUI) → opencode serve --stdio --port 0 (89615, 私有 server / 插件)
```

探针 `setup` 记录（`probe-run2.log` 首行）：

```json
{
  "kind": "setup",
  "pid": 88103,
  "ppid": 88094,
  "cwd": ".../spike-run-2/work",
  "argv": ["bun", "/$bunfs/root/opencode", "serve", "--stdio", "--port", "0"],
  "env": {
    "NEEKO_SESSION_ID": "spike-pty-1",
    "NEEKO_PROJECT_ID": "spike-project",
    "NEEKO_TEAM_ID": null,
    "HOME": ".../spike-run-2/home",
    "XDG_CONFIG_HOME": ".../spike-run-2/config"
  },
  "has_session_get": true
}
```

结论：`--standalone` 的私有 server 是 TUI 子进程，继承 PTY env ⇒ 插件 `process.env.NEEKO_SESSION_ID` 可用，
现有 `hints` 精确归属零改动成立。`--help` 有 `--standalone` 与 `--prompt`。

---

## 3. Q2 证据：`session.viewed` 是「已读回执」，不是切 tab 广播

### 3.1 原始载荷（probe-run2.log）

```
03:15:14.112Z session.viewed {"sessionID":"ses_d69676e5dffeiq5cNRgxuFYA1M","idle":1797822914079}
03:15:30.760Z session.viewed {"sessionID":"ses_d69672c8effeBFqKgNYglxjPoH","idle":1797822930724}
03:18:10.523Z session.viewed {"sessionID":"ses_d69672c8effeBFqKgNYglxjPoH","idle":1797823086222}
```

schema（二进制内嵌代码）：

```js
WY = Oi({ type: "session.viewed", ...o, schema: { ...e, idle: Re } })
```

`data` 只有 `sessionID` + `idle`，**没有 title**。

### 3.2 行为矩阵

| 操作 | 结果事件 |
| --- | --- |
| 新 tab（`Ctrl+X N`）→ 输入首条消息发送 | `session.created` → `execution.started` → `renamed`（AI 标题）→ `execution.succeeded` → **`session.viewed`** |
| 当前 tab 完成执行（idle 更新、未读） | **`session.viewed`**（紧随 `execution.succeeded`，~30ms 后） |
| 在 tab1 发消息后立即切到 tab2（后台完成） | tab1 照常 `execution.started/succeeded`，**无 `session.viewed`** |
| 后台完成的 tab 变为未读后，切回它 | **`session.viewed`**（`{sessionID, idle}`） |
| 切换到已读 tab（无新 idle） | **无任何事件**（切换 2 次均无） |
| 关闭 tab（`Ctrl+X W`） | **无任何事件**；仅 `tabs.json` 移除条目 |
| 删除会话（面板 `Ctrl+D` 二次确认） | `session.deleted {sessionID}` |

TUI 逻辑（二进制反查，`packages/tui/src/context/session-tabs-model` 相关）：

```js
Ge = (te) => {
  let oe = n.session.get(te);
  return oe?.time.idle !== void 0 && (oe.time.viewed === void 0 || oe.time.idle > oe.time.viewed);
};
_e(() => {
  if (xe(), g() !== !0) return;                 // 窗口 focus 门控
  if (t.data.type !== "session" || ...) return; // 当前路由 tab
  let oe = n.session.get(te)?.time.idle;
  if (oe === void 0 || !Ge(te) || he.get(te) === oe) return;
  he.set(te, oe);
  r.api.session.view({ sessionID: te, idle: oe })...
});
```

即：`session.view`（=`POST /api/session/:id/view`）只在「当前路由 tab 有未读 idle 且窗口 focus」时被调用，
同一 idle 去重；切到已读 tab 不调用任何服务端接口（`navigate({type:"session", sessionID})` 纯本地路由）。

### 3.3 对 active tab 的影响（设计修订依据）

- 强信号：`session_viewed(id)` ⇒ 用户正在看 `id`（或它刚在眼前完成）。
- 强信号：`turn_started(id)`（`session.execution.started`）⇒ 用户刚在 `id` 发消息（发送瞬间它必是当前 tab）。
- **弱信号/无信号**：切到已读 tab 查看历史消息 → 无事件 ⇒ active 不更新（已知限制，记入 PRD）。
- 后台 tab 的 `turn_completed` / `approval_requested` / `failed` / `renamed` 不改变 active（AC3 保持）。

⇒ 设计修订建议：
- **D6 修订**：`active_tab` 由「用户交互信号」更新：`session_viewed` 或 `turn_started` 都会设 active；
  `turn_completed` / `approval_requested` / `failed` / `renamed` 不改 active；`deleted` 按继任规则。
  `turn_started` 不再是「仅退化场景」，而是与 `viewed` 并列的交互信号（新 tab 首轮与已存在 tab 切回后发消息都生效）。
- **R4 修订**：同上；并明确「切到已读 tab 仅查看」时标题保持上一个 active tab 的标题（open code 2.1.4 无信号），
  用户在该 tab 发送消息或它完成时自动纠正。
- **AC2 验收口径**：多 tab 切换验收用「发送消息（turn_started）」或「切到未读完成 tab（session.viewed）」两条可观测路径；
  纯切到已读 tab 不作为必测断言。

---

## 4. Q3 证据：`session.renamed` / `session.deleted`

### 4.1 `session.renamed`

自动命名（AI）与手动重命名（`Ctrl+X L` 面板 → `Ctrl+R` → 输入 → Enter）均触发：

```
03:15:12.867Z session.renamed {"sessionID":"ses_d69676e5dffeiq5cNRgxuFYA1M","title":"Greeting"}
03:15:29.459Z session.renamed {"sessionID":"ses_d69672c8effeBFqKgNYglxjPoH","title":"Greeting"}
03:18:39.746Z session.renamed {"sessionID":"ses_d69672c8effeBFqKgNYglxjPoH","title":"ManualTitle"}
```

raw 包络（手动改名）：

```json
{"id":"evt_...","created":1797823119743,"type":"session.renamed",
 "durable":{"aggregateID":"ses_d69672c8effeBFqKgNYglxjPoH","seq":28,"version":1},
 "location":{"directory":".../work"},
 "data":{"sessionID":"ses_d69672c8effeBFqKgNYglxjPoH","title":"ManualTitle"}}
```

schema：`w7 = Oi({ type: "session.renamed", ...o, schema: { ...e, title: t } })`。载荷含 title，
无需回查；`viewed` 无 title 时用 `sessionTitles.get(id) ?? await sessionField(ctx, id, "title")`。

### 4.2 `session.deleted`

面板 `Ctrl+D`（二次确认）删除会话：

```json
{"type":"session.deleted",
 "durable":{"aggregateID":"ses_d69672c8effeBFqKgNYglxjPoH","seq":29,"version":2},
 "data":{"sessionID":"ses_d69672c8effeBFqKgNYglxjPoH"}}
```

### 4.3 `session.execution.*` / `session.created`

```
03:15:10.898Z session.created {"sessionID":"ses_...","projectID":"...","location":{"directory":".../work"},"slug":"shiny-engine","agent":"build","model":{"id":"big-pickle","providerID":"opencode"},"version":"2.1.4"}
03:15:10.952Z session.execution.started {"sessionID":"ses_..."}
03:15:14.082Z session.execution.succeeded {"sessionID":"ses_..."}
```

→ 模板 `session.created` 分支应兼容 `sessionID` + `location.directory`（旧的 `id`/`directory` 也保留兼容）。

---

## 5. Q4：手敲场景归属决策

### 5.1 事实

- `--standalone` 只有 CLI flag（`standalone: bc("standalone")`），**无环境变量 / config 等价开关**。
- 真实共享 service 进程（PID 23970，cwd=`/Users/tomgs`）env 中**没有** `NEEKO_SESSION_ID` / `NEEKO_PROJECT_ID`。
- 用户手敲 `opencode`（不带 `--standalone`）→ TUI 连共享 service → 插件在 service 进程运行，读不到 PTY env
  → `hints.neeko_session_id = null` → `attributed_session == None` → 事件丢弃（不误绑，只缺失）。
- 模板已上报 `cwd`（`session.execution.started` 用 `sessionDirs.get(id)` 或 `sessionField(ctx, id, "directory")`；
  2.1.4 事件带 `location.directory`）。

### 5.2 方案对比

| 方案 | 覆盖手敲 | 成本 / 风险 | 结论 |
| --- | --- | --- | --- |
| **A 只做 `--standalone` 注入** | ❌（手敲不经过 AgentConfig） | 低；已有版本探测方案 | **推荐**：手敲记为已知限制 |
| S shell 包装（zsh/bash/fish/pwsh 函数注入） | ✅ | 跨 shell × Local/WSL/SSH 差异；侵入用户 shell；改变手敲 opencode 的共享语义；需开关+横幅 | 本任务不做 |
| B cwd 唯一兜底（默认关闭） | ✅（唯一 cwd 时） | 共享 service 多客户端（Ghostty 等）同 cwd 会串台；需开关 + 唯一性门控 + 审计日志 | 本任务不做（YAGNI；设计已预留，若用户要求再启用） |

**推荐**：只做 A + 版本探测；手敲场景在文档/PR 记为已知限制（用户可手敲 `opencode --standalone` 自行获得归属）。
待用户确认决策门（design §6.4）。

---

## 6. Q5：`POST /api/session/{id}/view` 不能切 tab

- 路由定义：`Zr("session.view","/api/session/:sessionID/view",{payload:{idle:jc}})`，
  描述 `"Mark the idle transition observed by the viewer as viewed."`。
- TUI 切 tab 是本地 `navigate({type:"session", sessionID})`；`session.view` 只更新 `time.viewed` 并发 `session.viewed`。
- server→TUI 的导航通道是 `tui.session.select` 事件（TUI 订阅后 `navigate`）；是否可由插件/外部触发、
  以及 experimental API 稳定性，留待未来多行方案单独 spike（不在本任务范围）。

---

## 7. 复现步骤（摘要）

```bash
ASSETS=.trellis/tasks/12-21-opencode-multi-tab-live-sessions/research/spike-assets
ROOT=/private/var/folders/xr/vtvqn1fs6jzdzr4r5wmpwkhw0000gn/T/opencode/spike-run-2
mkdir -p "$ROOT"/{home,config/opencode/plugins,data,state,cache,work}
cp "$ASSETS/probe-plugin.js" "$ROOT/config/opencode/plugins/neeko-probe.js"
printf '{"$schema":"https://opencode.ai/config.json"}\n' > "$ROOT/config/opencode/opencode.json"

tmux -L neeko-spike new-session -d -s spike -x 140 -y 45 -c "$ROOT/work" \
  "env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin:/Users/tomgs/.opencode/bin \
   HOME=$ROOT/home XDG_CONFIG_HOME=$ROOT/config XDG_DATA_HOME=$ROOT/data \
   XDG_STATE_HOME=$ROOT/state XDG_CACHE_HOME=$ROOT/cache \
   TERM=screen-256color LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 \
   OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 \
   NEEKO_SESSION_ID=spike-pty-1 NEEKO_PROJECT_ID=spike-project \
   NEEKO_SPIKE_LOG=$ROOT/probe.log \
   /Users/tomgs/.opencode/bin/opencode --standalone"

# 操作序列（tmux send-keys）：
#   C-x n → 输入 hello + Enter（创建 tab1，AI 命名 Greeting）
#   C-x n → 输入 world + Enter（创建 tab2）
#   C-x l → Down → Enter（切 tab）；M-Down / M-Up（ctrl+tab / alt+down / alt+up）
#   C-x l → C-r → 清空输入 ManualTitle + Enter（手动改名）
#   C-x w（关闭 tab）；C-x l → Down → C-d → C-d（删除会话）
# 观测：$ROOT/probe.log、$ROOT/state/opencode/latest/tui/tabs.json、tmux capture-pane
```

**注意**：不要在隔离环境执行 `opencode debug config` / `opencode api`（会尝试确保共享 service 并占用 49374 端口，
与真实 service 冲突）；`opencode debug paths` 安全。

---

## 8. 设计修订清单（本报告随 T1 回写）

1. PRD R4 / AC2：`turn_started` 与 `session_viewed` 并列更新 active；补「切已读 tab 无信号」已知限制与验收口径。
2. design D6 / §5.2 / §5.4 规则 6 / §7 路径示例：同上；模板 `session.created` 兼容 2.1.4 `sessionID` + `location.directory`；
   `session.viewed` 载荷无 title（用 `sessionTitles` / `sessionField` 回查，已写）。
3. design §6.4 决策门：Q1 通过 → A；Q4 推荐「只做 A，手敲记已知限制」，待用户确认。
4. design §10.3 风险表：Q2 行改为「部分成立」与缓解（交互信号组合 + 已知限制）。

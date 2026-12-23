# LSP 域（语言服务器协议）

> `src-tauri/src/lsp/` 与 `src/features/lsp/`、`src/features/editor/` 相关装配的分层、
> 不变量与踩过的坑。任务源：`09-18-lsp-auto-import-diagnostics`（M1-M3 + F1-F7）。
>
> 与[质量指南](./quality-guidelines.md)的红线互补：本文件只记录 LSP 域**特有**约定，
> 通用规则不在此重复。

---

## 1. 三通道模型（D1/D2：Neeko 不实现语言逻辑）

输入 `fmt.Println()` 与"能编译"之间缺的信息 = **标识符 → 包路径绑定**（全仓符号索引），
只有语言服务器有权回答。编辑器职责 = 传输完备性 + 原子应用 + 呈现 + 交互策略。

| 通道 | 方向 | 载荷 | 时机 |
|---|---|---|---|
| A 补全接受 | 客户端拉 | `CompletionItem.additionalTextEdits`（含 snippet 合并单事务） | 输入中接受补全时 |
| B 诊断推送 | 服务器推 | `publishDiagnostics` → `lsp-diagnostics`（载荷含 `projectPath`） | 编辑中异步 |
| C 修正回路 | 客户端拉 + 服务器推 | `textDocument/codeAction` → `workspace/applyEdit` | 诊断出现后 |

**铁律**：禁止包名表、正则匹配、按语言分支 UI；禁止在客户端二次计算 import 位置
（D2 禁止旁路，`additionalTextEdits` 由 lsp-client 补丁原子应用）。语言差异一律数据化
为 `LspPlugin` 字段（`root_scope` / `detect_suppressed_by`，见 design §1.6），通用模块
出现 `language_id == "xxx"` 即 Block。

---

## 场景：workspace/applyEdit 跨层转发（C 通道后半段）

### 1. Scope / Trigger

- Trigger：server→client 的 `workspace/applyEdit` 必须到达已打开的编辑器并单事务落地，
  且**绝不能让服务端卡住**。`server_request.rs` 对未知请求回 `MethodNotFound` 是既有
  安全语义，新增方法必须进白名单显式处理（D4）。

### 2. Signatures

```rust
// server_request.rs
pub struct ServerRequestCtx<'a> {
    pub workspace_folder_uri: Option<&'a str>,
    pub project_path: &'a str,
    pub language_id: &'a str,
    pub transport: &'a dyn LspTransport,
}
pub fn respond_to_server_request(req: &Request, ctx: &ServerRequestCtx<'_>) -> Response
// transport.rs
fn push_apply_edit(&self, project_path: &str, language_id: &str, edit: &serde_json::Value)
```

```ts
// codeAction.ts / lspWorkspaceEdit.ts
requestCodeActions(projectPath, languageId, uri, range, diagnostics): Promise<LspCodeAction[]>
applyCodeAction(uri: string, action: LspCodeAction, resolveView = resolveEditorViewFromUri): boolean
applyWorkspaceEdit(edit: LspWorkspaceEdit, uri: string, resolveView: EditorViewResolver): boolean
```

### 3. Contracts

1. 白名单契约：`workspace/applyEdit` 转发 Tauri 事件 `lsp-apply-edit`，
   载荷 `{ projectPath, languageId, edit }`（`edit` 为原始 `WorkspaceEdit`，后端不解析）；未知方法
   仍 `MethodNotFound`，禁止无差别透传。
2. 乐观应答契约：后端回 `{ applied: true }` 即返，不等前端 ack（等 ack 需新命令 + 关联
   id + 超时，前端不应答即重演"服务端卡住"——本模块存在的理由）。代价是极端情况下
   applied 为真而编辑未落地，优于整个会话停滞。
3. 分流契约：前端按 `languageId` 分流（同 project 多 transport 各收各的），逐目标 uri
   一次 `dispatch`（单事务、单步撤销、同一份起始文档解析坐标）。
4. 范围契约：只作用已打开的编辑器页；未打开 → `warn + false`，不引入写盘路径。
5. 事件名契约：**事件名是协议常量，身份随载荷走**。四个名字
   `lsp-diagnostics` / `lsp-progress` / `lsp-session` / `lsp-apply-edit` 两端常量化
   （`lsp/types.rs` ↔ `shared/events.ts`），**名字里不含任何插值**，载荷必带 `projectPath`。
   禁止恢复 `{prefix}{project_path}` 形态：项目路径的字母表由用户/操作系统决定
   （空格 / `.` / `\` / `$` …），而 Tauri 2 只接受 `[alnum - / : _]` ⇒ `listen` / `emit`
   在「项目名含特殊符号」时直接失败，且**四条通道一起静默失效**（2026-12-01 真机事故）。
   前端路由的唯一收口是 `features/lsp/lspEventStream.ts`（每事件一次 `listen` + 按
   `payload.projectPath` 扇出）；消费侧不得各自再比较一份。
   护栏：`check_event_constants` A4（派生形态即红）+ `lspEventConstant.test.ts`（双端逐字互锁）。

### 4. Validation & Error Matrix

| 条件 | 行为 |
|---|---|
| `workspace/applyEdit` 到达 | 转发事件 + 回 `applied:true`（畸形缺 `edit` 也回真，转发 `Null`） |
| 未知 server 请求 | `MethodNotFound`（兜底回归测试钉死） |
| codeAction 请求失败/返回 null | 降级 `[]`（诊断行无灯泡，不弹错） |
| command-only 动作（无 `edit`）/ `source.*` | 不进 quickfix 菜单（`groupQuickFixActions` 只列带 `edit` 且非 `source.*`） |
| apply 目标未打开 / 零有效 edit | `false`，菜单保持打开让用户看到 |
| 坐标越界（诊断滞后） | `lspPositionToOffset` 夹紧（行超取末行、列超取行尾），不抛错打断整批 |

### 5. Good/Base/Bad Cases

- Good：Go 未导入符号诊断 → 灯泡"Add import" → import 落块、诊断消失。
- Base：服务器零动作 → 菜单仍有 ✨ Fix / ✨ Explain（B1：agent 自己改文件）。
- Bad：前端等 ack 后再回服务端 → 前端崩溃/未订阅时服务端永久挂起。

### 6. Tests Required

- `server_request.rs`：转发原样 + 乐观应答 + 畸形 + `MethodNotFound` 兜底。
- `lspWorkspaceEdit.test.ts`：多 edit 单事务、越界夹紧、未打开 `false`。
- `codeAction.test.ts`：失败降级 `[]`、分组过滤、桩 resolver 转发。
- `lspCompletionProbe` / transport：订阅分流、注销对称（`safeUnlisten`）。
- `lsp/transport.rs`：4 个载荷纯函数必带 `projectPath`（且既有字段不丢）—— `IpcTransport`
  需要 `AppHandle` 不可单测，契约只能钉在纯函数上。
- `lspEventStream.test.ts`：每事件仅一次 IPC `listen` / 畸形路径不进事件名 / 跨项目丢弃 /
  引用计数归零注销 / `listen` 失败可重试且无未处理 rejection。
- `lspEventConstant.test.ts`：双端名字逐字互锁 + 覆盖集完整性 + 无派生形态。

### 7. Wrong vs Correct

```rust
// Wrong：无差别透传 server 请求
_ => forward_everything(req)
// Correct：白名单显式项
"workspace/applyEdit" => { transport.push_apply_edit(...); Response::new_ok(...) }
_ => Response::new_error(req.id.clone(), ErrorCode::MethodNotFound as i32, ...),
```

```ts
// Wrong：lsp api 直引 editor 具体实现
import { resolveEditorViewFromUri } from '@/features/editor/api/editorViews';
applyCodeAction(uri, action); // 硬依赖，双向耦合
// Correct：注入 resolver（默认参数保持零改动）
applyCodeAction(uri, action, resolveView = resolveEditorViewFromUri);
```

---

## 2. 诊断单写点（D3：权威副本 + 可重建投影）

- 事实层：`lspStore.diagnosticsByProject[projectPath][uri]` 是唯一权威（publish 语义 =
  整体替换；会话边界两侧都清：终态 `error/stopped` + 新会话起点 `starting/initializing`）。
- 投影层：CM 波浪线是投影（`lspDiagnosticsProjection` 镜像 + reconfigure 重放），配置
  重建后自愈；禁止挂第二套 `linter()`（会与重放互相覆盖）。
- 面板与编辑器菜单共用 `groupQuickFixActions`，两端结构不漂移；诊断取 store 原始项
  （保留 `data`，部分服务器靠它匹配 quickfix），不读 CM lint state。

### 设计决策：波浪线模型（客户端不猜新鲜度，但用内容锚定挡陈旧坐标）

**Context**：编辑时旧错误波浪线不跟随错误代码位置——rust-analyzer 1.97.1 把「当前
版本号」盖在「旧分析坐标」上重发（文档版本钟 ≠ 分析新鲜钟，flycheck 缓存）。曾用
三层启发式防御（`keepSyntaxLayerOnly` 语法层过滤 / 内容锚定 / 越界检查），但客户端在
信息论上**无法判定**「坐标是新鲜还是陈旧」，任何启发式都既误杀又漏网（2026-09-22
实证：语法错误时隐藏全部语义诊断、跨行/无 token 诊断 fail-open 放行）。

**Options Considered**：
1. 严格化锚定 + 批级决策 —— 仍是猜测，跨行/无 token 诊断永远无法可靠锚定。
2. 对齐 VS Code：`DiagnosticCollection.set` 零过滤整批替换，信任服务器靠重推自愈。
   —— **试行失败**（2026-09-22 用户复测）：rust-analyzer 语义诊断重推慢（flycheck
   缓存），"短暂画错自愈"在本栈不成立；陈旧坐标被整批应用，把 lint/mirror 已**跟随
   正确**的旧波浪线拽回旧行（用户实测「编辑后旧波浪线跑到别的行」）。
3. settle 延迟窗口 —— 已试删，语义波浪线滞后。

**Decision**：**内容锚定（恢复）+ 逐条判定 + 混装批合并**。内容锚定是信息论上
**可判定**的唯一判据：点名 token 的诊断（E0425/E0433 的 message 含
`` `int32` ``）映射到当前文本切片，不含该 token → 坐标与文本不符 → 陈旧。**不做**
的信息论上不可能的判断（无 token / 跨行 / 映射失败的 fail-open 放行，靠服务器下一次
新鲜推送纠正）。**批级演进**：十七轮曾「任一条陈旧 → 整批拒绝」，但混装批
（陈旧 E0425 + 新鲜 syntax-error）会连带拒绝新鲜的 syntax-error（缺分号波浪线不显示）
——十八轮改为**逐条判定 + 合并**。

```ts
// applyFiltered 流程（2026-09-22 十八轮逐条合并修正）
// ① incoming.length === 0 → 清空（整体替换语义）
// ② 无 file?.doc        → 委托内层（版本门在其中）
// ③ isFresh(d) = rangeFitsDocument(doc, d.range) && anchorFitsCurrentText(view, d)  // 逐条
// ④ fresh = incoming.filter(isFresh)；stale = incoming.filter(!isFresh)
// ⑤ stale.length === 0 → inner(client, params)           // 全部新鲜：整批应用
// ⑥ fresh.length === 0 → return true                     // 全部陈旧：保留 lint 旧线
// ⑦ 混合：fresh 原样 + stale 用 lint 已跟随位置重建坐标后一并 inner
//    （lintPositionsByMessage 按 message 读 lint 当前渲染位置，plugin.toPosition
//     转回 LSP；lint 里也没有 → 丢弃，避免旧坐标画错位）
```

**保留**：内层 lsp-client 版本门（防「旧版本号+旧坐标」真实违规）；lint
`map(tr.changes)` 文本跟随（CodeMirror 天然行为，编辑时旧线随文本走——比 VS Code 更优）。

**删除**（clean cutover，grep 零残留）：`keepSyntaxLayerOnly`（语法错误不再隐藏语义
诊断）、`syntax_error_codes` 全链路（`LspPlugin` 字段+builder、`LspExtensionMapEntry`
DTO、registry 映射、rust builtin 声明、前端 `lspApi`/`languageMap`）。

**行为契约**：陈旧坐标（新版本号+旧坐标）由内容锚定拒绝，旧波浪线跟随文本不被拽回；
新鲜推送到达即纠正。语义诊断不再被语法错误隐藏（错误始终可见）。**逐条合并（18 轮）**：
混装批里新鲜诊断应用、陈旧诊断用 lint 已跟随位置重建后一并应用——既不连带拒绝新鲜的
syntax-error（缺分号必须显示），也不让陈旧 E0425 覆盖跟随正确的位置。**禁止**整批拒绝
（会连带拒新鲜条）或纯子集应用（会隐式清除被过滤诊断）。禁止重新引入 settle 延迟 /
指纹去重 / 语法层过滤等启发式。

**护栏测试**：`lspDiagnosticsMapping.test.ts` 17 用例——版本门/越界保留语义钉死；
「陈旧推送被锚定拒绝 → 跟随旧线不被拽回 → 新鲜推送应用到位」完整序列
（`edit_insert_line_then_stale_rejected_then_fresh_applies`）；「陈旧越界 E0425 +
新鲜 syntax-error 混装批 → 逐条合并 → E0425 保留 lint 跟随位置**且** syntax 点显示」
用户现场回归；未同步编辑窗口内陈旧重定位反解 syncedDoc、往返恒等不偏移；语法+语义
同批都应用（不隐藏语义）。

## 3. 重构台账（F1-F7，后来者勿回退）

| 项 | 约定 |
|---|---|
| F1 | `applyCodeAction` 只认注入的 `EditorViewResolver`；`runAiQuickFixAction` 走 `aiActionRegistry` 端口 |
| F2 | 终端创建（配额 `MAX_TERMINAL_TABS`/ID/排序）只住 `terminal/api/taskTerminal.ts`，editor 只调端口 |
| F3 | `aiActionRegistry` 与 `editorViews` 同构引用计数（`{handler/view, count}`），注销归零才删 |
| F5/F7 | `lspQuickFix.ts` 只装配；渲染（`quickFixMenuRender`）vs 派发（`quickFixMenuActions`）vs popup vs gutter 单向依赖；探针纯函数住 `lspCompletionProbe.ts` |
| 行数 | 非测试源码 <300 行；`lsp/types.rs:383` 含约 117 行内联测试（净源码约 266 行），属已知豁免；`instance.rs` 存量胖（1515 行 = 非测试源码 ~919 + 内联测试；10-10-lsp-failure-diagnostics-ownership 净 +150：诊断句柄接线 / 握手 drain / 内联证据与其用例），不扩范围 |
| F4 | shell 选择在执行层（`platform/shell_launch` 的 `cmd /c` vs `sh -c`），拼装层只做 sh 转义并显式委托注释 |

## 4. 导入策略三态（M4：R4/AC4，传输之上的唯一产品逻辑）

- 设置：`LspConfig.importStrategy: 'auto' | 'ask' | 'never'`（默认 `auto`；前后端缺字段
  回落 auto，`#[serde(default)]` 向后兼容）；读写走 settings 既有通道
 （`useAppConfig.mergeLspConfig` 单写点 + `patchLsp` 持久化 + `LspPanel` ToggleGroup）。
- 拦截点：`createThemedCompletionSource` 返回处逐项变换 `apply`（所有补全项必经之路，
  D2 禁止旁路，不改补丁包）：`auto` no-op；`never` 换只插入（单事务单 spec，不重算
  坐标与文本）+ 跳过 resolve 预热与选中解析；`ask` 有编辑弹确认（import 首行摘要预览，
  确认放行 / 取消只插入 / 通道故障 fail-open 到 auto），无编辑不打扰。
- 模块：`lsp/api/lspImportStrategy.ts`（纯函数 + 模块级同步缓存，`languageMap.customExtMap`
  同款模式）；CM6 option 无 `additionalTextEdits` 字段是既定事实，策略层只认"携带编辑"
  的 option 形态，禁止回头解析 LSP 载荷。
- 测试：三态行为差异 + 持久化 roundtrip + 缺字段回落 auto。

## 5. Problems 大项目性能（P1-P4：09-20-problems-perf + 分组增量）

> 触发：jdtls 初次构建短时对数百文件逐个 `publishDiagnostics`，N 次直写 → N 次订阅通知
> → 面板 N 次全量重投影（当时的 `buildGroups`，现为 `utils/diagnosticGroups.
> orderDiagnosticFileGroups`）+ 全行挂载，千行级卡顿。

- **P1 发布合并**：`subscribeToProject` 内 `pendingDiag` 待处理表 + `queueMicrotask` 单次
  flush；写路径收敛到 store action `setProjectDiagnosticsBatch(projectPath, entries)`
  （`patchDiagnosticsByProject` 是诊断切片唯一展开逻辑，单条 `setProjectDiagnostics` 与
  batch 共用 —— D3 单写点只此一份）。关键安全分支：会话边界 `pendingDiag.clear()` 防陈旧
  microtask 回写；卸载兜底同步 `flushPendingDiag()` 防丢尾。
- **P2 默认折叠**：`DiagnosticsPanel` 文件组数 > `COLLAPSED_GROUP_THRESHOLD`（20）默认折叠，
  折叠组零行渲染；`languageId` 按组算一次。`toggleCollapsed` 须按当前展开态翻转
  （`!(prev[uri] ?? defaultCollapsed)`）—— 默认折叠下首次点击必须展开。
- **P3 行 memo**：`DiagnosticRow`（`React.memo`）props 全稳定引用；`onJump` 在 Panel 层
  `useCallback` 稳定，上游 `ProblemsPanel.handleJump` deps `[activeProject, projectId]`
  （仅切项目变）。**契约**：无关 uri 的诊断对象引用必须不变（P1 合并保证），否则 memo
  浅比较失效。
- 护栏测试：`lspDiagnosticsBurst.test.ts`（200 uri ≤3 通知 / 同 uri 覆盖 / 卸载 flush 兜底 /
  会话边界清缓冲）、`DiagnosticsPanel.perf.test.tsx`（30 组折叠 / 20 组展开 / 无关 publish
  行不重渲染）。
- **分组增量契约（防回退）**：未变 uri 的数组引用不变 ⇒ 该分组既不重排也不重渲染
  （`DiagnosticGroup` / `DiagnosticGroupHeader` 的 memo，行再叠 `DiagnosticRow` 的 memo）。
  落点：`DiagnosticsPanel.perf.test.tsx`「does not re-render untouched group headers」。
- **列表投影每次 flush 重算（决策，非债务）**：`orderDiagnosticFileGroups` 每次 flush 重跑
  标签计算 + O(G log G) 排序（G = 文件组数）。实测 0.10ms / 200 组（含 `file://` 解析与路径
  归一；本机口径，非 SLA），且**与每文件诊断行数无关** —— 行数那一维已被折叠 + 行 memo 挡住。
  升级触发条件：G > 1000 或实测 flush > 1ms → 再考虑 `uri→label` 缓存（随 `projectPath`
  失效）。**虚拟滚动解决的是另一维（DOM 行数），两者不可互相替代。**
- **行 key 唯一性**：`diagnosticRowKeys` = 内容指纹 + 同指纹出现序号（指纹 `M-L-C-S` 自右
  分解唯一，序号消同指纹重复）。台账落点：`problems-row-key-uniqueness`。
- **折叠阈值 20（决策，非债务）**：`COLLAPSED_GROUP_THRESHOLD` 是首屏渲染策略，不是用户语义
  上可配置的事实（项目的诊断规模是客观属性，不是偏好）。若将来确需可变：改成 **prop +
  默认值**（依赖注入），不要进全局设置 —— 那要同时动 settings 类型 / 持久化 / 面板控件三处。

## 6. 诊断行展示：code 形态无关（勿回退）

- **单一策略点**：`lsp/components/diagnosticCode.ts`（`diagnosticCodeBadge` /
  `diagnosticCodeTooltip`）。Problems 行（`DiagnosticRow`）与编辑器 hover popup
  （`lspQuickFixPopup`）都走它 —— 消费侧禁止自判 `diagnostic.code` / `codeDescription`
  （红线 12 的同源要求：同一份语义只在一处分叉）。
- **规则**：字符串 code 原样展示（有 `codeDescription.href` → 渲染成链接，打开诊断文档）；
  数字 code **不占行尾**，原值进 `title`（悬停可查）；数字 code 且服务器给了文档链接时，
  链接保留、文案取 `source`（无 source 兜底 `docs`），不把数字摆到界面上。
- **为什么形态判据而非语言判据**：jdtls 把 Eclipse `IProblem` 的内部 ID（典型
  `16777218` = `0x01000002`）当 `code` 发出 —— 对用户是纯噪音；而 TS 的 `2339` 同样是
  数字却是有用的约定编号。**两者形状完全一致**，任何"按 languageId 分别处理"的写法都
  违反红线 15。将来若要真正区分，必须由服务器在载荷里给出可分辨的数据，而不是客户端猜。
- 护栏测试：`diagnosticCode.test.ts`（12 例，含数字/字符串/带链接/兜底文案）+ 面板级
  「`16777218` 不得出现在行上」「`2339` 不在行尾但进 title」。

## 7. 常见坑

1. **Vite 预打包缓存**：改 `patches/*.patch` 后只重启 dev 不够（lockfile 哈希不变仍命中旧
   bundle），必须 `rm -rf node_modules/.vite` 或 `vite optimize --force`。
2. **`AgentConfig` 加字段必同步测试字面量**：`tests/unit/agent_test.rs` /
   `state_test.rs` 全字面量构造，缺字段即整 target 编译失败（2026-09-20 实测）。
3. **能力声明 = 行为契约**：声明 `resolveAdditionalTextEditsSupport` /
   `progressReportProvider` 而无消费实现，会让 jdtls 切私有通道致功能静默丢失；删声明
   即修进度不可见。新增声明必须同时有消费点或说明。
   **反向同罪（2026-09-22，jdtls quickfix 缺失）**：**该声明却没声明**同样静默缺失——
   `textDocument.codeAction.codeActionLiteralSupport` 未声明时，jdtls 的
   `isSupportedCodeActionKind` 对未声明 valueSet 恒 false，**丢弃全部 quickfix**
   （Java 未导入包无任何修复项，而 gopls 不检查故 Go 正常）。修复：声明
   `codeActionLiteralSupport.codeActionKind.valueSet = ["quickfix", "source"]`，且
   **不声明** `resolveSupport`（无 `codeAction/resolve` 通道，声明会让 jdtls 推迟全部
   edit）。护栏：`client_capabilities_advertise_code_action_literal_support_without_resolve`
   （valueSet 含 quickfix + resolveSupport 不得出现）。原则：改 capabilities 前先问
   「哪段代码消费它」，同一 diff 给出消费点或删掉声明——漏声明与假声明是同一契约的两面。
4. **uri 必须与 didOpen 完全一致**：编辑器 quickfix 取 `useLspClient` 算出的 `fileUri`，
   不得自己再算（`tabLspDocumentUri` 对普通文件恒 `undefined`，曾致三入口静默 return）。
5. **`didOpen` 只有一个出口**（2026-09-21 实证，事故链完整）：后端曾有三条 didOpen 发送
   路径 —— `lsp_transport` 转发分支、`lsp_request` 的内联代开、`lsp_go_to_definition`
   的内联代开；后两者各自「读盘 + 手写 `version: 1` + 裸发」，其中 `lsp_request` 那条
   还不登记。后果：同一 uri 两条 didOpen → rust-analyzer 报
   `duplicate DidOpenTextDocument`；即便不报错，服务器按 v1 推诊断而
   `@codemirror/lsp-client` 手里的文档是 v0 → 版本门
   (`params.version != file.version`) **整批丢弃** → **Problems 面板有诊断、编辑器既没
   波浪线也没 gutter 灯泡**（两个数据源分叉的典型症状，极易误判成"LSP 没起来"）。
   收敛：`document_open::ensure_document_open`（读盘代开）与
   `LspManager::send_did_open`（唯一出口：重复先补 didClose、发送、登记）——版本号一律
   由登记表推进（`next_open_version`，首开 0、之后 +1），**禁止任何地方手写 `version: 1`**。
   取证手段：`[LSP] didOpen … (previous=…)` 与版本回退告警（`non-monotonic didOpen`）；
   前端侧 `TauriLspTransport.destroy()` 之后 `send()` 变哑（否则僵尸 client 能继续用自己
   的计数器写同一会话）。
6. **uri 必须与 didOpen 完全一致**：编辑器 quickfix 取 `useLspClient` 算出的 `fileUri`，
   不得自己再算（`tabLspDocumentUri` 对普通文件恒 `undefined`，曾致三入口静默 return）。
7. **文档登记表分「重启保留」与「停止清空」两把操作**（11-12-lsp-document-identity）：
   `session_store::take_session` 只摘会话对象（`open_docs` / `editor_owned` 活着），
   `close_session` 才是「会话就此结束」（清登记、清所有权、清 restart streak）。
   `manager::take_for_close` 按 `SessionCloseNotice` 分派：`Silent`（重启/崩溃重试）→
   `take_session`，`Announce`（stop/项目停用）→ `close_session`。
   **用错的后果（2026-11-12 修复前）**：重启后 `reopen_documents` 恒重放 0 条（死代码）⇒
   服务器端文档消失（无诊断无补全直到用户编辑）；`editor_owned` 一并清 ⇒ 后端按**磁盘文本**
   代开编辑器里的未保存缓冲区 ⇒ 诊断坐标整体错位（§7.5 的事故形态）。
   回归钉：`take_session_keeps_documents_and_ownership` /
   `close_session_clears_documents_and_ownership` / `restart_keeps_open_documents`。
8. **`didChange` 必须回写登记表**（同上）：生产路径只有 `commands.rs::lsp_transport` 的通用
   转发，在那里的 `textDocument/didChange` 分支调 `record_document_change`：
   `contentChanges` 里**没有 `range`** = 全量同步 → 文本 + 版本都更新；有 `range` = 增量 →
   只推版本（文本保持，重放时 `warn` 说明可能陈旧）。未登记的 uri **不造条目**（登记表 =
   「我们 didOpen 过的文档」）。
   为什么必须：重放用的是登记表里的文本，只在 didOpen 时写一次的话，重放出去的永远是打开
   那一刻的内容（服务器按旧文本分析）。根治方向（前端在会话就绪后重发 didOpen）已记在该
   任务 PRD 的 out of scope。
9. **IPC 主通道也有字节预算**（11-12-lsp-cross-layer-contracts，红线 4）：
   `lsp/types.rs::LSP_RESPONSE_MAX_BYTES`（2 MiB）+ `enforce_response_bytes(method, bytes)`。
   `lsp_transport` 的**所有**返回点收敛到单一出口 `commands.rs::transport_response(method, body)`
   （新增分支不再可能绕开）；`lsp_request` 在返回前用 `serde_json::to_vec` 量一次长度
   （多一次序列化是有意的 —— 不知道长度就无法判定）。**超限直接失败、不截断**：截断的 JSON
   会让前端解析出半个结果，比明确报错更难诊断。新增「原样转发服务器响应」的命令时必须过这个口。

10. **`id: null` 的 error 响应等于没响应**（12-01-lsp-failure-attribution）：
    `@codemirror/lsp-client` 的 `receiveMessage` 按 `r.id == value.id` 匹配 pending request，
    `null` 匹配不到 → 该请求挂到自身 `timeout`（默认 15s）才抛裸 `Request timed out`，
    而真实原因（spawn 失败 / 插件缺失）全部丢失。合成错误响应必须带**原请求 id**，
    通知（无 id）则不得合成 —— 详见「失败路径必须响应 / 归属 / 记忆」。
11. **补全结果的坐标基准必须与请求时文档一致**（2026-12-19 实证）：
    `@codemirror/lsp-client` 的 `completionResultRange(context, result)` 用 `context.state.doc`
    解释服务器返回的 `textEdit.range`，而服务器按 `didChange` 同步后的最新文本返回；若在
    completion source 内再套自持定时器延迟，延迟期间继续输入会让 `context` 比发请求时的文档旧
    → 换算出的 `to` 超出旧文档长度，autocomplete `accept()` 回放请求期间 transactions 时
    `ChangeSet.mapPos` 抛 `Position N is out of range for changeset of length M`（表现为
    `[Frontend Error]` toast）。去抖只能用 autocomplete 原生 `activateOnTypingDelay`
    （停顿后以当前文档重新构造 context）；回归 `lspCompletionCoordinateAlignment.test.ts`。

## 外部库归档浏览（12-17-external-libraries-tree，2026-12-17）

归档根（`ExternalRootKind::Archive`：JDK `lib/src.zip`、Maven `-sources.jar`）在文件系统里
只是一个文件 —— 列目录拿不到内容，而 JDK / 依赖源码全在 zip 里。按 IDEA 的「归档 = 可浏览的库」
处理：模块 → 包目录 → `.java` 叶子逐层展开，叶子只读打开。

| 层 | 契约 | 落点 |
| --- | --- | --- |
| 列举 | `subpath` 是**相对归档根的条目前缀**（不是文件系统路径）；返回 `archiveDirs` / `archiveFiles` + 首层 `archiveModules` | `lsp/external_root_list.rs::list_archive` |
| 纯逻辑 | 条目语法校验（防 `..` 逃逸）、按前缀列一层、扩展名过滤、上限 | `lsp/external_archive.rs`（零语言名） |
| 读取 | 条目落盘后返回真实路径 + 文本（512 KiB 上限，红线 4） | `lsp/external_archive.rs::read_entry` |
| 落盘布局 | **插件声明**（`LspPlugin::archive_materializer` + `archive_cache_subdir`） | `plugin/types.rs`，Java 实现见 `java_source_materializer::materialize_archive_entry` |

**核心不变量：落盘布局必须与该语言既有的源码缓存布局逐字相同。** 否则「文件树里点开」与
「定义跳转打开」会落到两个路径 ⇒ 同一份源码分裂成两个 tab，断点 key 也会两套。
护栏：`java_source_materializer` 的
`archive_browsing_materializes_into_the_same_layout_as_navigation`（JDK 侧）与
`archive_browsing_uses_main_jar_stem_for_dependency_sources`（依赖侧，stem = 主 jar 名去 `-sources`）。

**归档仍不进 Quick Open 索引**（既有决策）：归档内全量枚举成本高（JDK src.zip 数万条目），
入口是定义跳转与文件树逐层展开；搜索范围只到 `SdkStdlib` 根与 `DependencyCache` 依赖条目。

**远程限制**：归档列举与条目读取只支持 Local（远程要经目标环境落盘，属独立工作），
非 Local 返回明确 `InvalidInput` 而不是静默空列表。

## 外部库归档文件（Maven jar）可浏览（12-17-external-libraries-tree，2026-12-17）

**Bug**：Maven 仓库展开到底只有空目录，`.jar` 从不出现。

**根因（两层，缺一不可）**：
1. 依赖缓存根走文件系统列举，源码扩展名过滤（Java = `java`）把 `.jar` 全滤掉；
2. 即便列出来，门控 `authorize_root` 只认「注册根/条目精确相等」—— jar 自身不是注册条目。

**修法（IDEA 的 jar 库模型）**：

| 层 | 契约 | 落点 |
| --- | --- | --- |
| 扩展名 | `LspPlugin::archive_file_extensions`（Java `["jar"]`） | `plugin/types.rs` |
| 列举 | `split_archive_containers` 在**源码过滤前**摘出归档文件 → DTO `archiveContainers`（与 `files` 互斥） | `external_root_list.rs` |
| 形态判据 | `looks_like_archive_file`（只看扩展名） | `external_root_list.rs` |
| 权限判据 | `is_within_registered_root`（必须在 available 注册根**之下**，路径段边界；边界字符跟根路径自身语法走 —— POSIX 根只认 `/`，Windows 风格根（盘符 / UNC）`\` 与 `/` 皆是） | `external_root_list.rs` |
| 合成根 | `archive_file_root()` → `Archive` DTO，复用既有归档浏览 | `external_root_list.rs` |
| 无源码 | `list_children` 的 `has_sources` → `archiveHasSources`；前端给禁用提示行 | `external_archive.rs` / `externalLibraryTree.ts` |
| 行渲染 | 可展开归档文件：`is_dir=false` + `external.expandable`；有展开箭头，**点击是展开**（jar 是二进制，不能当文本打开） | `FileTreeRow.tsx` |

**为什么形态与权限是两条判据**：`looks_like_archive_file` 回答「这文件像不像归档」，
`is_within_registered_root` 回答「这个归档允不允许被读」——合在一起会把安全边界藏进
扩展名判断里。**权限必须先于形态独立成立**（红线 8），两者各自可单测。

**嵌套归档的门控 `rootPath`**：展开归档内的节点，门控路径一律用**归档路径**。
嵌套归档节点的 `meta.rootPath` 仍是外层依赖根（注册条目是那个目录）——拿它去列举只会
再列一遍上级目录（树里表现为自引用 / 环）；`archive.archivePath` 才是归档自身。
护栏：`useExternalLibrariesTree.test.ts` 的「Maven 仓库根下 .jar 可展开」用例。

**无源码 jar 不铺空包目录**：二进制 jar 只有 `.class`，过滤后 `archiveFiles` 为空；
若照常铺 `archiveDirs` 会给用户一串空目录（看起来就是「文件丢了」）。判据用整个归档的
`has_sources`，为 false 时只渲染**一条禁用提示**（IDEA 会反编译 `.class`，Neeko 不反编译）。

## 外部库「下载源码」（12-17-external-libraries-tree，2026-12-17）

无源码的二进制 jar 在树里给一个**可点的下载动作**（IDEA 的 Download Sources），而不是
「没有源码」的死提示。

**分层（红线 15）**：

| 层 | 契约 | 落点 |
| --- | --- | --- |
| 语言知识 | `LspPlugin::source_downloader`：二进制归档 → 源码下载计划（URL + 目标路径） | Java 见 `builtins/java_sources.rs` |
| 通用机制 | `download_to_blocking` / `verify_sha1` / `sources_sibling_of` / `require_local` | `lsp/source_download.rs` |
| 门控 | 与归档列举同源（`looks_like_archive_file` + `is_within_registered_root`） | `manager::download_archive_sources` |
| 触发 | 无源码提示行 `external.downloadSources` → 点击走下载 → `reload(archivePath)` | `externalLibraryTree.ts` / `FileTreeRow.tsx` |

**四条容易写错的判据**：

1. **落盘位置必须与二进制 jar 同目录**（`<stem>-sources.jar`）。Maven 布局如此，且
   jdtls / `java_source_materializer::sources_jar_for` 都按「同目录 sibling」查找 ——
   放别处会「下载成功但浏览仍找不到源码」。
2. **拿不到校验和就拒绝安装**。Maven 只发布 `.sha1`（`.sha256` 对多数构件 404）；把
   「无校验和」当成功会让未校验构件进入用户的依赖树。错误文案要说明是私服还是坐标解析错。
3. **下载是同步阻塞**（reqwest blocking + 文件 IO）→ 必须 `run_blocking`（红线 3）。
4. **幂等**：目标已存在直接返回 `reused: true`，不发网络请求 —— 重复点击不该重下几十 MB。

**下载后刷新用 `reload(archivePath)` 而不是重探根表**：`has_sources` 是列举时读 zip 得出的，
重新列举该归档节点即可让提示行换成真实源码条目；重探根表既慢又没必要。

**已知限制（明确记录，不假装支持）**：只解析标准 Maven 布局；Gradle 缓存
（`~/.gradle/caches`）与私服构件不在范围内 —— 反解出的中央仓库地址对私服构件会 404，
错误文案必须说清「可能来自私服，请手工放置 sources jar」。

## 外部库交互对齐 IDEA：源码 jar 是内部产物（12-17-external-libraries-tree，2026-12-17）

**事故三条**：下载点击无反馈；下载完不自动展示；树里同时列出 `x.jar` 与 `x-sources.jar`。

**第 3 条是设计错误**：IDEA 的 Maven 依赖只显示一个 `guava-33.0.jar`，展开即包目录；
源码 jar 是实现细节。把它当独立库列出来 = 把内部布局泄漏给用户。

| 关注点 | 契约 | 落点 |
| --- | --- | --- |
| 树里不列源码 jar | `is_sources_archive()`（大小写不敏感，`sources-demo.jar` 不误判） | `external_root_list.rs` |
| 浏览解析 sibling | `effective_archive(binary)`：有 `<stem>-sources.jar` 用它，否则二进制 jar | `external_archive.rs` |
| 列举与读取同源 | 两条通道都走 `effective_archive` | `list_archive` / `read_entry` |
| 子节点归档上下文 | 继承 `archiveSourcePath`（实际来源归档），否则读取回到二进制 jar | `externalLibraryTree.ts` |
| 下载反馈 | `external.downloading` → 行内 spinner（`role="status"`），重复点击抑制 | `FileTreeRow.tsx` |
| 下载后展示 | `reload(archivePath)` 后未展开则 `toggle` | `useExternalLibrariesTree.ts` |

**核心判据：二进制 jar 自己永远没有 `.java`。** 「有没有源码」只能问
`effective_archive(binary)`，直接问二进制 jar 会恒 false —— 症状是「下载成功 → 树里仍显示
无源码 → 再给下载按钮」的死循环。护栏：
`effective_archive_prefers_sibling_sources_jar`（含 `has_sources == true` 断言）。

**可见反馈不是 UI 装饰**：`downloadingPath` 若只写不读，用户点了会以为没生效（本次事故形态）。
状态必须落到**行**上（`external.downloading`），并抑制重复点击（后端虽幂等，但并发请求是浪费）。

## 外部库下载入口：jar 行尾图标（12-17-external-libraries-tree，2026-12-17）

无源码的 jar 不再铺「提示行」：**下载图标直接挂在 `xxx.jar` 行尾**（IDEA 的 Download Sources），
hover 提示 `Download xxx-sources.jar`；无源码时展开**没有任何子行**。

| 关注点 | 契约 | 落点 |
| --- | --- | --- |
| 目录层分流 | `partition_archive_containers(containers, all_files)` → 可展开 / 缺源码（挂图标） | `external_root_list.rs` |
| 判据 | 只看**文件列表**里有没有 `<stem>-sources.jar`（不 stat，远程同样成立） | 同上 |
| DTO | `downloadableArchives: [{ path, sourcesName }]` | 同上 |
| 图标 | `ExternalDownloadButton`（`title` = hover 提示，下载中变 spinner 且禁用） | `FileTreeRow.tsx` |
| 下载后刷新 | `reload(entry.parentId)` → 行变可展开；再 `toggle(archivePath)` 自动展开 | `useExternalLibrariesTree.ts` |

**三条容易写错的判据**：

1. **目录层不知道每个 jar 有没有源码**：`archiveHasSources` 是**归档层**（列出某个 jar 内容时）
   的字段，目录层拿不到。因此目录层必须自己分流（`downloadableArchives` vs `archiveContainers`），
   而不是复用归档层的字段。
2. **下载后刷新父节点**：行上的下载图标由**父层**列举决定 —— 只 reload 归档节点的话图标不会消失、
   行也不会变可展开（用户会以为下载没生效）。顺序：`reload(parentId)` → `toggle(archivePath)`。
3. **sibling 按文件列表的原串查找，不得经宿主 `Path` 重拼**：列举结果是**目标环境语义**的字符串
   （WSL/SSH 的 `find` 输出恒为 `/`），而 `sources_sibling_of(..).to_string_lossy()` 是**宿主**
   `Path` 语义 —— Windows 上 `with_file_name` 把最后一段换成 `\`
   （`/m2/x.jar` → `/m2\x-sources.jar`），与原串永不相等 ⇒ 所有 jar 被判成「缺源码」
   （2026-12-18 Windows CI）。走 `source_download::sources_sibling_str`：文件名仍由
   `sources_sibling_of` 推（命名规则仍只有一处），目录前缀按输入原样拼回。护栏
   `partition_looks_up_the_sources_sibling_in_the_listings_own_string_form`
   （用「连续分隔符被归一」这一任意宿主都可复现的形态钉住，Windows 单分隔符的形态本地跑不出来）。

**hover 提示的文件名由后端给**（`sourcesName` / `archiveSourcesName`）：命名规则
（`<stem>-sources.jar`）只有 `source_download::sources_sibling_of` 一处，前端不重拼 ——
两处各写一遍会「提示的名字和下载下来的不一样」。

## 外部库树展示：根显示版本、归档全条目、无分类徽标（12-17-external-libraries-tree，2026-12-17）

**用户反馈四条**：行尾不要 `jar`；归档展开看不到 `META-INF` 等非源码文件；`JDK Sources`
这类固定文案无信息量；`Archive`/`DependencyCache`/`SdkStdlib` 徽标全部删除。

| 关注点 | 契约 | 落点 |
| --- | --- | --- |
| 根展示名 | `label + " " + version`（`Go 1.22.3` / `JDK 21.0.2` / `Rust 1.79.0`） | `ExternalRootProbe::version_probe` |
| 版本来源 | 插件数据：`VersionProbe::Exec`（`go version`）/ `Script`（`cat <JDK>/release`）+ `VersionParser` | `plugin/types.rs`、`builtins/versions.rs` |
| 归档条目 | **不按扩展名过滤** —— 所有条目可见；`extensions` 只判定 `has_sources` | `external_archive.rs::list_children` |
| 徽标 | 删除 `kind` / `archiveModule`；行尾只留下载图标，hint 只进 `title` | `types/file.ts`、`FileTreeRow.tsx` |

**三条判据**：

1. **版本是附加信息，不是可用性判据**：版本探针失败 → 回退静态 label，**不影响根注册**
   （否则「装了 JDK 但 `release` 读不到」会让整棵 JDK 库消失）。
2. **`java -version` 不可用**：它把版本打到 **stderr**，且依赖 PATH 上的 `java`（可能与
   jdtls 用的 JDK 不同）。Java 的版本只能读 `<JAVA_HOME>/release`（`JAVA_VERSION="21.0.2"`）。
3. **归档不是源码目录**：过滤掉非 `.java` 条目会让 `META-INF/MANIFEST.MF`、`module-info.class`、
   资源文件在树里"消失"（用户以为文件丢了）。IDEA 的 jar 视图同样列出全部条目。

**版本解析器集中在 `builtins/versions.rs`**：三个解析器形态一致（一行文本 + 首段版本号），
集中后单测一次覆盖；「该跑哪条命令」仍留在各 builtins 的探针声明里（红线 15）。
解析不出返回 `None`，**不返回占位串**（占位串会被当成真版本显示）。

## 外部库：一条知识只能有一个判据（12-17-external-libraries-tree，2026-12-17）

重构轮（用户反馈修完后按第一性原理复盘）。问题不是「代码不好看」，而是**同一个概念被
判了多次**，每次都可能独立漂移。四处已收敛：

| 概念 | 曾经的表述点 | 现在的唯一来源 |
| --- | --- | --- |
| 扩展名匹配 | 4 处各自实现（`looks_like_archive_file` / `filter_and_cap_files` / `split_archive_containers` / `extension_of`），大小写与「是否先取 basename」各不相同 | `external_archive::{normalize_extensions, matches_extensions}` |
| `-sources` 后缀 | `is_sources_archive`（大小写不敏感）+ `sources_sibling_of`（大小写敏感） | `source_download::is_sources_stem`，两者都从它派生 |
| 「语言 → 插件」解析 | `list_external_root_files` 里同一 plugin 查两次 | 一次 `resolve_by_language`，两处取字段 |
| 归档「首层模块名」 | `archive_modules` 字段（后端算一遍、前端零消费） | `archive_dirs` 已经是模块层的唯一表达 |

### 大小写判据分叉是**真 bug**，不是风格问题

实测（修复前）：

```
A-SOURCES.JAR: hidden_by_is_sources_archive=true  sibling=Some("/m2/A-SOURCES-sources.jar")
```

`is_sources_archive` 认为它是源码 jar（从树里隐藏），`sources_sibling_of` 认为它不是
（给它的主 jar 拼出 `A-SOURCES-sources.jar` 作为**下载目标**）。后果：用户在磁盘上早有
该文件，却被提示下载一个名字不同的变体。

护栏：`sources_suffix_case_folding_is_consistent_across_both_readers` —— 对同一批名字
**同时**断言两个函数的答案，任何一个改判据就变红。

### DTO 里的死字段要删，不要留作「以后可能用」

`archive_modules` / `archive_sources_name` 都是上一轮设计的残留：后端算、前端不读。
代价是 11 字段 DTO 里 2 个永远为默认值，且**每个测试字面量都要写一遍**
（26 处 `archiveModules: []`）。删除后 DTO 9 字段、测试字面量少一半、
`list_archive` 里那段 `BTreeSet` 首段去重整段消失。

判据：新增 DTO 字段时先写消费点；写不出消费点就是死字段。

### 远程列举不依赖 GNU 扩展

`find -printf '%y %p\n'` 是 **GNU find 扩展**，BSD find（macOS）直接报
`-printf: unknown primary or operator`（实测）。改成两次 `-type f -print` /
`-type d -print`：多一个进程，换来任何 POSIX 系统都成立。
`-maxdepth` 同为扩展但 macOS 与 GNU 都支持，保留并在函数文档注明前提。

## 归档列举：目录条目不是文件（12-17-external-libraries-tree，2026-12-17）

**事故**：Java 项目里展开 Maven jar，`META-INF` / `cn` 各显示**两份且互相覆盖**
（同一行叠着两个文件名，`MANIFEST.MF` 上面压着 `maven`）。

**根因**：zip 有**显式目录条目**（`META-INF/`、`cn/`，本机 hutool jar 761 条里有 71 条）。
`normalize_entry` 剥掉末尾 `/` 得到 `META-INF`，`child_of` 对它 `split_once('/')` 返回
`None` ⇒ 判成 **leaf** ⇒ 进 `files`；同一条 `META-INF/maven/…` 又让它进 `dirs`。
于是**同一路径同时在两个集合里**，前端 `pushArchiveNode` 用同一 id 生成两个节点
⇒ React key 冲突 ⇒ 两行叠在同一个 `translateY`（看起来像行高错乱，实际是 key 冲突）。

| 层 | 契约 | 落点 |
| --- | --- | --- |
| 后端 | `raw.ends_with('/')` 的条目**直接跳过**（目录条目只是元数据） | `external_archive.rs::list_children` |
| `has_sources` | 同样排除目录条目（`java/` 归一化后末段为空，无意义） | 同上 |
| 前端保险 | `dirs` 优先，`files` 里与 `dirs` 重名的跳过 | `externalLibraryTree.ts::buildExternalChildren` |

**判据：`dirs ∩ files = ∅`**。这是不变量而不是「顺手去重」—— 两者相交就必然产生
同 id 节点，而 React key 冲突**不会报错**，只表现为视觉重叠（极易误判成行高问题）。

护栏：`directory_entries_are_not_listed_as_files`（含交集断言）、
`directory_entries_are_ignored_under_prefix`（嵌套前缀）、
`real_sources_jar_first_level_has_no_duplicate_entries`（真实 jar，无则跳过）；
前端 `externalLibraryTree.test.ts` 的「归档子项 id 唯一」。

## 外部根展示名带版本：版本探针三形态（12-17-external-libraries-tree，2026-12-17）

固定文案（`JDK` / `GOROOT`）对用户零信息量 —— IDEA 展示的是 SDK 名称 + 版本。
版本是**语言知识**（用哪条命令问、文件在哪），因此由插件声明
`ExternalRootProbe::version_probe`（红线 15）；通用 runner 只执行与拼接。

| 形态 | 用途 | 例子 |
| --- | --- | --- |
| `Exec` | 问工具自己（stdout） | `go version` → `Go 1.22.3`、`rustc --version` → `Rust 1.79.0` |
| `Script` | 经目标环境 shell 跑脚本体 | 需要自己拼路径的场景（尽量避免） |
| **`FileUnderRoot`** | 读**本探针已解析出的根路径**之下的文件 | Java `release` → `JDK 21.0.2` |

**为什么需要 `FileUnderRoot`（实测事故）**：Java 最初用 `Script` 形态
`cat "${JAVA_HOME:-$(dirname $(dirname $(command -v java)))}/release"` ——
macOS 的 `/usr/bin/java` 是 **stub**，`dirname dirname` 得到 `/usr`，`/usr/release`
不存在 ⇒ 脚本非零退出 ⇒ 版本永远取不到，树里只显示静态 `JDK`。
而同一个探针的 `JavaHome` op **已经**解析出真实 JDK home（`java -XshowSettings:properties`
→ `java.home`）。让探针以**自己的基准路径**拼相对文件，就不需要 shell、不需要
`$JAVA_HOME`、WSL/SSH 同样成立。

| 判据 | 契约 |
| --- | --- |
| 基准来源 | `root_label_with_version(target, probe, base)` 的 `base` = 探针**原始候选**（未拼 `path_suffix`） |
| 文件读取 | 走 `common::file::external::read_external_file`（统一 reader，红线 1/3），失败/二进制回 `None` |
| 失败语义 | 版本是**附加信息**，探针失败回退静态 label，**不影响根注册**（否则用户会因为版本读不到而失去整个库） |
| 禁止 | 通用层出现 `java` / `jdk` 字面量（红线 15）；用 `getComputedStyle` 式的 shell 猜路径 |

**测试**：`file_under_root_version_probe_reads_relative_to_base`（人造 home + `release`）、
`real_jdk_home_yields_java_version`（走真实 `resolve_java_home` + 真实 `release`，
本机无 JDK 时跳过）。

## 外部库列举：树看全部、索引只看源码（12-17-external-libraries-tree，2026-12-17）

同一个列举命令服务两个消费者，**扩展名过滤必须由调用方决定**，不能写死：

| 消费者 | `filter_extensions` | 理由 |
| --- | --- | --- |
| 文件树 | `false` | 用户要在库里看到真实内容（`README.md` / `LICENSE` / `*.properties` / 无扩展名） |
| Quick Open 索引 | `true`（缺省） | 只收源码；否则 `README.md`、`testdata/` 污染文件搜索 |

| 层 | 契约 | 落点 |
| --- | --- | --- |
| 后端纯函数 | `cap_sorted`（去重排序 + 上限，不过滤）vs `filter_and_cap_files`（带扩展名过滤） | `external_root_list.rs` |
| 命令参数 | `filterExtensions: Option<bool>`，**缺省 true**（既有调用方语义不变） | `lsp_list_external_root_files` |
| 树调用方 | 显式传 `filterExtensions: false` | `useExternalLibrariesTree.ts` |

**为什么不做成全局放开**：Quick Open 是**按名搜索**，把 `pkg/mod` 下的 `README.md`、
`testdata/` 塞进索引会让「输入 foo.go 出现几十个无关结果」。两个消费者的语义不同，
必须由调用方声明 —— 默认值取**索引**侧（更保守），树显式 opt-out。

**与归档通道的一致性**：归档内 `list_children` 也**不过滤**（`.class` / `MANIFEST.MF` 可见），
`extensions` 只用于判定 `has_sources`。两条通道对「用户能看到什么」的答案必须一致。

## 外部库右键菜单（12-17-external-libraries-tree，2026-12-17）

外部库是**只读**的，右键菜单因此只有非破坏性动作（IDEA 模型）：打开、复制路径、
在文件管理器中显示、重新加载、重新探测工具链。**不出现**新建 / 重命名 / 删除 / 移动。

| 关注点 | 契约 | 落点 |
| --- | --- | --- |
| 菜单构造 | 纯函数，`meta === null` 表示顶层合成节点；禁用项不带 `action` | `features/file/utils/externalLibraryContextMenu.ts` |
| 分流 | 外部节点开自己的菜单；工作区节点仍走 `useFileContextMenu`（两套语义不混） | `features/file/hooks/useFilesPanelExternalTree.ts` |
| 重新探测 | `refresh(force=true)`；**只替换命中的语言**，保留其余语言快照 | `features/lsp/store/externalRootsStore.ts` |
| 展开态保真 | 重探换模型**不得**清空展开态与已加载子项（复位判据是「输入变化」而非「模型变化」） | `features/file/hooks/useExternalTreeExpansion.ts` |

**两条容易写错的判据**：

1. **禁用项不编造空 action**：`ContextMenuItem` 的 `disabled: true` 与 `action` 在类型上互斥 ——
   给禁用项配 `() => undefined` 会把「点了没反应」变成合法形态（2026-12-09 分支菜单的 `Delete` 事故）。
2. **复位判据是输入而非模型**：`useEffect(..., [model])` 复位会让每次 Rescan 都折叠整棵树。
   复位键必须是 `projectPath + languagesKey`。

**归档节点的路径形态**：条目不在磁盘上，`Copy Path` 给 `<archive>!/<entry>`（`!` 分隔归档与条目），
`Reveal in File Manager` 对归档节点不出现（没有可显示的目录项）。

**行数 ratchet 教训**：功能加在既有 hook 里会把 `useExternalLibrariesTree`（282→368 行）与
`FilesPanel`（300→313 行）推过线。拆分判据是**数据所有权**：快照→模型、展开态/子项缓存、
菜单渲染三块互不依赖，因此各成一个 hook / 组件，而不是按行数硬切。

## 外部库切换项目不串数据（12-17-external-libraries-tree，2026-12-17）

**事故**：切换项目后 External Libraries 继续显示上一个项目的库树。

**根因是两条独立路径，都不是「忘了清空」**：

1. 快照模型只在「无项目 / 无语言」时 `setModel(EMPTY)` —— 切到另一个**有语言**的项目时，
   旧模型会一直渲染到新项目的 `ensure()` 返回（异步窗口内可见旧库根）。
2. 展开态 / 子项缓存 / 懒加载元数据的复位写在 `useEffect(..., [resetKey])` —— effect 晚一帧，
   新项目首帧带着旧项目的状态渲染；且重探时会把旧项目的快照并进新项目结果。

**契约：状态带输入键，键不匹配即视为空。** 不用 effect 抢时序 —— 那类修法只在「重置比渲染早」
时成立，而异步加载永远给不出这个保证。

| 状态 | 键 | 落点 |
| --- | --- | --- |
| 快照模型 + 快照表 | `projectPath \u0000 languagesKey` | `features/file/hooks/useExternalSnapshotModel.ts` |
| 展开态 / 子项 / 加载态 / 选择态 / extraMeta | 同上（`resetKey`） | `features/file/hooks/useExternalTreeExpansion.ts` |

**派生而非清空**：`state.key === key ? state.value : EMPTY`（EMPTY 是模块级常量，身份稳定）。
写入助手永远写「当前键」的槽位，于是旧槽自然被丢弃 —— 复位 effect 可以整段删掉。

**重探也要判键**：`rescanLanguages` 只在 key 匹配时复用 `snapshotsRef`，否则从空表开始；
否则「切项目后点 Rescan」会把上一个项目的根并进新项目（`rescan` 是唯一跨语言合并点）。

护栏：`useExternalSnapshotModel.test.tsx`（悬挂窗口内模型为空 / 语言变化换模型 / 切项目后重探不合并）
+ `useExternalLibrariesTree.test.ts`（切项目后 rows 为空 → 新快照到达只显示新根且不继承展开态）。

**通用判据**：任何「按输入分槽」的派生状态，槽位键必须与输入同源并参与派生判定。
「用 `useEffect` 清空另一个 state」是双数据源（状态存在但当前无效），只在同步重置时才成立。

## 失败诊断归属：证据锚定身份键（10-10-lsp-failure-diagnostics-ownership，勿回退）

> 事故：项目用 `rust-toolchain.toml` 钉的 toolchain 未装 rust-analyzer 组件，rustup 代理
> 在**项目根**报 `Unknown binary 'rust-analyzer'`；而 Neeko 的诊断证据挂在「成功后才有」的
> 会话对象上（失败即蒸发），版本探测又跑在**应用默认目录**（同一失败拿到绿灯），
> 失败文案只剩传输层症状「no response received」。点「View logs」得到
> `No LSP session for: <project>:<lang>`。

**原则 1（P1）：证据宿主 = 会话身份键 `(project_path, language_id)`，不是进程对象。**

- `lsp/attempt_diagnostics.rs` 的 `AttemptDiagnosticsStore`（与 `profiles` 平级）承载证据。
  **写只走句柄**（`begin` 返回 `Arc<AttemptDiagnostics>`：`push_line` / `record_failure` /
  `record_success` / `tail_inline`），**读才走 key**（`with`，键不存在返回 `None` 不报错）。
- `begin` **铸造新条目（新 `Arc`）**而不是原地清空：旧代句柄的迟到写入落进孤儿条目 ——
  不混进新一次尝试（重启竞态）、不复活被驱逐的键（AC7/AC8 的结构保障）。
  `begin` 只允许出现在 `get_or_create_session` **慢路径**（`gate.lock()` + 二次 recheck 之后、
  插件解析之前）。放 fast path 会让每条 hover / didOpen / didChange 清空活会话日志。
- **终态单写者**：装配期失败（插件/exec target/transport/build）由 manager 经本次尝试的
  句柄写；运行期崩溃由 reader 线程写。session 内部只写 log 证据，**不**写 outcome；
  失败文案随 `Err` 上抛、由 manager 一次落账（log + outcome 同源，**不得**在两处各推一遍 ——
  否则 View logs 里同一条消息出现两次）。
- **证据两侧都有界**（红线 4，两个边界两个手段）：**写入侧** `LogRingBuffer::push` 按
  `LOG_LINE_MAX_BYTES`（4KB，字符边界截头 + 截断标记）封顶单条 —— 「条目有界」是环的数据
  不变量；**读取侧** `get_server_logs` 按 `LSP_SERVER_LOGS_MAX_BYTES`（1.5MB，与
  `DIFF_PAYLOAD_MAX_BYTES` 同口径）封顶单次载荷，超预算丢更旧的条目。
- **度量只做一次，读路径纯算术**：JSON 字节数在 `push` 时算定并存进 `StoredEntry.json_bytes`
  （真实序列化长度，控制字符转义最长 6×，按内容字节近似会被击穿），`snapshot` 只做加减 ——
  序列化不再随读取次数重复发生；账目与真实序列化长度的一致性由
  `stored_byte_accounting_matches_real_serialization` 逐一比对。
- **最新一条是无条件下界**：`snapshot` 对最新一条**无条件纳入**（「至少给出一点证据」，
  与 `tail_text` 对首行同规则），故返回载荷 `≤ max(预算, LOG_ENTRY_JSON_MAX_BYTES)`
  —— 空数组与无界载荷同时不可达；`manager.rs` 用 `const _: () = assert!(…)` 在**编译期**
  钉住「IPC 预算 ≥ 单条最坏形态」。
- **失败消息必须内联证据尾部**：`tail_inline(TAIL_INLINE_MAX_BYTES)`（2KB 上限，红线 4）；
  终态文案由进入终态的**写者一次合成**并存入 `Lifecycle`（capture-at-transition）——
  `crash_message(server, tail)` 是唯一构造函数（`"{server} exited unexpectedly | stderr: …"`，
  对齐 DAP 惯例），事件与快照投影同一份字符串，读者不得各自重建。
- **确定性驱逐**：项目移除/停用（`close_sessions_for_project`，与 `profiles.remove` 同调用点）
  调 `evict_project`；按条目自持的 `project_path` **精确相等**匹配（不做键字符串前缀 ——
  路径含 `:` 也不误伤）。
- **握手等待不得挂死**：reader 线程退出时 `drain_pending` 摘除全部在途发送端，
  否则 sender 留在 map 里会让 `LspSession::new` 的 `blocking_recv` **永久阻塞**
  （mode ⑤/⑥「子进程秒退」不可解释的根因，2026-10-11 实测 oneshot 语义后补修）。

**原则 2（P2）：可用性判据与消费点同环境、同语义。**

- `lsp/spawn_spec.rs` 的 `LspExecContext { target, cwd, env }` 是探测 / 启动 / 安装
  **唯一**的「在哪执行」；`process.rs` 的 `probe_command` / `spawn_lsp_process` /
  `run_command_streaming` 只接受该上下文 —— **「不带 cwd 的探测」在类型层面不可表达**。
- 探测形态判据（方案 A「分形」，`classify_probe_run`，不按语言分支）：
  `Err`（执行不了）→ **直接失败**（真实启动必以同一错误失败，不白跑 spawn）；
  `非零 + stderr 非空`（可执行但拒绝应答）→ 记证据并**继续启动**（由 spawn + 握手兜底，
  不得因「不支持 `--version`」误杀）；超时 / 无 stderr → 仅记录，不判定。
- PATH 存在性（`check_plugin_installed`）只作为**自安装门控**；「能不能应答」由 probe +
  真实启动回答（R4：判据的失败必须能被诊断通道解释）。
- **下载式安装的产物在目标环境的 `~/.neeko/bin`**（jdtls 包装脚本）：Local 由
  `host_path::prepend_neeko_bin` 把该目录置顶到进程 PATH，WSL/SSH 没有。故
  `check_binary_installed` 在 PATH 未命中时**再按绝对路径判一次**（`$HOME/.neeko/bin/<bin>`，
  由目标 shell 展开）—— 否则远端每轮会话创建重下 ~100MB 再报「装完仍找不到」
  （11-12-lsp-install-lifecycle）。
  **已知局限**：本轮只修判据、不注入 exec env PATH ⇒ 远端「已装但不在 PATH」时判据为真而
  spawn 仍失败。失败文案必须说清这一点；完整修法（每目标 PATH 前缀）已记该任务 out of scope。
- 探测 / 启动失败文案附插件 `install` 数据给出的修法提示（`installer::install_hint`，
  数据驱动，红线 15）。

**护栏**（违反即回退）：`manager.rs` 的 `failed_creation_keeps_diagnostics_readable` /
`never_attempted_key_reads_empty_not_error` / `alive_session_fast_path_does_not_reset_diagnostics` /
`server_logs_read_stays_within_ipc_budget`；
`attempt_diagnostics.rs` 的生代隔离 / 驱逐不复活 / 精确驱逐 / 环与内联上限；
`log_ring_buffer.rs` 的单条截断（字符边界 + 标记）/ 账目=真实序列化 / 读预算（条数 + 字节 + 最新一条下界）；
`process.rs` 的形态表逐行 + cwd 断言 + AC1b 组合；`lifecycle.rs` 的 capture-at-transition；
`instance.rs` 的 `await_init_response_fails_fast_when_reader_dead`。

**晋升触发条件**：出现**第二个**「失败后按身份查询长证据」的消费点时，把
`AttemptDiagnosticsStore` + `LogRingBuffer` 从 `lsp/` 提升到 `common/` —— 候选：
① DAP `stderr_buf` 的无界 `String`（`dap/transport.rs`）；② 终端任务域（任务进程失败后的
日志可达性）；③ 会话列表 / chip 需要失败尝试（把 `session_store` 与诊断合并为 per-key cell）。
未命中前不动（YAGNI）。

## 失败路径必须响应 / 归属 / 记忆（12-01-lsp-failure-attribution）

> 事故：Lua 项目没装 `lua-language-server`（且无自动安装方式）。每开一个文件弹
> `[Frontend Error] LSP request timed out`，恰好 15s。后端早已 `emit_session_error`（chip 正确），
> 但前端在三处把失败丢了，且后端每条消息都重试一次 probe+spawn。

LSP 是请求-响应协议：客户端对每个请求起计时器，**服务器侧任何「失败但不响应」的路径在客户端
都等价于「服务器挂死」**。因此失败处理的正确性判据是四条不变量，不是「有没有记日志」：

| # | 不变量 | 违反后果 |
| --- | --- | --- |
| I1 完备性 | 每个请求必须得到恰好一个响应（result 或 error），或被显式取消 | 退化为超时；原因丢失 |
| I2 归属 | error 响应必须携带**原请求 id**（`id: null` 只对通知 / 解析错误合法） | 客户端匹配不到 → 等同 I1 违反 |
| I3 一次可见 | 一次失败场景一条用户可见信号，落在 chip + View Logs | 每文件一条 toast → 用户开始忽略所有 toast |
| I4 记忆 | 同 (project, language) 的创建失败在显式重试前不重复探测 / spawn | 每次 hover / didOpen 都起一次真实进程 |

**前端（`transport/tauriLspTransport.ts` + `hooks/lspClientManager.ts`）**

> 后端如何分类「请求级 vs 会话级」失败、何时重启，见下文
> 「请求级失败 vs 会话级失败」——本节只管**失败到达前端后**不得退化成超时。

- `send()` 的 invoke 失败必须按 message 的 `id` 合成 error 响应（`typeof` 判据，**`id: 0` 合法**）；
  无 id（通知）**不合成任何响应** —— 否则客户端会 warn `response for non-existent request null`。
- 失败上报按 (projectPath, languageId) 的 **episode** 去重（成功即复位）。**不能用 transport
  实例字段**：池失效让失败的 transport 变成一次性对象，实例级去重会退化成「每文件一条」。
- `client.initializing` **必须有 catch**（`index.d.ts:299` 的公开字段，`connect()` 把 initialize
  的 rejection 接到它）—— 无人接就是 unhandled rejection ⇒ 全局 toast。失败只落日志（chip 是
  用户可见面），并 `handle.invalidate()`（**句柄绑定**，见下条）。
- 池的**两条**生命周期操作都必须**绑定到本次 acquire**（`CacheHandle.release` /
  `.invalidate`），不能按 key：失效删条目后同 key 会建新条目，旧持有者按 key 归还会把新条目
  减到 0（正在用的 client 15s 后被销毁），按 key 失效则会把刚建好的新条目当场删掉
  （该 key 永远起不来）。回归钉：`stale_release_does_not_release_a_new_entry_for_the_same_key`、
  `stale_invalidate_does_not_destroy_a_new_entry_for_the_same_key`。
  `release` 与 `invalidate` **不互斥**：文件可能在 initialize 还在飞时就关闭（已排 idle 销毁），
  失败随后才到 —— 仍必须能吊销。

**后端（`lsp/creation_failure.rs` + `manager.rs`）**

- `CreationFailureCache`（`lookup(key, now)` 纯判据 + `record` + `clear` + `evict_project`），
  `CREATION_FAILURE_COOLDOWN = 30s`。冷却命中在 `attempt_diag.begin` **之前**返回缓存错误 ——
  零探测 / 零 spawn，且**不重置证据**（View Logs 仍看得到第一次失败）。
- 清除点必须是**显式动作**且**在早退之前**：`close_session_impl`、`close_session_for_restart`
  （失败时根本没有 session，现有 `let Some(session) = ... else { return }` 会直接返回）、
  `close_sessions_for_project`、`stop_all_sessions_for_project`。
- 失败文案用 `creation_failure_message()` 取 `AppError::Lsp` 的内层文案，否则会出现
  `LSP error: LSP error: …` 双前缀（「第二次错误逐字相同」用例第一次运行就抓到了它）。

**为什么不用「全局过滤 unhandledrejection」**：兜底必须保持兜底；修源头，不修告警器。

## 语言差异必须落在插件数据（新增 LS 零逻辑改动）

> 原 AGENTS.md 审查红线 15，2026-09-25 迁入本文件；索引保留在 `src-tauri/AGENTS.md`。

语言服务器之间的差异——会话根解析范围、检测压制、调优开关、安装方式、能力声明——一律作为
`LspPlugin`（`lsp/plugin/types.rs`）字段声明。**禁止**在通用模块里写 `language_id == "xxx"`、
语言白名单或按语言的 `if`/`match` 特例。

通用模块清单（本规则的作用域）：`lsp/session/*`、`lsp/manager.rs`、`lsp/profile.rs`、
`lsp/plugin/registry.rs`、`lsp/plugin_manager.rs`。

**Why**：R5 要求「新增 LS 零逻辑改动即获得全部能力」。代码内白名单会让新语言必须改核心模块，
且白名单与插件数据是同一知识的两种表示，必然漂移。

**How to apply**：改通用模块时若需要知道「这是哪种语言」，先问「这条知识能不能作为插件字段
携带」；能就加字段 + builder，把差异下沉到 `lsp/plugin/builtins/*`。

已数据化的字段（2026-09-18 迁移，勿回退为代码分支）：

| 字段 | 替代掉的代码特例 | 消费点 |
|------|------------------|--------|
| `root_scope: RootScope` | `is_document_root_scoped` 语言白名单 | `lsp/session/root.rs` |
| `detect_suppressed_by` | `profile.rs` 的 javascript 特例 | `plugin/registry.rs` → `suppressed_by` |
| `tuning` | 按语言的性能开关分支 | `lsp/manager.rs` |
| `extended_client_capabilities` / `client_capabilities` | 能力声明散写 | `lsp/session/instance.rs`（见下文能力声明契约） |

正例注释：`lsp/profile.rs:74` —— 「规则来自插件数据（`LspPlugin::detect_suppressed_by`），
本模块不含任何语言名」。

**护栏**：消费侧必须各有一条「自定义插件声明该数据即生效」的测试，否则数据会退化成被忽略的
装饰——没有它，字段加了没人读也测不出来：

- `document_scoped_markers_come_from_plugin_data`（`lsp/session/root.rs:464`）
- `custom_plugin_suppression_is_data_not_code`（`lsp/profile.rs:306`）
- `java_plugin_advertises_only_implemented_extended_capabilities`（`lsp/plugin/builtins/java.rs:123`）

### 能力声明必须与实现一致（原红线 14 的回归细节）

声明侧与消费侧分跨 Rust / TS 两层，规则本体留在根 `AGENTS.md`（跨域红线），此处只记实测结论：

- `resolveAdditionalTextEditsSupport: true` 令 jdtls 把 import 编辑全部推迟到
  `completionItem/resolve`，而本栈（Rust transport + `@codemirror/lsp-client`）从不发 resolve
  → Java 自动导包彻底失效。实测：声明 `true` 时 `List` 的 33 个候选 0 个带
  `additionalTextEdits`，不声明则 33/33 带。
- `progressReportProvider: true` 而全仓无 `language/progressReport` 处理 —— 同属假声明。
- `publishDiagnostics.relatedInformation: true` 而全仓无渲染/解析（`src/` 零命中）—— 同属假声明，
  已删除（11-12-lsp-cross-layer-contracts）。要恢复必须先有渲染色（`DiagnosticRow` /
  `lspQuickFixPopup`），否则只是让服务器为每条诊断多带一份永不显示的关联位置。
- **反向违约同样致命**（rust-analyzer 1.97.1）：客户端未在
  `completionItem.resolveSupport.properties` 声明 `additionalTextEdits` 时，r-a 把**所有**
  flyimport 候选整条丢弃，补全列表里永远不会出现 `HashMap`。实测：不声明 108 项无候选，
  声明后 109 项且 `HashMap` 居首。「漏声明」与「假声明」是同一条契约的两面。
- 三条实测策略（r-a 强制要声明、jdtls 声明后改走 resolve、gopls 恒内联）由**同一套通用消费者**
  `src/features/lsp/hooks/lspCompletionResolve.ts` 兜住即可。**不要因为某次事故就把能力按语言
  切成开关**——那会违反上文「语言差异落在插件数据」。声明统一写进
  `build_client_capabilities()` 全局生效。

#### 声明解锁的路径，其开关也归我们（2026-12-08 实测）

上面记的都是「声明了却没有消费实现」与「该声明却没声明」。还有第三形态，本次事故：
**能力声明本身没错，但它解锁的服务器路径上有一个「由服务器默认值决定」的开关，而我们没管**。

`classFileContentsSupport: true`（`plugin/builtins/java.rs`，jdt:// 跳转依赖它，必须保留）
是 `JDTUtils.searchDecompiledSources` 的**第一道**门
（`PreferenceManager.isClientSupportsClassFileContent()`）；
`java.references.includeDecompiledSources` 是**第二道**门，两者是 **AND**，而后者 jdtls
默认 `true`（`Preferences` 构造器硬编码，全仓此前零设置）。

进入那条路径后必炸（字节码取证）：`JDTUtils` 把
`OccurrencesFinder.initialize(CU, ASTNode)` 的返回错误消息 **`pop` 掉**就继续调
`getOccurrences()`；`initialize` 失败时不设 `fRoot` ⇒ `performSearch()` 的
`fRoot.accept(visitor)` 抛 `NullPointerException: this.fRoot is null`。
`ReferencesHandler$1.acceptSearchMatch` 抛出后**整个 `textDocument/references` 变成
JSON-RPC error response**（前端 `useLspDefinition.ts` 弹 “Find References Failed”）。
同批日志里的 `Unable to simplify switch on enum` 是反编译引擎噪音 —— 它恰好证明
**反编译成功了**，挂掉的是反编译之后的 AST 出现查找。

修法与判据：

- 载荷显式写 `settings.java.references.includeDecompiledSources: false`，
  **不继承服务器默认值**。
- 护栏 `java_declared_capability_implies_explicit_decompiled_reference_gate`
  （`plugin/builtins/java.rs`）机械校验：`classFileContentsSupport == true` ⇒ 该键
  **必须存在且为 false**；两个反例（缺键 / 显式 true）由
  `decompiled_reference_gate_rejects_missing_and_true` 钉住「会红」。
- **通用判据**：新增或保留任何 `extendedClientCapabilities` / `capabilities` 声明时，
  先问「它是否门控了某条服务器内部路径」，再问「那条路径的开关在我们载荷里吗」。
  若答案是否，要么显式声明该开关，要么删掉解锁它的能力。
- 该设置只在**会话创建时**生效 —— 本栈声明
  `didChangeConfiguration.dynamicRegistration: false` 后**从不发送**该通知，故改设置
  等于重启会话（Java 重启 = 数十秒重新导入）。这也是本次选择「默认关掉」而非
  「留设置给用户」的理由：没有设置通道时，用户没有逃生门。

### 冷启动就绪语义：serverStatus 与请求超时预算（勿回退）

> 事故（2026-10-11 实测，`~/.neeko/neeko.log`）：RA 起来后 chip 显示 Running，但用户
> 点击跳转「超时」，等一两分钟后正常。取证：`[perf] do_send_request textDocument/definition:
> awaited 18.815s / 18.968s / 18.482s`，hover 最高 15.2s；热身完成后 definition 0.5–8ms。

三条结论与落地：

1. **`ready`/Running 的语义 = 握手完成，不是「服务器答得快」**。RA 在 initialize 之后还有
   `Fetching → CrateGraph → Loading proc-macros → cachePriming(Indexing) → flycheck(cargo check)`
   一串 `$/progress`（这些会让 chip 显示 Indexing），但 **token 全结束后仍有「无信号尾巴」**
   （首次跳进标准库/依赖源码要现场加载）——这段里请求仍可达 18–19s。
2. **就绪必须止于服务器自述**：rust 插件声明 `experimental.serverStatusNotification: true`，
   RA 才会发 `experimental/serverStatus`（`{ health, quiescent, message }`）。消费点
   `notify::handle_server_status_notification`（reader 分发 `SERVER_STATUS_METHOD`）把
   `quiescent=false/true` 翻译成**合成进度 token**（复用前端「token 非空 ⇒ busy」投影，
   前端零改动）。实测 1.99.0：不声明 0 条；声明后 `false → true` 各一条。
   **声明与消费同 diff（红线 14）**，能力键是 `serverStatusNotification`（不是 `serverStatus`）。
3. **请求超时预算是插件数据**：通用默认 15s 覆盖不了冷启动（实测 18–19s；**同仓库存在
   第二个 rust-analyzer（VS Code）时实测首跳 89s**，且 `cargo metadata` 出现
   `Blocking waiting for file lock on package cache` —— 多实例抢 cargo 包缓存 / `target/`
   锁会成倍放大）。rust 声明 `request_timeout_ms = 120_000`（与 jdtls 同款）；同形态慢启动
   服务器（重型 JVM / 全量索引）一律在 `LspPlugin` 上声明 —— 禁止回到前端按
   `languageId` 判断（红线 15）。前端消费链：
   `registry.extension_map() → applyBackendExtensionMap → lspRequestTimeoutMs →
   new LSPClient({ timeout })`（有护栏：`plugin_request_timeout_flows_to_frontend_extension_map`、
   `languageMap.test.ts` 的 reapply 用例）。
4. **`quiescent` 不等于「答得快」**：89s 卡顿发生在 RA 自报 quiescent **之后**，期间零
   progress 事件、RA 也无 `overly long loop turn` 记录（应用侧 heartbeat 准点 → 卡的是 RA
   在等锁 / 首次按需加载，不是主循环在算）。排查「首次慢」时**先看环境里是否有第二个
   rust-analyzer 在跑**（`ps aux | grep rust-analyzer` + `lsof -p <pid> | grep cwd`）。
5. **首次语义请求慢 = RA 的 `hir_ty::infer` 单核爆炸（2026-10-11 定位，非环境问题）**：
   `app.rs::run()`（248 行，体内含 `tauri::generate_handler![308 条命令]` 展开的嵌套闭包链）
   的**一次性类型推断**实测 **95–98s、单核 100%、RSS 3.5→4.4GB**；`sample` 热栈为
   `hir_ty::infer → infer_expr_inner → infer_method_call → check_call_arguments → infer_closure`。
   独立探针（无 Neeko、无第二个 RA、无 cargo 进程）5 次全部复现（94.9/95.1/95.5/96.4/98.3s），
   之后同进程同请求 ~1ms（salsa 记忆化）。
   **廉价请求不触发它**（实测）：`documentSymbol` 0.05s、`workspace/symbol` 0.60s、
   空白处 `hover` 0.11s、全文件 `inlayHint` 0.06s —— 所以「预热」没有可靠的通用触发器；
   `quiescent` / progress 也都看不到它（RA 自报就绪早于此）。**结论：客户端无法预测或提前，
   只能给足预算 + 让等待可见**（budget 见第 3 条；可见性是待办方向）。定位命令：
   `sample <ra_pid> 8 -file /tmp/ra.txt` 抓热栈 + `ps -o %cpu=,time=,rss= -p <pid>` 看单核/内存。

排查入口：`[perf] do_send_request … awaited …`（后端真实耗时）与 `[LSP] Progress begin/end`
（服务器自述阶段）；两者对齐即可区分「服务器慢」与「客户端预算小」。


## 关闭序列：唯一实现 + 三步有界（11-12-lsp-graceful-shutdown，勿回退）

### 1. Scope / Trigger

任何「关掉一个语言服务器」的改动：`close_session` / `close_session_for_restart` /
`close_sessions_for_project`（含项目停用的 `schedule_deactivate` 定时路径）/
`close_all_sessions`（应用退出）。
新增关闭入口时**只能**调用 `manager.rs::shutdown_and_exit`（或带预算的
`shutdown_and_exit_with`），不得再拼一份序列。

### 2. Contracts

LSP 规范顺序，三步都必须**有界**：

| 步骤 | 形态 | 有界来源 |
| --- | --- | --- |
| `shutdown` | **Request**（服务器响应后才允许 `exit`） | `send_shutdown_request_bounded(grace)`：看门狗到期摘 `pending` 发送端 → `blocking_recv` 立刻以「无响应」失败 |
| `exit` | Notification | 写失败容忍（服务器可能已退），不得提前返回 |
| 等进程自行退出 | `LspProcess::wait_exit(grace)`（`Condvar` 退出门，按截止时间循环） | 超时 `false` → 才 `kill_child()` |

- **宽限期是插件数据**：`LspServerTuning::shutdown_grace_ms`（默认 `DEFAULT_SHUTDOWN_GRACE_MS = 2_000`，
  jdtls 声明 `10_000`）。会话创建时落到 `LspSession::shutdown_grace`，关闭路径**只读会话**。
  禁止 `language_id == "java"` 分支（红线 15）。
- **`kill` 必须跳过已退出的进程**（`LspProcess::kill` 先零宽限探一次退出门）：`kill_tree`
  面向 PID，PID 会被系统回收 —— 对已退出句柄发杀最多空转，对复用 PID 发杀会误杀无辜进程。
  `Drop for LspProcess` 也走这条，所以「已退出免杀」必须落在 `kill()` 内部。
- **阻塞语义**：序列最多阻塞 `响应超时 + 退出宽限`，只能在 `spawn_blocking` / 专用线程里跑（红线 3）。
  项目停用是**串行**关闭各语言会话（并发关闭会把多个 JVM 的 checkpoint 挤进同一窗口）；
  总时长是 `N × 2 × grace`（N = 该项目的语言数），不是单个 `2 × grace`。
- 任一步失败都**不得**提前返回：那会留下「终态已落、进程仍活着」的孤儿，继续持着 workspace 锁。

### 2b. 三条入口的差异化约束（同为一条序列，预算/时机不同）

| 入口 | 是否需要等序列跑完 | 预算 | 理由 |
| --- | --- | --- | --- |
| `close_session`（用户停止） | 否（fire-and-forget） | 会话宽限 | stop 是单向的，调用方不立刻重建 |
| `close_session_for_restart` | **是（`async`，必须 `await`）** | 会话宽限 | 调用方紧接着建新会话；服务器共享磁盘上的会话数据目录（jdtls `-data` 带 workspace 锁）→ 不等旧进程退出 = 两个 jdtls 抢同一把锁 |
| `close_sessions_for_project` | 否 | 会话宽限（串行） | 项目停用发生在离开 30 分钟后，无立即重建 |
| `close_all_sessions`（应用退出） | **是（同步跑完）** | `APP_QUIT_GRACE_BUDGET`（3s，各会话共享切片） | `run_cleanup_and_exit` join 完就 `process::exit(0)` —— 在这里 spawn 出去的工作**跑不到**，这正是「退出即硬杀」的成因 |

> 退出预算用尽后的兜底 `kill_child()` 是**有意的取舍**：宁可下次重建索引，也不能让用户等
> `N × 2 × grace` 才退出。

### 3. 违反现场（2026-11-12 实测，证据在 `.trellis/tasks/archive/2026-11/11-12-lsp-graceful-shutdown/research/`）

项目停用路径曾把 `shutdown` 当 **notification** 发、`sleep(10ms)` 后 `kill_child()`：

```
用户侧: jdtls exited unexpectedly | stderr: WARNING: Using incubator modules: jdk.incubator.vector
        LSP initialization: no response received | server stderr: <同一句无害警告>
真死因: <data>/.metadata/.log
        The workspace exited with unsaved changes in the previous session
        ResourcesPlugin.start() → SaveManager.restore() → ObjectNotFoundException
        → NoClassDefFoundError (jdt.core / jdt.ls.core) → "Application error" → 进程退出
```

jdtls 的致命日志**只进** `<data>/.metadata/.log`，stderr 里没有任何堆栈 —— 所以
「`exited unexpectedly` + 只有 incubator 警告」这一组合，先去看 `<data>/.metadata/.log`，
不要去猜 JDK 版本。`-data` 由启动器决定（Homebrew 的 python 启动器按 `sha1(basename(cwd))`
分目录，同名工程会撞车），手工恢复 = 删掉该目录重建（纯缓存，代价是重新 import）。

### 4. Tests Required

`manager.rs` 关闭序列测试组（缺一即回退）：

- `project_deactivate_follows_protocol_order` —— 报文逐条 `request:shutdown` → `notification:exit`
- `both_close_paths_emit_the_same_protocol_sequence` —— 单会话关闭与项目停用序列逐条相等
- `app_quit_closes_through_the_same_sequence` —— 退出路径同样走序列（不是直接硬杀）
- `restart_close_finishes_the_sequence_before_returning` —— 重启关闭在返回前已跑完序列
- `exit_is_withheld_until_shutdown_response_arrives` —— 响应未到不得发 `exit`
- `exited_server_is_not_killed` —— 宽限内自行退出后不得再 kill
- `hung_server_is_killed_after_grace` —— 卡死服务器在宽限后用尽后被收口
- `process.rs`：`wait_exit_times_out_without_signal`（有界）、`kill_is_a_no_op_after_exit`、
  `process_wait_exit_observes_exit_gate`

夹具：`session::testing::stub_session_with_writer`（暴露 writer 接收端，报文时序可断言）+
`LspProcess::test_stub(exited, killed)`（假进程，**不 spawn 真实服务器**）。夹具宽限固定 20ms，
测试里不得出现真实秒级 `sleep`。

### 5. Wrong vs Correct

```rust
// ✗ 错：notification + 固定 sleep + 硬杀（无法知道服务器是否在 checkpoint）
let _ = s.send_notification_raw("shutdown", json!({}));
thread::sleep(Duration::from_millis(10));
s.kill_child();

// ✗ 错：request 之后立刻杀（顺序对了，但 checkpoint 照样被截断）
let _ = s.send_shutdown_request();          // 甚至无界等待
let _ = s.send_notification_raw("exit", json!({}));
s.kill_child();

// ✓ 对：唯一入
spawn_blocking(move || shutdown_and_exit(session)).await;
```

### 2c. 关闭/创建互斥与握手 deadline（T0 审计整改，2026-11-12）

> 这两条是「关闭协议合规」的**闭环**：没有它们，上文的序列仍会在两条路径上被绕开。

1. **关闭与创建共用 per-key 门**：`close_session` / `close_sessions_for_project` 在**阻塞任务内**
   先取该 key 的 creation gate（与 `get_or_create_session` 慢路径同一把 `parking_lot::Mutex<()>`），
   再 `take_for_close` + 跑序列。理由：stop 是 fire-and-forget 的时代，用户 stop 后立刻敲键就
   触发新建 ⇒ 第二个 jdtls 与仍在宽限内的旧进程抢同一 `-data` 锁（与硬杀同源的故障）。
   回归钉子：`stop_holds_the_creation_gate_until_the_sequence_finishes`。
   注：`close_session_for_restart` 走 `await`（调用方紧接着重建），语义更强，不需再持门。
2. **`initialize` 握手必须有 deadline**：`await_init_response(..., timeout)` —— 看门狗到期摘
   `pending` 发送端（与 `send_shutdown_request_bounded` 同一实现，勿复制第二份）。预算 =
   `plugin.request_timeout_ms`，未声明回落 `INIT_TIMEOUT_DEFAULT`（60s）。
   为什么必须有：服务器**活而不答**（撞 `-data` 锁正是这种）时，`blocking_recv` 只由 reader 退出
   解除 ⇒ 阻塞线程 + per-key 门被永久占用 ⇒ 该 key 的每条 hover/didOpen 排队，前端每条 invoke
   永不 settle（表现为「LSP 整体没反应」，日志里只有 read 级噪音）。回归钉子：
   `await_init_response_fails_when_server_stays_silent`。
3. **退出预算是总计不是每步**：`shutdown_and_exit_with(session, budget)` 内部只算一次
   `deadline = now + budget`，`shutdown` 等待与退出宽限各取剩余额度；归零即兜底 kill。
   回归钉子：`exit_budget_is_a_total_not_per_step`（120ms 预算必须 <200ms 收口，按步实现约 240ms）。
4. **退出清理两阶段**：优雅域先跑完，`kill_all_live` 作为 finalizer 最后跑 —— 否则每次退出都
   SIGKILL 掉正在 checkpoint 的服务器（详见 `concurrency-guidelines.md`「收敛点（两阶段）」）。

## 请求级失败 vs 会话级失败（11-12-lsp-request-channel-integrity，勿回退）

### 1. 分类是**类型**，不是文案

`session/request.rs::RequestFailure` 是出站请求的唯一失败类型，`do_send_request` 返回它
（实现 `std::error::Error`，`anyhow` 调用点透明穿透）：

| 变体 | 含义 | 重启 | 消耗 streak | 用户可见 |
| --- | --- | --- | --- | --- |
| `Server { code, message }` | 服务器答了 JSON-RPC error（`-32602` 文档未打开、`ContentModified` 编辑中） | 否 | 否 | 原样上抛 |
| `Timeout { method, budget }` | 预算内没等到响应（服务器慢 ≠ 会话死） | 否 | 否 | 上抛（含方法与预算） |
| `Channel(String)` | 写失败 / 发送端丢失 / reader 已退 | **是**（唯一入口） | 是 | 上层重试一次 |
| `Cancelled` | 被更新的同类请求取消（single-flight） | 否 | 否 | `Ok(Null)` |

判据：`RequestFailure::is_session_level()` 是唯一分类函数，`manager` 的
`if !failure.is_session_level() || policy == Never => 请求级失败，直接上抛` 是唯一消费点。
`rg -n "Will restart" src-tauri/src/lsp` 只允许命中该分支的一处日志 —— 第二处 = 绕过了分类。

**Why**：曾把任何 error response 当会话故障 → 整台服务器重启（jdtls 数十秒重新导入）+
`restart_count` 只增不清零 → 5 次普通错误后该 `project:lang` **永久**
`Max restart count exceeded`，而 chip 仍显 Running、无重试入口。

### 2. 重启必须「先关后建」，streak 只在成功后清零

- **先关后建**：活会话会被 `get_or_create_session` 快路径原样复用 —— 不先
  `close_session_for_restart(...).await` 的「重启」只是计数器 +1、进程不换（旧实现的真实形态），
  且旧进程仍持 workspace 锁时新会话必然起不来。
- **streak 接账**：`close_session_for_restart` 内部 `clear_restart`（用户 stop = 从头开始），
  所以重启路径要在关闭**之前**读 `prev_count`，建好会话后 `set_restart_count(prev+1)` 接上，
  否则每次重启都从 1 开始、`MAX_RESTART_COUNT` 永不生效。
- **清零点唯一**：一次**请求成功**之后（`clear_restart`）。不得在创建成功时清零 ——
  否则崩溃循环每次都被清零，上限形同虚设。
- **预算耗尽必须可见**：经 `emit_session_error` 推 error 事件（chip 进 error + 重试入口），
  只写 `log::warn!` = 静默把该语言弄坏。

### 3. id 空间与等待边界

- **唯一 allocator**：`session::request::next_request_id()`。`initialize` / `shutdown` /
  业务请求都从它取；禁止再出现 `RequestId::from(1i32)` / `from(1000i32)`
  （曾三套 id 共用一个以 id 为键的 `pending` 表）。
- **`pending` 插入拒绝重复 id**：命中已存在即 `bail`（陈旧 sender 被 drop 会让前一个等待者
  误报「无响应」，把 id 缺陷伪装成网络问题）。
- **等待一律有界**：业务请求用 `tokio::time::timeout` 包 `rx.await`，预算取
  `LspSession::request_timeout`（插件 `request_timeout_ms`，未声明 15s）；超时与写失败走
  **同一清理**（摘 `pending` + `inflight.complete` + `$/cancelRequest`）。
  回归判据：`rg -n 'rx\.await' src-tauri/src/lsp` 不得出现裸等待。

### 4. 握手期终态单写者

`instance.rs` 的 `init_completed: Arc<AtomicBool>`：握手完成前 reader 退出**不写终态、不推
error**（`on_reader_exit` 里 `if !init_completed { return false }`），由 manager 的装配失败分支
唯一落账。否则同一故障前端收两条不同文案的 error（`exited unexpectedly` +
`no response received`），`outcome` 还依赖线程写序。

**护栏**：`request.rs` 的分类三例 + `write_failure_clears_pending_and_inflight` /
`silent_server_times_out_and_cancels` / `pending_insert_refuses_duplicate_id`；
`manager.rs` 的 `server_error_does_not_consume_restart_budget` /
`successful_request_resets_restart_streak` / `channel_failure_rebuilds_the_session` /
`handshake_failure_reports_one_error`。

## 日志证据的来源域：`level` 不是对用户的严重度（2026-12-08 实测）

**事故**：jdtls 把 Eclipse/m2e 的内部异常（`Cannot nest '…/generated-sources/annotations'
inside '…/generated-sources'`，Java Model code 964）经 `window/logMessage` 以
`MessageType.Error` 发出。映射成 `level: "error"` 后，它与「服务器起不来」在面板里长得
一模一样 —— 但用户既不能处理它，它也不指示任何功能缺失。

**判据**：`level` 是服务器**自评**严重度，域是「这行是谁说的」。两维正交，**禁止**用
降级 `level` 实现折叠（那会让证据在按 level 过滤时消失）。

| 域（线上名） | 含义 | 写入点 |
| --- | --- | --- |
| `lifecycle` | 客户端可操作的生命周期事实（探针拒绝、装配失败、终态） | `record_failure` / 探针判据 |
| `protocol` | JSON-RPC 协议层（**缺省值**） | `push_line`（通用证据） |
| `server-internal` | 服务器自述的内部诊断（Eclipse/m2e、反编译引擎） | `push_line_from(ServerInternal, …)`：`window/logMessage` 与 **stderr 泵** |

**域由写入方声明**，禁止在渲染侧用消息文本正则反推来源：文本是无界输入上的猜测，且同一
文本可能来自不同域。渲染侧只按 `source` 分两段，**两段各自保持原始顺序**（折叠是分组不是
重排序 —— 按域重排会切断「探针失败 → 内部报错 → 终态」的因果链）。

**不丢证据是硬不变量**：两段条目数之和恒等于输入长度；折叠段必须显示条数（20 条与 1 条
是完全不同的故事）。

**护栏**：

- `log_source_wire_names_are_stable`（`lsp/types.rs`）—— 线上词表是跨端契约
- `log_entry_without_source_deserializes_to_protocol`（`lsp/types.rs`）—— 旧载荷兼容
- `log_message_is_tagged_server_internal_without_downgrading_level`（`lsp/session/notify.rs`）
  —— 盯事故本身：内部异常必须归 `server-internal`，且 `level` 仍是 `error`
- `terminal_failure_is_lifecycle_not_server_internal`（同文件）—— 客户端结论不得被折叠
- `plain_evidence_defaults_to_protocol`（同文件）—— 通用写入缺省域
- `partitionLspLogs` 纯函数组（`src/features/task/utils/__tests__/lspLogPartition.test.ts`）
- `should_fold_server_internal_logs_below_visible_ones_with_count`
  （`src/features/task/__tests__/taskStore.console.test.ts`）—— **真实消费点**：折叠发生在
  store → output 链上，而不只是纯函数里
- `worst_case_entry_json_stays_within_declared_bound`（`lsp/attempt_diagnostics.rs`）——
  新增字段会增大单条 JSON，`LOG_ENTRY_JSON_MAX_BYTES` 是手工估算，必须用**真实序列化**
  钉住，否则红线 4 的编译期断言变成同义反复

## 已知上游噪音：解释层是数据，匹配必须保守（2026-12-08 实测）

**事故样本**：`Java Model Exception: … (code 964): Cannot nest
'…/target/generated-sources/annotations' inside '…/target/generated-sources'`
在用户 Java 项目里稳定复现（`.metadata/.log` 累计 20 次），但**不影响任何功能**：
Lombok 走 `.factorypath` 的 AST 改写，protobuf 产物已在源码根。

**判据**：

1. **目录是数据**。新增模式 = 新增一条 `KNOWN_NOISE_PATTERNS` 条目，不改匹配逻辑
   （开闭原则）。每条必须含：稳定 `id` / 指纹数组 / 解释 / **显式影响判定** /
   可执行修法 / 适用边界。
2. **保守匹配**。指纹是 **AND** 语义（数组全命中才算），禁止模糊匹配与大小写折叠 ——
   把「不认识」变成「错误解释」比不解释更糟。反例：只出现 `Cannot nest` 或只出现
   `generated-sources` 都**不**得命中（正常构建输出也会提到后者）。
3. **原文不丢**。命中后解释是**追加**（前缀 `↳`），原文逐字保留；未命中的行行为与
   改动前逐字节一致。
4. **影响判定必须显式二态**：`none` 的文案必须含「不影响编辑与调试」（这是用户判断
   要不要管的唯一依据）；`possible` 不得被说成「无影响」。
5. **边界不可省**。code 964 的解释在「项目确实用 MapStruct 等**生成源文件**的处理器」
   时**不成立** —— 那时 `annotations/` 不可见**会**影响那些生成类的补全与跳转，
   必须按「可能影响」处理。缺边界 = 解释会误导用户。
6. **不改用户仓库**。文案不得暗示 Neeko 会替用户改文件（无「自动修复」「已为你」类措辞）。

**落点**：`src/features/task/utils/lspKnownNoise.ts`（纯数据 + 匹配 + 文案），
消费点 `taskStore.formatLspLogs`。与来源域分层（`lspLogPartition.ts`）**正交**：
分层按 `source` 工作，解释按内容工作，两者叠加生效（折叠段内的条目同样带解释）。

**护栏**：

- `matchKnownNoise` 组（`src/features/task/utils/__tests__/lspKnownNoise.test.ts`）
  —— 事故样本命中、两条单指纹反例、其他 Java Model 错误码不误命中、
  反编译引擎噪音不被误吃、空行 / 无关行返回 `null`
- `KNOWN_NOISE_PATTERNS` 结构组 —— 必填字段齐备、`id` 唯一
- `formatKnownNoiseNote` 组 —— 「不影响编辑与调试」出现、原因/修法齐备、边界可见、
  不暗示自动修复、`possible` 与 `none` 文案可区分
- `should_append_explanation_after_known_noise_line_without_replacing_it`
  （`src/features/task/__tests__/taskStore.console.test.ts`）—— 真实渲染链上原文保留
- `should_leave_unknown_lines_byte_identical`（同文件）—— 未命中行为不变

## 服务器写回项目元数据：只观测，不改写（2026-12-08 实测，同日审核后修订）

**事实**：用户 Java 仓库里 `.classpath` / `.factorypath` / `.settings/*.prefs` 的 mtime
全部是 `2026-11-12 18:51:35`，与 jdtls data 目录创建时刻（`18:51:29`）同一秒 ——
**这些文件是 Neeko 启动的 jdtls 会话写的**，共 42 个 `.factorypath`。该仓 `.gitignore`
只忽略 `.classpath` / `.project` / `.settings`，**没有** `.factorypath` 规则。

### 观测窗口（第一性原理，这条最容易做错）

要观测的事实是「服务器在**它的启动过程**里写了什么」。写入时刻由服务器的调度决定，
不由握手决定：jdtls 的 Maven 导入是 `initialize` 响应**之后**才 `Job.schedule()` 的
异步 job —— 实测 `.classpath` 的 mtime 比握手完成晚约 5 秒。

**所以「握手返回就 diff」必然空手而归**（历史缺陷：功能对目标服务器恒为空，而三个纯函数
测试全绿）。正确信号是**服务器安静下来**：在途 `$/progress` 清空 = 导入/索引结束。
`schedule_metadata_observation` 轮询该状态（250ms / 上限 60s），静默或超时后观测一次。

轮询而非事件：进度事件在 reader 线程上处理，把 `std::fs` + `git` 子进程塞进那条线程会
拖慢全部报文（红线 3）。轮询跑在独立线程上，参数窄到只有四个（证据句柄 / 观测器 /
执行环境 / 进度集合），**不持有 manager**。

### 边界（不可越）

1. **只观测**：只读文件系统，不创建 / 不修改 / 不删除用户文件，不写 `.gitignore`。
2. **不改 jdtls 行为**：m2e 是否写元数据是上游 + 用户工程侧的事。
3. **不猜忽略规则**：是否受 git 跟踪由 **git 自己**回答
   （`git status --porcelain -z -- <paths>`）。在客户端重实现 `.gitignore` 语义必然是
   影子副本 —— 红线 17 的反向。
4. **只盯已知文件名**：`METADATA_NAMES` + `METADATA_DIRS`（`.settings/`）。
5. **local-only，且显式**：`MetadataWatch::new` 对非 Local 目标回 `None` 并记一条日志。
   本模块用 `std::fs` 读项目目录，WSL / SSH 的 `workspace_root` 是远端路径 —— 本地读它
   只会得到空快照，然后静默报告「没有写回」。显式不观测比假阴性诚实（红线 1：跨环境读写
   必须按项目环境分发；远端实现落地前不假装支持）。
6. **命令按环境分发**：`first_visible_noise` 的 `ExecTarget` 由调用方传入，不硬编码
   `Local`（历史缺陷：WSL/SSH 项目会静默失效）。
7. **删除不进入报告**：本报告只描述「写回」。

### 幂等与去重

`MetadataWatch` 持有**启动前**基线快照 + 已报告指纹：多次观测点（握手后 / 静默后）
共用同一基线，否则第二次会把第一次报过的文件当成新增；同一文件集合只报告一次。

### 护栏（`lsp/project_metadata.rs`）

- `added_metadata_files_are_reported` / `modified_metadata_files_are_reported` /
  `unchanged_metadata_produces_empty_report` —— 三种情形
- `unrelated_files_are_not_observed` / `directories_inside_metadata_dir_are_skipped`
- `missing_root_yields_empty_snapshot` / `deletions_are_not_reported`
- `watch_is_local_only` —— 非 Local 目标显式不观测
- `watch_reports_each_file_set_once` —— 幂等 + 集合扩大时重报
- `untracked_visible_files_are_flagged` / `tracked_or_ignored_files_are_not_flagged` /
  `classification_requires_exact_path_match` / `empty_status_output_means_no_visible_noise`
  —— git 归类四条腿

## jdtls 启动即崩：先看 Eclipse 自己的日志（2026-12-03 实测）

**症状**：前端报 `LSP initialization: no response received | server stderr: WARNING: Using
incubator modules: jdk.incubator.vector`，`neeko.log` 里 initialize 发出后约 **0.8s** 就有
`reader exited ... before initialize completed`。stderr 只有启动警告，没有堆栈。

**原因**：jdtls 的 workspace 快照损坏。Eclipse 在 `.metadata/.log` 里写：

```
org.eclipse.core.internal.dtree.ObjectNotFoundException:
  Tree element '/<project>/<module>/target/classes/logback.xml' not found
  at SaveManager.restore(...)
  at org.eclipse.core.resources.ResourcesPlugin.start(...)
```

`ResourcesPlugin` 启动失败 ⇒ OSGi 进程退出 ⇒ stdout 关闭 ⇒ reader 退出 ⇒ 立即
「no response received」。**真正的错误不在 stderr**，只看 stderr 会误判成超时/慢启动。

**排查落点**：brew 安装的 jdtls 不传 `-data`，数据目录为
`~/Library/Caches/jdtls/jdtls-<sha1(basename(cwd))>`（Linux 为 `~/.cache/jdtls/...`）。
检查该目录 `.metadata/.log` 的时间戳与 `ObjectNotFoundException`。

**修复**：删除该项目的数据目录，jdtls 下次启动重建并重新导入（代价是首次导入时间）。
`java.rs` 的 `shutdown_grace_ms: 10_000` 只能降低正常退出时的损坏概率；强杀 / OS 崩溃
仍会产生半写快照，属于外部故障而非代码回归。

**可改进方向（未实现）**：会话创建失败时把数据目录 `.metadata/.log` 的尾部并入错误证据；
检测到 `SaveManager.restore` 失败时提示（或经用户确认后）重置 workspace。

## 接口 ↔ 实现导航（12-04，实测口径）

> 代码：`lsp/commands.rs`（`lsp_go_to_implementation` / `lsp_server_capabilities`）、
> `lsp/plugin/types.rs`（`ImplementationReverse`）、`src/features/lsp/api/lspApi.ts`。

### 实测（gopls v0.23.0 / rust-analyzer 1.99.0，微型 fixture）

| 探针 | gopls | rust-analyzer |
| --- | --- | --- |
| `implementation` @ 接口/trait 方法 | ✅ 实现方法 | ✅ impl 方法 |
| `implementation` @ 实现方法（反向） | ✅ 接口方法 | ❌ **返回自身** |
| `typeHierarchy` prepare / supertypes / subtypes | ✅ 完整 | ❌ `unknown request` |
| 声明 vs 不声明 client capability | 答案不变 | 答案不变 |
| 暖态单次 `implementation` | — | ~25ms（12 次 296ms） |

结论：**反向不能假设双向**。RA 的反向返回自身，不过滤就是「点一下原地不动」的假功能；
Rust 的可行路径是把 `definition` 打在 `impl X for Y` 的 trait 名上（实测命中 trait 声明），
而 `hover` 不含 trait 名，不能当兜底。

### 契约

1. **能力声明**：`build_client_capabilities()` 声明 `implementation.linkSupport`，消费者是
   `lsp_go_to_implementation` 的 `UnifiedLocation` 归一（`targetUri` 分支）。**不声明
   `typeHierarchy`** —— RA 不支持，全局声明即假声明（红线 14 两面同罪）。
2. **跳转授权**：preauth 表按「跳转响应中出现过的 uri」记账
   （`record_navigation_targets`，definition / implementation 共用；分桶与容量不变）。
   通用 `lsp_request` **仍不记账** —— 否则任意方法都能授权任意 uri（红线 8）。
   **`lsp_find_references`（12-17 子任务 2）是同族专用命令**：`textDocument/references`
   响应同样记账（Find Usages / References Peek 才能打开项目外引用）；原样转发响应过
   `enforce_raw_response_bytes`（红线 4）。前端 `useLspDefinition.findReferences` 走它，
   不得退回通用 `lsp_request`。
   **环境分发**：`preload_navigation_target` 与 `document_open::ensure_document_open` 的目标
   按 `project_exec_target(project_path)`（兜底 `Local`，与 `read_preauthorized_target` 同款）
   解析，不再硬编码 `Local`；远程项目的预读/代开/存在性判定与项目同环境。
3. **字节预算**：`navigation_response(method, …)` 是两条跳转命令的唯一出口，红线 4 的
   2 MiB 判定挂在出口上，新增跳转方法不可能绕开（与 `transport_response` 同构）。
4. **语言差异**：反向策略是 `LspPlugin::implementation_reverse`
   （`none` / `implementation` / `implHeader`），经 extension map 下发；通用模块零语言名（红线 15）。
5. **门控语义**：`lsp_server_capabilities` 只回布尔投影；无会话 → 全 `false` 而**不报错**
   （「能力不可用」不是失败），也不唤醒服务器。

### 护栏

`client_capabilities_advertise_implementation_links_without_type_hierarchy`、
`navigation_capabilities_project_true_and_object_forms_to_true` /
`…_default_to_false_and_ignore_unknown_keys`、
`navigation_targets_are_preauthorized_per_session`（未记账 / 跨桶拒绝）、
`preauthorized_target_is_readable_only_after_recording`（命中 → 可读）、
`navigation_response_rejects_payloads_over_the_ipc_budget`、
`custom_plugin_implementation_reverse_is_data_not_code`。

## 工作区符号搜索与 JDK URI 身份（12-22-java-jdk-navigation）

> 代码：`lsp/workspace_symbol.rs`（响应归一 + 上限）、`lsp/commands.rs`
> （`lsp_workspace_symbols`）、`src/features/lsp/api/{lspApi,lspApiTypes,jdtUriResolver}.ts`、
> `src/features/editor/utils/lspDocumentUri.ts`。

### 契约

1. **专用命令，不扩通用通道**：`lsp_workspace_symbols(project_path, language_id, query)` 与
   definition / implementation / references 同族：确保 session（**无** `textDocument/uri`，
   不代开任何文档）→ `workspace/symbol` → 原始响应过 `enforce_raw_response_bytes`（红线 4）
   → 提取 → `record_navigation_targets` 记账 → 返回 `{ symbols, truncated }` 再过一次预算。
   通用 `lsp_request` **仍不记账**（契约 2 不变）。
2. **可定位结果与上限**：只收同时有 `uri` + `range` 的 `SymbolInformation` / `WorkspaceSymbol`；
   无 `range` 的 `WorkspaceSymbol` 不是可跳转目标（未声明 `workspace.symbol.resolveSupport`），
   **跳过且不伪造 `0:0`**。不同 URI 数 ≤ `MAX_WORKSPACE_SYMBOL_URIS`（= preauth 每会话容量 64），
   符号数 ≤ `MAX_WORKSPACE_SYMBOLS`（200）；超限 `truncated=true`，消费侧提示收窄 query。
   先量原始响应再筛选（筛选不是截断）。空 query 由 `normalize_query` 拒绝。
3. **JDK 源码 URI 只能来自 jdtls 响应**：External Libraries 的 JDK 叶子物化后只有 `jdt:/...`
   展示身份，没有 jdtls 文档 URI。`resolveJdtUriForSource` 用类名查询 `workspace/symbol`，
   以 `sourceIdentityOf` 归一目标、`fileRefFromLspUri` + `sameFile` 精确匹配；**零/多义/非 JDK/
   查询失败一律返回 `null`**，绝不从展示路径、缓存路径或 `src.zip` 条目猜造 `jdt://` handle。
4. **文档 URI 三态单点**：`resolveLspDocumentUri`（`editor/utils/lspDocumentUri.ts`）是
   `useLspClient` / `useLspNavigation` / link probe 的唯一判据：原始虚拟 URI 优先 → rawless
   `jdt:/` 返回 `null`（不得拼 `file://`）→ 普通路径转 `file://`。`null`/空串时**不** acquire
   client、不 claim ownership、不建 link probe。`FileViewer` 必须透传 `FileTabData.virtualUri`。

### 护栏

`lsp::workspace_symbol` 纯函数测试（无 range / URI 上限截断 / 符号数上限 / 空 query）、
`jdtUriResolver.test.ts`（唯一匹配 / 零匹配 / 多义 / 非 JDK / 查询失败）、
`lspDocumentUri.test.ts`（三态）、`openExternalFile.test.ts`（virtualUri 写入与补写）、
`FileViewer.tabs.test.tsx`（透传）。

## 外部根注册表（12-17 子任务 1）

> 代码：`lsp/external_roots.rs`（注册表与 runner）、`lsp/plugin/types.rs`（探针字段与
> `ExternalRootKind` / `ExternalRootProbe` / `ExternalRootProbeOp`）、`builtins/{go,rust_lang,java}.rs`
> （三栈声明）、`lsp/commands.rs`（`lsp_external_roots`）、`lsp/manager.rs`
> （`external_root_snapshot`）、`src/features/lsp/api/{lspApi,lspApiTypes}.ts`。

### 契约

1. **模型**：`ExternalRootDto`（camelCase）= `kind`（`sdkStdlib` / `dependencyCache` /
   `archive`）+ `label` + `path` + `languageId` + `available` + 可选 `hint`。
   `ExternalRootSnapshot` 含 `roots`（根探针命中，含带 hint 的不可用根）与 `entries`
   （依赖条目探针命中，只收存在者，`kind` 恒 `dependencyCache`，label 取路径末段）。
   缺失且无 `missing_hint` 的候选**不注册**；有 hint 的缺失以 `available=false` 注册。
2. **插件数据（红线 15）**：`LspPlugin::external_root_probes` 与
   `external_dependency_entry_probes` 是探针声明；操作形态四臂 `Exec` / `Script` /
   `EnvOrHome` / `JavaHome`（JavaHome 复用 `process::resolve_java_home` 的环境分片缓存，不另起
   缓存；`EnvOrHome` 是「环境变量优先，否则主目录下相对路径」的**数据**形态，见契约 7）。
   行解析器是函数指针（默认 `parse_lines`；`cargo metadata` 的解析器在 `rust_lang.rs`，
   通用 runner 只调函数指针）。**探针字段不进前端 extension-map DTO**——前端只消费
   解析后的快照；`extension_map()` 的逐字段锁定测试不得因新增字段改动。
3. **三栈声明**（语言知识只在 builtins）：
   - Go：`go env GOROOT` + `/src`（SdkStdlib，GOROOT）、`go env GOMODCACHE`（DependencyCache，Module Cache）；
     依赖条目 `go list -m -f {{.Dir}} all`（cwd 项目根）。
   - Rust：`rustc --print sysroot` + `/lib/rustlib/src/rust/library`（SdkStdlib，rust stdlib，
     `missing_hint` 含 `rustup component add rust-src`）；Cargo Registry 为 `EnvOrHome`
     （`CARGO_HOME` 优先，否则主目录下 `.cargo`）+ 后缀 `/registry/src`；依赖条目
     `cargo metadata --format-version 1` 解析 `packages[].manifest_path` 父目录去重。
   - Java：`JavaHome` 臂 + `/lib/src.zip`（Archive，JDK Sources）、Maven Repository 为 `EnvOrHome`
     （`MAVEN_REPO` 优先，否则主目录下 `.m2/repository`；常量在 `java_sources.rs`，与下载链路同源）；
     **无依赖条目探针**（Maven 仓库整体不进 Quick Open）。
4. **执行**：`Exec` / 远端脚本走 `core::exec::collect` / `collect_script`（红线 1）；JavaHome 臂与
   `EnvOrHome` 的 Local 求值包 `spawn_blocking`（红线 3）；目标环境经
   `LspManager::require_project_exec_target`（命令层先 `bind_project_exec_target`）解析，不另建环境
   解析。存在性判定走 `common::file::external::{probe_directory, probe_regular_file}`（Local 文件系统
   API，WSL/SSH 远端 `test`）。单条探针失败（工具缺失 / 非零退出）静默跳过并记 debug 日志，不拖垮整批。
5. **缓存**：`ExternalRootRegistry` 按 `(project_path, language_id)` 分桶、内存缓存、无 TTL、不落盘
   （Q2-A）；`force=true` 才重探并覆盖同桶。未声明探针的语言（含未知 language_id）回空快照并缓存，
   行为与既有语言一致。懒探测：首次调用触发（Q4）。
6. **命令**：`lsp_external_roots(project_path, language_id, force?)` 薄命令（红线 6），注册在
   `neeko_invoke_handler!`；前端 `lspGetExternalRoots` / 别名 `getExternalRoots`。
7. **Windows 本地（2026-12-19 修复；此前 Go / Rust / Java 的根在 Windows 本地全部消失）**——路径是
   **目标环境语义**，而 Windows 本地既没有 `sh` 也没有 `test`，三处默认 POSIX 的写法都改掉了：
   - **根位置写成数据，不写 shell 脚本**：`EnvOrHome { env, home_fallback }`——Local 直接读宿主环境
     变量与主目录（`resolve_env_or_home`，不经 shell），WSL/SSH 由 runner 生成 POSIX 脚本在远端求值。
     解析规则是纯函数，只发生在 Local 的下载链路（`java_sources::maven_repo_root`）复用同一个：
     树里注册的根与反解坐标用的根逐字节一致。
   - **`Script` 探针需要 POSIX shell**：Local 在无 POSIX shell 的平台直接跳过（与
     `git/transport::run_git_script` 同一条方言门禁）——硬跑只会把 `${X:-…}` 交给 `cmd /C` 打印成字面量。
   - **分隔符跟路径自身的语法走**（`common::file::external::is_windows_style_path`：盘符 / UNC，
     不看宿主平台）：`is_within_registered_root` 的根边界对 Windows 风格根接受 `\`（POSIX 根仍只认
     `/`——`\` 是合法文件名字符，不得放行根**旁边**的同前缀文件）；`join_suffix` 对 Windows 风格
     基路径整体归一到 `\`，Local 列举的子路径（`/` 分隔的相对语法）逐段拼到根上——注册根与
     列举结果都不留混合分隔符。

### 护栏

`external_roots::tests`（逐行解析、后缀拼接含 Windows 风格归一、路径末段 label、候选转根三态、条目转根、
注册表分桶隔离与覆盖、`resolve_env_or_home` 规则、远端脚本在真实 POSIX sh 上的求值与规则一致、
Local 的 `EnvOrHome` 探针不经 shell、Local 存在性判定按形态、`Script` 只在有 POSIX shell 处执行、
Local 端到端 `local_snapshot_registers_env_or_home_roots_without_posix_tools`）、
`is_within_registered_root_accepts_backslash_boundary_under_windows_style_roots` /
`…_never_treats_backslash_as_a_boundary_for_posix_roots`（根边界的分隔符规则）、
`local_listing_joins_multi_segment_subpath_with_native_separators`（列举结果不留混合分隔符）、
`common::file::external::tests`（Windows 风格判定、目录探测）、
`go_plugin_declares_external_root_probes` / `rust_plugin_declares_external_root_probes` /
`java_plugin_declares_external_root_probes`（三栈声明逐项断言）、
`parse_cargo_metadata_paths` 单测（正常多包 / 缺字段 / 畸形 JSON）、
`externalRootsApi.test.ts`（命令名与 camelCase 参数名、force 默认 false 与透传）。

### 外部根文件列举（12-17 子任务 3/4）

- 命令 `lsp_list_external_root_files(project_path, language_id, root_path, subpath?, max_depth?)`
  （`lsp/external_root_list.rs` + `LspManager::list_external_root_files`）：
  门控 `authorize_root` 要求 `root_path` 与快照中 available 的根/条目**精确相等**（trim 尾斜杠），
  否则 `InvalidInput`（红线 8）；Archive 根拒绝（不是目录）；`subpath` 经 `validate_subpath`
  拒绝绝对路径 / 反斜杠 / NUL / 空段 / `.` / `..`（防逃逸）。
- 列举：Local 用 `ignore::WalkBuilder`（`spawn_blocking`，红线 3；standard_filters +
  require_git(false) + follow_links(false)）；WSL/SSH 用 `find -maxdepth N -printf "%y %p\n"`
  argv 经 `core::exec::collect`（红线 1）。返回 `{ files, dirs, truncated }`（dirs 供子任务 4
  文件树展开）；文件按插件 `extensions` 大小写不敏感过滤 + 排序去重 + 上限
  `MAX_EXTERNAL_FILES_PER_ROOT`（20000），扫描总量硬上限 200000。未复用
  `common::file::services::read_dir_tree` 的原因：其远程分支会额外跑 `git ls-files`
  （外部根非 git 仓库）且单层上限 2000 与全局上限语义不同。
- 前端 Quick Open（子任务 3）：`loadExternalFileIndex` 从项目文件索引的扩展名经
  `getLspLanguageId` 推导语言集合，只列 SdkStdlib 根 + DependencyCache 依赖条目
  （依赖缓存根整体与 Archive 根不进 Quick Open）；按项目缓存（失败不缓存可重试）；
  `quickOpenStore` 合并项目在前、外部在后；外部条目确认走 `openExternalReadOnlyFile`
  并携带 origin。`QuickOpenPalette.tsx` 未改（description 展示 `label · path`）。

### External Libraries 文件树（12-17 子任务 4）

- 前端 `features/file/utils/externalLibraryTree.ts`（纯模型）：快照 → `External Libraries`
  顶层合成节点（`extlib:root`，计数为库根数）；库根一级（label + kind 徽标，不可用根
  disabled + hint）；`DependencyCache` 条目按根路径包含判定嵌套在根下（`presetChildren`，
  展开无需 IPC）；孤儿条目直挂顶层。节点 id：库根/目录/文件用目标环境绝对路径，归档内节点用
  `extlib:archive:<archivePath>:<entryPath>` 合成 id（`archiveNodeId` 唯一生成点）。
- **当前文件定位（Locate Current File）**：定位目标是按寻址域分派的联合类型
  `FileTreeLocateTarget = workspace | external-fs | external-archive | null`，禁止压成一个
  字符串；`external-archive` 只认 `FileTabData.externalArchive`（`{ archivePath, entryPath }`，
  `archivePath` 必须是树上可见节点，读取仍由后端 `effective_archive` 选 sibling `-sources.jar`），
  不从 `jdt:/` 展示身份、cache path、basename 或 `FileOrigin` 反推。外部树 `locate` 先用
  `planExternalLocate` 算祖先链（最长包含根 / 归档 entry 逐级前缀），逐级 `ensureExpanded`
  （幂等）后选中叶子；外部目标绝不进入工作区 `expandPathParents` / `makeDirLoader`。
  手动按钮与 tab 切换自动定位共用 `useFilesPanelLocate`，自动定位按目标值签名去重。
- `features/file/hooks/useExternalLibrariesTree.ts`：从 `useFileStore` 的已加载目录缓存经
  `getLspLanguageId` 推导语言集合 → `externalRootsStore.ensure` 取快照；逐层展开调
  `lspListExternalRootFiles(projectPath, languageId, rootPath, { subpath, maxDepth: 1 })`
  （根节点 subpath undefined；子目录用 `relativeToRootOrNull` 计算）；失败置 `dir_state='error'`
  可重试；不写工作区 store、不注册 watcher。`useFilesPanelExternalTree` 为 FilesPanel 接线
  （回调经 ref 保持身份稳定，外部节点拦截选中/展开/打开，菜单直接抑制）。
- `FileTreeRow.tsx`：外部行渲染 kind 徽标 / 计数 / 只读标记 / 禁用 hint；禁用行不响应点击；
  外部行 `draggable=false`（不可拖入工作区）；`computeSubtreeFingerprint` 纳入 `external` 字段。
- Archive 根：后端 `list_root_files` 分支 `list_archive_modules`（Local 读 zip 中央目录，
  条目名第一段去重为模块名；远程与 subpath 浏览返回 InvalidInput）；前端归档容器（`.jar`）
  为可展开文件行（展开内容来自后端 `effective_archive` 选出的源码归档），缺源码归档为下载入口行。

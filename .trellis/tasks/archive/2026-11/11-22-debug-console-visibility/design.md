# 设计：Console 归属按项目，失败证据必有落点

> 配套 `prd.md` / `implement.md`。回答「为什么这样切」与「有哪些代价」。

---

## 0. 问题模型：证据有落点，但没有「读它的条件」

```
   失败路径（构建失败 / 前置阻断 / 启动异常）
        │
        ├─► notifyDebugError(msg)        ──► 通知中心（可见）
        └─► pushConsole('err', detail)   ──► consoleLines（写入成功）
                                                 │
                                                 ▼
                                   DebugPanel:  session ? <DebugConsolePane/> : <EmptyHint>
                                                 │
                                     失败时 session === null
                                                 ▼
                                          永远渲染 空提示
```

两个独立缺口叠成了「通知说去看日志，日志却不可见」：

| 缺口 | 内容 | 影响 |
| --- | --- | --- |
| **G1 归属缺失** | `consoleLines` 没有项目归属，只有「当前会话」这一个可用线索 | 只能拿 session 当门控 → 前置失败必然不可见 |
| **G2 出口不统一** | `nativeDebug` / `java/debug` 只发通知 + 推行，不写 `error`/`panelOpen` | 面板里既无横幅也无归属线索 |

`sessionSlice` 的两条失败路径（adapter 缺失、无 launch 配置）已经写 `{error, errorProjectId, panelOpen, panelTab}`
—— **既有正确惯用法在库里，只是没被前置失败路径采用**。本任务不是发明机制，是把它铺到漏掉的地方。

---

## 1. 核心决策：归属的主语是「行」，且永不清空历史

### 1.1 状态形状

```ts
// types.ts —— 行携带归属（写入时确定）
export interface ConsoleLine {
  id: string;
  kind: 'in' | 'out' | 'err' | 'sys';
  text: string;
  /** 写入时的所属项目；读时按当前项目过滤。 */
  projectId: ProjectId | null;
}

// store/debug/consoleSlice.ts
consoleProjectId: ProjectId | null;      // 盖戳上下文（不是渲染依据）
claimConsole(projectId: ProjectId): void; // 只改上下文，**永不清空行**
pushConsole(kind, text): void;            // 签名不变；内部盖 get().consoleProjectId
```

**为什么盖戳上下文 + 行字段两者都要**：37 处写入点里绝大多数已经在项目上下文里（`ctx.projectId` /
`session.projectId`），但**逐处手传**会在 2 处拿不到（`stackSlice` 的「No active debug session」类
提示），那就只能允许传 `null`，类型强制实际上就失效了。改由唯一写入渠道（`pushConsole`）在盖戳时
取上下文：三种入口设置一次，37 处零改动，且写入一致性由一个赋值点保证。

### 1.2 限长与清空规则

| 时机 | 行为 |
| --- | --- |
| 写入 | 盖戳后按项目裁剪：**每个项目各自保留尾部 200 行**（其它项目的行不受影响） |
| 换项目 | **什么都不发生**（历史保留，切回仍可见） |
| 新会话启动（`resetSession`） | 只清**该项目**的行（同一项目的上一轮证据让位给本轮）；其它项目历史不动 |

### 1.3 唯一判定

归属变成行字段之后，「可见性」不再是一个布尔开关，而是**一次过滤**。因此只需一个纯函数
（放在 `runner/sessionVisibility.ts`，与 `isSessionVisibleFor` 并列 —— 那是「可见性判定只允许一处实现」的落点）：

```ts
/** 当前项目可见的 console 行（渲染与「有没有行」共用同一个谓词）。 */
export function consoleLinesFor<T extends { projectId: ProjectId | null }>(
  lines: readonly T[],
  activeProjectId: ProjectId | null,
): T[];
```

- 空态判定 = `consoleLinesFor(...).length === 0`，**不另写**一个 `isConsoleVisibleFor`：同一件事两种问法就是两套实现；
- `activeProjectId === null`（无激活项目）→ 返回空；`projectId === null` 的行永不命中；
- `DebugPanel` 与 `DebugConsolePane` 都只经它取行，不写第二份比较。

### 1.4 被否掉的方案（含真实理由）

| 方案 | 为何不行 |
| --- | --- |
| **缓冲级归属 + 换项目清空**（本设计初稿） | **用户明确否决**：一次失败往往要对照着修代码，切项目就清掉等于让用户重新制造失败。历史是证据，不是缓存 |
| 逐处手传 `projectId` 给 `pushConsole` | 37 处改动；`stackSlice` 等 2 处拿不到项目上下文 → 只能允许 `null`，类型强制名存实亡 |
| `Map<ProjectId, ConsoleLine[]>` | 读取侧要改选择器与 `DebugConsolePane` 的契约，收益与「行携带归属」完全相同；且多一份“缓冲身份”概念 |

> 记一笔：初稿用「缓冲上限 200 行本就承担不了历史」来论证清空可接受 —— **那个论证错了**：
> 证据的价值不在长度，而在“我马上要拿它对照改代码”的那几分钟里它必须还在。

---

## 2. 统一失败出口

`exec/debugConsole.ts` 增一个编排函数，替换现存 8 处「通知 + 推行」的手工组合：

```ts
export interface DebugFailure {
  projectId: ProjectId;
  /** 通知 + 面板横幅用的短句（≤1 行，不含原始日志）。 */
  message: string;
  /** 进 console 的原始证据：字符串数组或 build 双流。 */
  detail?: string[] | { stdout?: string; stderr?: string };
}

export function failDebugSession(failure: DebugFailure): void;
```

行为（顺序固定）：

1. `claimConsole(projectId)`；
2. 把 `detail` 规整成行（字符串数组原样；双流按 `stdout → stderr` 合并，取尾部 50 行，复用 `MAX_BUILD_LOG_TAIL_LINES`）推入 console，`kind: 'err'`；
3. `set({ error: message, errorProjectId: projectId, panelOpen: true, panelTab: 'console' })`；
4. `notifyError(message)`。

**为什么 message 与 detail 分开**：通知是"发生了什么"，console 是"编译器说了什么"。把日志塞进通知会被
通知中心截断，把摘要塞进 console 会让用户先读一句没信息量的话。

### 2.1 调用点迁移（全部改为 `failDebugSession`）

| 位置 | 现在 | 改为 |
| --- | --- | --- |
| `exec/nativeDebug.ts` 构建抛错 | `pushConsole` + `notifyDebugError` | `failDebugSession({projectId, message, detail: message})` |
| `exec/nativeDebug.ts` 构建 exit≠0 | `pushBuildLogTail` + `notifyDebugError` | `failDebugSession({projectId, message, detail: {stdout, stderr}})` |
| `exec/nativeDebug.ts` 产物缺失/歧义 | `pushBuildLogTail` + `notifyDebugError` | 同上（detail 保留构建日志） |
| `languages/java/debug.ts` ×5（模块根/聚合根、选择器、launcher、bundle 安装、产物预检） | `pushConsole` + `notifyDebugError` | `failDebugSession({projectId: ctx.projectId, message})` |
| `store/javaDebugStore.ts:187` | 同上 | 同上 |

`notifyDebugError` 保留（仍有"非面板内失败"的调用者时用），但 native/java 这两条链路不再直接调用它。

---

## 3. UI 变更（`components/DebugPanel.tsx`）

```tsx
const activeProjectId = useProjectStore((s) => s.activeProject?.id ?? null);
const consoleLines = useDebugStore((s) => s.consoleLines);
// 行的项目过滤 + 空态判定共用同一个谓词（唯一实现）
const projectLines = consoleLinesFor(consoleLines, activeProjectId);
...
{panelTab === 'console' &&
  (projectLines.length > 0 ? (
    <DebugConsolePane lines={projectLines} />
  ) : (
    <EmptyHint>No debug output yet for this project</EmptyHint>
  ))}
```

- 会话页签（Frames & Variables）保持以 `session` 为门控 —— 它**确实**需要会话，这不是缺陷；
- **console 页签不再看 `session`**：看的是“当前项目有没有行”；
- 空态文案改为「本项目还没有输出」，不再暗示"要等会话"；
- 若 `DebugConsolePane` 继续直读 store，则它内部必须用**同一个** `consoleLinesFor`，否则会出现
  “判定说有行、渲染却没行”的两套过滤。改 props 接收（如上）是更安全的形式。

### 3.1 历史与空态的边界

| 情形 | 行为 |
| --- | --- |
| 项目 A 失败 → 切到 B | B 显示空态；**A 的行保留在 store**（不删） |
| 切回 A | A 的行原样可见，无需重新失败 |
| 项目 A 再次启动会话 | `resetSession` 只清 A 的行；其它项目历史不动 |
| store 里存在 `projectId = null` 的行（升级瞬间/认领前写入） | 永不渲染（不会被误归到任何项目）；不报错 |

---

## 4. 入口认领点（谁保证归属一定被设置）

| 入口 | 认领 | 说明 |
| --- | --- | --- |
| `exec/launch.ts::debugTarget` | `claimConsole(ctx.projectId)` | Debug 的**唯一前门**（已在此 `openPanel('console')`）—— 一处覆盖全部语言 |
| `store/debug/sessionSlice.ts::start / startWithConfig / rerun` | 在既有 `set({panelOpen:true,…})` 里补 `consoleProjectId: projectId` | 绕过前门的直接调用（rerun、恢复） |
| `failDebugSession` 内部 | `claimConsole(projectId)` | 兜底：即使前门被绕过，失败证据也能被归属并渲染 |

三处都是「已存在 projectId 的既有 set 调用旁边加一个字段」，不新增流程分支。
**认领只影响后续行的盖戳，不影响已存行**（那是 1.2 的“换项目什么都不发生”）。

---

## 5. 测试策略

| 层 | 用例 |
| --- | --- |
| 纯函数 | `consoleLinesFor`：只返回当前项目的行且保持原顺序；跨项目为空；`activeProjectId === null` 为空；`projectId === null` 的行永不命中 |
| store slice | 写入盖戳 = 当前上下文；**换项目后旧行仍在**（这是本次需求的核心断言）；切回原项目能读到旧行；每项目限长 200（写 201 行只保留尾部 200，且不影响其它项目）；`resetSession` 只清本项目行 |
| 失败出口 | `failDebugSession` 写入 `error`/`errorProjectId`/`panelOpen`/`panelTab` 且推入 detail 尾部 50 行 |
| 组件 | `DebugPanel`：无会话 + 当前项目有行 → 渲染行（**本次 bug 的直接回归**）；切到项目 B → 不渲染 A 的行；**切回 A → A 的行仍在**（#14 与“不丢历史”同时钉住）；无行 → 新空态文案 |
| 接线 | `nativeDebug`：构建失败时 `failDebugSession` 被调用且带 stderr 尾部（用 fake langIo，不需要真实 go/cargo） |
| 变异验证 | ①把 `DebugPanel` 的门控改回 `session ?` → 必须变红；②把 `claimConsole`/写入口改成“换项目清空” → “切回仍可见”用例必须变红 |

`DebugPanel` 渲染依赖 `projectStore` / `useDragResize`（`window.innerHeight`）/ 若干子面板：用 store 直接
`setState` 铺前置状态，`useDragResize` 在 jsdom 下只读 `innerHeight`（已有默认值），无需额外垫片。

---

## 6. 兼容、风险与回滚

- **无 IPC 变更、无 Rust 改动**：纯前端 store + 渲染 + 出口函数；
- **回滚**：revert 一个 commit；无迁移、无持久化状态（`consoleLines` 本就不落盘）；
- **风险 1**：把 `panelTab` 强制成 console 会打断正在看 Frames 的用户 —— 仅在**失败**时发生，且失败时
  Frames 本来没有内容（无会话）；
- **风险 2**：盖戳上下文若在失败前没被认领 → 行 `projectId = null`，永不渲染。兜底：`failDebugSession`
  内部先 `claimConsole`；再由「三个入口都认领」的接线用例钉住；
- **风险 3**：Java 侧 8 处替换时漏掉一处 → 该路径仍只弹通知。验收用 `rg "notifyDebugError"` 检查：
  native/java 两链路零残留（除 `debugConsole.ts` 自身定义）。

## 7. 与兄弟任务的关系

| | `java-artifact-guard` | 本任务 |
| --- | --- | --- |
| 层次 | Java 语言模块（运行前置） | 通用 Debug 面板 + store（证据渲染） |
| 触发场景 | 产物不可信（过期 / 桩） | 任何会话建立前的失败 |
| 交集 | Java 阻断消息改经 `failDebugSession` 后**自动获得可见性**（本任务交付后） | 不修改 Java 产物判定逻辑 |

因此**先合入本任务更划算**：它让后续 Java 任务的阻断消息立刻可见，无需再单独处理呈现。

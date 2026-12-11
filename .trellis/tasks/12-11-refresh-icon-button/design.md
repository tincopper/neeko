# Design — 刷新按钮的统一形态

## 1. 一句话

把「刷新按钮」拆成**两层**：一个无状态的展示组件（几何 + 图标 + 转圈条件），
加一个把 async 动作变成 `{ busy, onRefresh }` 的 hook。`refreshing` 是**必填 prop**，
逼着每个调用点回答「谁在飞」。

## 2. 为什么不是「组件自己管状态」

最直觉的写法是 `<RefreshIconButton onRefresh={asyncFn} />`，组件内部 `useState` 管在飞。
**这条路走不通**，原因是仓库里已有的 9 处刷新按钮，其「在飞」状态**不是按钮私有的**：

| 站点 | 同一份 `loading` 还被谁消费 |
| --- | --- |
| `BranchInfo` | fetch / pull / push 三个按钮的 `disabled` |
| `BrowserToolbar` | iframe 遮罩、地址栏进度 |
| `ConversationPanel` | 列表空态判断（`!loading && !refreshing`） |
| `AgentSkillContent` / `ProjectSkillContent` | 首次加载骨架 |
| `TeamTaskCenterView` | 正文三态（loading / error / 内容） |
| `WorkItemRunsSection` | 「还没拿到」的派生（`usable === null`） |

组件再自管一份，就是同一个事实的两个表示 —— 红线 17 禁止影子副本。
所以组件必须是**受控**的，`refreshing` 由持有该动作的那一层给出。

反过来说，「组件受控」并不解决「6 处根本没有状态」的问题。那 6 处的补法不是让组件
自己造状态，而是让**数据 hook 暴露它本来就该有的在飞事实**（见 §4 接线表）。

## 3. 契约

### 3.1 `src/shared/components/RefreshIconButton.tsx`

```tsx
export type RefreshIconButtonSize = 'xs' | 'sm' | 'md';

export interface RefreshIconButtonProps {
  /**
   * 是否正在刷新。**必填**，不给默认值。
   *
   * 传 `false` 是合法的，但它是一个**声明**：「这里没有在飞状态」。
   * 若这个动作确实是异步的，正确做法是去持有它的 hook / store 里把 `busy` 取出来，
   * 而不是在这里写 `false`。
   */
  refreshing: boolean;
  onRefresh: () => void;
  /** 可访问名。图标按钮没有可见文字，这是唯一的可读来源。 */
  label: string;
  /** 悬停提示，默认等于 `label`。 */
  title?: string;
  /** 与「正在刷新」无关的额外禁用原因（如地址栏为空、技能未启用）。 */
  disabled?: boolean;
  /** 几何档位，默认 `sm`。 */
  size?: RefreshIconButtonSize;
  className?: string;
  'data-testid'?: string;
}

export const RefreshIconButton: React.FC<RefreshIconButtonProps>;
```

内部结构（要点，不是完整实现）：

```tsx
<button
  type="button"
  onClick={onRefresh}
  disabled={disabled === true || refreshing}
  aria-label={label}
  title={title ?? label}
  data-testid={testId}
  className={cn(GEOMETRY[size], 'transition-colors',
    'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue',
    'disabled:pointer-events-none disabled:opacity-50', className)}
>
  <RefreshCw size={ICON_SIZE[size]} aria-hidden="true"
    className={refreshing ? 'animate-spin' : undefined} />
</button>
```

三条刻意选择：

1. **`animate-spin` 加在图标上，不加在 button 上。** 现状 `LogToolbar` 加在 button 上，
   旋转的是带 padding 的圆角盒 —— 底色不可见时看不出，但一旦 hover 有底就会「转一个方块」。
2. **`aria-hidden` + `aria-label`**：图标不进可访问名，名字只由 `label` 给（与
   `component-guidelines.md` §「图标按钮的命名」一致）。
3. **`title` 默认取 `label`**：`FilesPanelHeader.test.tsx` 按 `title="Refresh file tree"`
   查按钮，默认值让 15 处不必各写一遍。

### 3.2 尺寸档（三档，覆盖现有 6 种写法）

| 档 | 盒 | 图标 | 现有写法映射 |
| --- | --- | --- | --- |
| `xs` | `size-5`（20px） | 12px | `LogToolbar`（`p-0.5`+12 = 16px） |
| `sm` | `size-6`（24px） | 13px | `BranchInfo`（`p-1`+13 = 21）、`FilesPanelHeader`（`p-1`+14 = 22）、`HtmlPreview`（`px-2 py-1`+12 ≈ 20）、`McpAgentContent` / `AgentSkillContent` / `ProjectSkillContent`（`p-1.5`+14 = 26）、`BrowserToolbar`（24/12）、`WorkItemRunsSection` / `RunRowActions`（24/12） |
| `md` | `size-7`（28px） | 14px | `TasksPanelHeader`（28/14）、`TeamListSection` / `TeamBoardCenterView` / `TeamTaskCenterView`（28/13）、`ConversationPanel`（`Button size=icon` 28/16） |

**为什么不是两档**：`LogToolbar` 与 `TagGroupRail` 是 16px 盒；并进 `sm`（24px）会让 git log
工具栏与侧栏行高各涨 8px。`xs`（20px）只涨 4px，且在 24px 可访问下限的合理邻域内。

**为什么不是四档**：再细一档就等于把「每种现有写法」都保留下来，收敛失效。

**已知视觉变化**（AC8 截图确认）：`xs` 16→20、`BranchInfo` 21→24、`FilesPanelHeader` 22→24、
`HtmlPreview` 20→24、`McpAgentContent` 26→24、`BrowserToolbar` 图标 12→13。
hover 色从 `accent-blue`（`BranchInfo` / `LogToolbar`）统一到 `text-text-primary`（多数派）。

### 3.3 `src/shared/hooks/useRefreshAction.ts`

```ts
/** 最小可见时长：Promise 落地后不足这个时长就补等。 */
export const MIN_VISIBLE_MS = 300;

export interface RefreshAction {
  /** 是否在飞（含补等窗口）。 */
  busy: boolean;
  /** 触发一次；在飞期间重复调用被忽略。 */
  onRefresh: () => void;
}

export function useRefreshAction(run: () => Promise<unknown>): RefreshAction;
```

实现要点：

- `run` 每次渲染都可能换引用 → 内部用 `useRef` 存最新一份，`onRefresh` 的 `useCallback`
  依赖恒为空（与 `usePulseRefresh` 同一手法）。
- **并发闸**：`busyRef` 为 true 时直接 return，不发第二次。
- **卸载闩**：`mountedRef`，补等结束后不再 `setState`。
- **错误**：`try/catch` + `console.error('[refresh] …', err)` 后正常收尾 —— 不吞掉
  「调用方没处理错误」这件事的可见性（错误展示由调用方/ store 负责，本 hook 只保证
  未处理 rejection 不逃逸出 onClick）。
- **补等**：`const elapsed = performance.now() - startedAt; if (elapsed < MIN_VISIBLE_MS) await sleep(MIN_VISIBLE_MS - elapsed);`

**消费方是 owner 适配层，而不是展示组件**：文件树的 `useFileTreeSync`、Team 的
`useTeamRefreshActions`、Tasks / 任务详情各自的 owner 适配点使用它。MCP 入口已有
`loading` owner 状态，直接复用它，避免为了按钮再造一份 busy。这个 hook 只提供手动点击的
最小可见租约；各 owner 的真实 `loading` 仍是数据状态，两者由调用方 OR 合并后传给按钮。
护栏（§6）会把后续新增且没有 owner 状态的刷新按钮推向同一形态。
**不做的**：不做「受控 + 自动」双模式，不做 `retry` 策略，不做超时中断（YAGNI）。

## 4. 逐点接线

判据：`refreshing` 只能来自**持有该动作的那一层**。

| # | 站点 | 改动 | `refreshing` 来源 |
| --- | --- | --- | --- |
| 1 | `FilesPanelHeader` | 换组件 + 新增 `refreshing` prop；手写 SVG 删除 | `useFileTreeSync` 新增返回值（内部 `useRefreshAction`，`refreshTree` 已返回 `Promise<void>`） |
| 2 | `FilesPanelWrapper` | 透传 `refreshing={refreshing}` | 同上 |
| 3 | `TasksPanelHeader` | 换组件 + 新增 `refreshing` prop | `TasksPanel` 的 `useTaskFeed().loading`（三个 provider 的并集，首次加载即真） |
| 4 | `TasksPanel` | 透传 `refreshing={loading}` | 同上 |
| 5 | `WorkItemRunsSection` | 换组件 | `useWorkItemRuns().loading`（`usable === null`，`reload()` 后立刻为真） |
| 6 | `RunRowActions` | 换组件 + 新增 `refreshing` prop | 同 #5，经 `WorkItemRunList` → `WorkItemRunRow` 两层透传（这两层本就是纯呈现，prop 直传是既有风格） |
| 7 | `McpAgentContent` | 换组件 | 既有 `loading`（`refreshDeployed` 的 owner 状态） |
| 8 | `TeamListSection` | 换组件 | `useTeamList().loading`（store 已有；`reload` 内部 `void refresh()`，不影响） |
| 9 | `TeamBoardCenterView` | 换组件 | `useTeamPanel().loading`（hook 已返回，此前没人用） |
| 10 | `TeamTaskCenterView` | 换组件 | 组件内既有 `loading` |
| 11 | `BranchInfo` | 换组件 | 既有 `loading` prop |
| 12 | `LogToolbar` | 换组件 | 既有 `loading` prop |
| 13 | `BrowserToolbar` | 换组件 | `refreshing={isLoading}`、`disabled={!url}`（把两个禁用原因拆开：`isLoading` 由组件内部管，`!url` 走 `disabled`） |
| 14 | `ConversationPanel` | 换组件（去掉 `Button` 包装） | 既有 `refreshing` |
| 15 | `AgentSkillContent` / `ProjectSkillContent` | 换组件 | 既有 `refreshing` |
| 16 | `HtmlPreview`（两处） | 换组件 | 既有 `isLoading`；`193`/`209` 的独立 spinner **保留**（它们是「内容区遮罩」不是按钮） |

**不改的**：`useWorkItemRuns` / `useTaskFeed` / `useTeamList` 等 hook 的返回类型。
它们已经有 `loading`，不需要额外返回 Promise —— 那是更大的重构，且与「按钮不转」无关。

## 5. 测试策略

### 5.1 组件单测（`src/shared/components/__tests__/RefreshIconButton.test.tsx`）

- `refreshing=false` → 图标无 `animate-spin`；`true` → 有
- `disabled` 与 `refreshing` 合并：任一为真则 `button.disabled`
- `aria-label` = `label`；图标带 `aria-hidden`；按钮可访问名不含图标内容
- `title` 默认 = `label`，显式传入时覆盖
- 三档的盒类与图标 `size` 属性
- 点击调用 `onRefresh`；`disabled` 时不调用

### 5.2 hook 单测（`src/shared/hooks/__tests__/useRefreshAction.test.ts`）

- `busy` 在 `run` 期间为 true、落地后为 false
- 不足 `MIN_VISIBLE_MS` 时补等（fake timers）
- 在飞期间重复调用只触发一次
- `run` reject 时 `busy` 仍回落，且不抛未处理 rejection
- 卸载后不再 `setState`（无 act 警告）

### 5.3 既有测试的处置

按可访问名查询的（`TasksPanelHeader` / `FilesPanelHeader` / `TeamPanel.teamList` /
`TeamTaskCenterView` / `WorkItemDetail` / `WorkItemRunsSection`）**应当原样通过** ——
这正是 R6 的意义。唯一要改的是 `TasksPanelHeader.test.tsx:55` 的
`getByTestId('icon-refresh')`：组件统一给图标 `data-testid="refresh-icon"`，
断言同步改名（**不是**删断言）。

## 6. 护栏：`check_refresh_button_reuse`

`tools/guards/checks/check_refresh_button_reuse.py`：

- **扫描集**：`src/**/*.tsx`，排除 `*.test.tsx`、`src/shared/components/icons/**`
- **判据**：生产 TSX 的刷新/重载命名 `<button>` / `<Button>` 块内直接出现
  `RefreshCw` / `RotateCw` → 违规，报「改用 `<RefreshIconButton>`」；sync / restart / 文字
  按钮块不命中。
- **豁免**：`src/shared/components/RefreshIconButton.tsx`（组件自身）
- **空扫描集判失败**（模式失效后不许静默通过）
- `GUARD.docs` 指向 `.trellis/spec/frontend/component-guidelines.md`

**为什么不用 ESLint**：`no-restricted-syntax` 能做，但需要 JSX 双元素关联判定
（同文件出现两个不同元素），AST 选择器写起来比 15 行 Python 更脆；而仓库的护栏框架
已经有「扫源码文本 + 反证测试」的成熟形态。

**它拦不住什么**（诚实记账）：拦不住「传了 `refreshing={false}` 假装接线」。那一层靠
**类型必填 + review**，不靠静态扫描。

## 7. 取舍

| 决定 | 代价 | 为什么不换 |
| --- | --- | --- |
| 组件受控、`refreshing` 必填 | 调用点两行而非一行 | 自管会产生影子副本（§2） |
| 三档尺寸而非像素级保留 | ±2~4px 视觉变化 | 保留 = 没收敛 |
| `useRefreshAction` 由多个 owner 适配层消费 | 增加一层手动反馈编排 | 文件树、Team、Tasks 的最小可见租约不能各写一遍；展示组件仍保持无状态 |
| 护栏只查「手搓」 | 查不出 `refreshing={false}` | 静态扫描判不了「这个 false 是不是诚实」 |
| 不改 hook 的返回类型 | `useTaskFeed.refresh` 仍是 `() => void` | 改它要动 provider 拉取结构，与本任务无关 |

## 8. 回滚

单一 commit 内可回滚：新增 2 个文件（组件 / hook）+ 1 条护栏 + 16 处替换。
若中途放弃，删掉新增文件、`git checkout` 那 13 个组件文件即可 —— 没有任何数据/协议变更。

# 设计：两个浮层、两条规则、各一处实现

## 1. 边界

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 定位（纯函数） | `src/shared/utils/popoverPosition.ts` | 给定锚点 + 面板宽度，算出浮层位置。**不做 DOM 写入** |
| 菜单（组件） | `src/shared/components/ContextMenu.tsx` | 指针锚定菜单：portal + 视口夹紧 + Escape/外部点击 + 滚动 |
| 面板（组件） | `src/features/git/components/BranchSwitcherPanel.tsx` | 分支列表 + 搜索 + 动作栏；**不自带定位、不自带菜单实现** |
| 宿主（item） | `src/features/git/components/BranchStatusBarWidget.tsx` | 触发按钮 + 背板 + 把面板放到上拉位置 |

依赖方向不变：`shared/` 不认识 `features/`，`features/git` 只经公开面消费 `shared/`。

## 2. 定位契约（**已被 §7 取代，保留作决策记录**）

> 本节论证的是「两个函数」的形态（上拉 `getUpwardPanelPosition` + 通用 `getPopoverPosition`）。
> §7 把两者合并成一个 `getFloatingPanelPosition` 之后，本节的函数签名与调用点已不存在；
> 保留它是为了记住「为什么当初以为要拆两个」以及那个判断错在哪：**几何不同不等于规则不同**
> —— 状态栏触发器只是「下方可用空间约为 0」的特例，翻转规则自己就会选到上方。

两者是**不同几何**，不是同一规则的两种写法：

| 场景 | 锚点 | 输出 | 现状 |
| --- | --- | --- | --- |
| 普通触发器（AgentPopover） | 任意位置 | `top`（优先下方，空间不足翻转） | `getPopoverPosition` |
| 窗口底边触发器（状态栏） | 状态栏按钮 | `bottom`（永远向上） | 9 份拷贝 |

状态栏触发器下方永远没有空间，翻转判断没有意义；它需要的是「贴住底边 + 左右夹紧」。
把它塞进 `getPopoverPosition` 会让那个函数长出 `bottom`/`top` 两种返回值（调用方必须知道
自己在哪一档），所以拆成两个签名明确的函数，同一个模块、同一份文档。

```ts
export interface UpwardPanelPosition {
  /** 面板左边缘（已夹在 `[padding, innerWidth - width - padding]`）。 */
  left: number;
  /** 面板底边缘（距视口底），`innerHeight - rect.top + gap`。 */
  bottom: number;
}

export function getUpwardPanelPosition(
  anchorEl: HTMLElement,
  panelWidth: number,
  gap = 4,
  padding = 8,
): UpwardPanelPosition;
```

**为什么 `panelWidth` 由调用方给**：面板宽度是内容相关的（`min-w-[260px] max-w-[360px]`），
只有 DOM 知道真实值。调用方在 `useLayoutEffect` 里测量后传进来 —— 纯函数因此仍可单测
（jsdom 可伪造 `getBoundingClientRect` 与 `innerWidth`）。

**为什么是 `useLayoutEffect` + 直接写 style，而不是 `useState`**：`ProjectSwitcherItem`
的既有注释已经给出结论 —— DOM 几何同步进 state 会触发 `react-hooks/set-state-in-effect`，
且 `useLayoutEffect` 在首帧绘制前就位、无位置跳变。本轮把 `BranchStatusBarWidget` 的
`panelStyle` state 一起删掉，与兄弟项对齐。

## 3. 菜单契约：声明式 items

`shared/components/ContextMenu.tsx` 的输入是 `ContextMenuItem[]`（`separator` / `label` /
`action` / `disabled` / `danger` / `icon` / `shortcut`）+ 指针坐标。分支菜单映射：

| 菜单项 | 状态 | 理由 |
| --- | --- | --- |
| `Checkout` | 启用，当前分支禁用 | 现有行为不变 |
| `Copy Name` | 启用 | 现有行为不变（走 `useCopyToClipboard`） |
| `Compare with Current` / `Merge into Current` / `Rebase onto Current` | `disabled` | 既有 `Coming soon` 占位，保持 |
| `Delete` | `disabled` | 现状是**空操作**（`case 'delete': break;`）。显式禁用比「点了没反应」诚实；接线见 PRD 非目标 |

Escape 的双层语义：面板自身的 `handleKeyDown` 在 `contextMenu` 非空时只关菜单并 `return`
（既有守卫，保留）；共享菜单在 `document` 上的 Escape 监听随后关同一个菜单 —— 幂等。
**面板不得因此关闭**（AC4）。

## 4. 迁移范围（本轮）

| 站点 | 动作 |
| --- | --- |
| `BranchSwitcherPanel` | 删手写菜单 → 共享 `ContextMenu` |
| `BranchStatusBarWidget` | 删 `panelStyle` state → `useLayoutEffect` + `getUpwardPanelPosition` + resize 重测 |
| `ProjectSwitcherItem` | 内联公式 → `getUpwardPanelPosition`（消掉「照搬」注释） |
| `LspSlotItem` / `PromptsStatusSection` / `useLspStatusMenus` / `NotificationList` | **本轮不动**（实施时的范围修正，见下） |
| `agent-chat` 3 处 | **不动**（PRD 非目标） |

**实施时的范围修正**：原计划把这 4 处一起迁，实测它们的几何与 `getUpwardPanelPosition` 不匹配 ——
`PromptsStatusSection` 是**右锚定**（`right: max(8, innerWidth - rect.right)`），`LspSlotItem` /
`useLspStatusMenus` 在**面板尚未渲染时**就 setState 定位（拿不到 `offsetWidth`，只有 `minWidth` 常量）。
硬套会让「一个函数」长出 `align` / `width` 两种可选形态，且要改这三个面板的渲染时序 —— 风险大于收益。
本轮只迁两个**几何完全匹配**的站点（分支 / 项目），其余在 spec 里登记为「待迁」，等各自 feature
动到时按同一函数收口。

`status-bar.md` 硬性规则 5 改写：从「写这条公式」变成「调这个函数」，并说明为什么禁止再写内联公式。

## 5. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 共享菜单的视觉与分支面板其它元素不协调 | **修正（2026-12-09，用户实测）**：菜单换组件后的观感没问题，问题在**面板本身**。菜单的材质/字号一律**不动**（回到 `bg-bg-tertiary` + `rounded-md` + `text-[0.9em]`），只保留复用与夹紧。 |
| Escape 一次关两层 | AC4 单测钉住；保留面板既有的 `contextMenu` 守卫 |
| 上拉位置在窗口 resize 后失效 | `useLayoutEffect` 里挂 `resize` 重测（`ProjectSwitcherItem` 既有做法） |
| 迁移 LSP / Prompts 时行为漂移 | 只换公式、不改尺寸与层级；跑这两个 feature 的既有测试 |

## 6. 面板行语言（2026-12-09 修正后的实际落点）

用户反馈把方向纠正为：**弹窗（右键菜单）没问题，要改的是上拉列表本身**。于是本轮只动面板内部：

| 元素 | 改前 | 改后 | 依据 |
| --- | --- | --- | --- |
| 行 | 贴边 + 3px 竖条 + `py-1` | `mx-1 rounded-md px-2 py-1.5` 行块 | `shared/components/nav/NavRow` 的行骨架 |
| 当前分支 | 左侧蓝条 + 蓝字 | `bg-bg-selected` 行块 + accent 加粗名 | `NavRow` 的 `active` 态 |
| 键盘焦点 | `bg-accent-blue/10`（与当前态互斥，当前行聚焦无反馈） | `ring-1 ring-inset ring-accent-blue/40` | 焦点与状态分两条通道；列表行 `ring-inset` 约定 |
| 星标 | `text-muted/20` + `hover:!text-text-muted`（与 `hover:text-accent-yellow` 打架 ⇒ 悬停永远不变黄） | `text-muted/30` + `hover:text-accent-yellow` | 去掉 `!` 冲突 |
| 分组标题 | `text-[10px] text-muted/60` | `text-[10.5px] font-bold tracking-[0.14em] uppercase` | `nav/NavSection` 的标题语汇 |
| 搜索框 | 裸 `<input>` | `ui/Input size="sm"`（压平：无边框/透明底/无内距） | `component-guidelines.md`「表单控件必须复用 ui/ 原语」——裸标签会丢 IME 空格守卫与 WebKit 关断 |
| 内距 | 列表 `py-1`、行内 `pr-3` | 列表 `p-1`、行 `px-2`、搜索/分组 `px-3`（文字统一 12px 起） | — |

**为什么不直接用 `NavRow`**：本列表是 `role="listbox"`，子项必须是 `option`；`NavRow` 渲染 `<button>`
（`role=button`），套进来 ARIA 就错。故只复用**类的语言**，并在文件里写明这条判据。

## 7. 碰撞检测（2026-12-09 第二次实测后的收敛）

用户实测第二轮：**上拉（状态栏）与下拉（Git 面板）都没有碰撞检测** —— Git 面板的
`BranchInfo` 用 `absolute top-[calc(100%+4px)] left-0`，窗口矮一点面板下半截就在视口外。

于是把 §2 的「上拉函数」升级成一条通用规则（`getFloatingPanelPosition`）：

| 维度 | 规则 |
| --- | --- |
| 垂直 | 下方放得下 ⇒ 下方；否则上方；两侧都放不下 ⇒ 选空间大的一侧并**限高** |
| 水平 | 夹进 `[padding, innerWidth - width - padding]` |
| 高度 | `maxHeight = min(调用方上限, 该侧可用空间)`，由面板内部 `flex-1 min-h-0 overflow-y-auto` 收缩 |

宿主抽成 `shared/components/AnchoredPopover`（portal + 背板 + 测量 + resize 重测），
三个站点共用：`BranchStatusBarWidget`（状态栏上拉）、`BranchInfo`（Git 面板下拉）、
`ProjectSwitcherItem`（项目上拉）。

删除的旧实现：`getUpwardPanelPosition`（永远向上、无高度上限）、`getPopoverPosition`
（`openUp` 只翻动画原点、没翻位置）。`AgentPopover` 一并迁到新函数。

## 8. 评审后的收敛（2026-12-09 第三轮）

| 项 | 结论 |
| --- | --- |
| 右锚定 | `getFloatingPanelPosition` + `AnchoredPopover` 加 `align: 'left' \| 'right'`。右簇浮层必须右对齐，否则面板会从按钮向左长、把按钮盖住；两种对齐共用同一套夹紧，所以是**参数**而不是第二个函数。`PromptsStatusSection` 随即迁到宿主（右对齐），该参数因此有真实消费者。 |
| 锚点移动 | `AnchoredPopover` 观察**锚点父容器**（复用 `shared/utils/containerObserver`），覆盖「项目名变长 / dock 分栏拖动」这类不触发 `window.resize` 的移位。观察面板自身会自激，观察锚点自身往往无效（尺寸不变）。 |
| 禁用项的空动作 | `ContextMenuItem` 改成联合类型：`disabled: true` 与 `action` **互斥**。禁用项不再被迫编 `() => undefined`，「点了没反应」在类型层面就不成立。 |
| 菜单项可测 | 抽成纯函数 `features/git/components/branchContextMenuItems.ts`（面板 -40 行，判据可直测）。 |
| 焦点可见 | 搜索行 `focus-within:border-accent-blue/40`（行内不套 ring），`ui/Input` 的 ring 覆盖掉后仍有可见焦点。 |
| ARIA | 采用 **combobox + listbox** 模式：搜索框是 `role="combobox"`（`aria-controls` + `aria-activedescendant`，焦点始终留在输入框），`role="listbox"` 只包列表本身；行内星标改为装饰（`aria-hidden`），键盘等价路径是 Space —— `option` 里不能再嵌 `role="button"`。副作用：option 的可达名回到分支名本身（读屏器不再念「☆main」）。 |
| 字号 | 分组标题走 `text-micro`（字体阶梯），与 `NavSection` 同步 —— 随用户字号设置缩放。 |

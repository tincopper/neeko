# 状态栏分支面板：复用共享菜单 + 上拉定位收敛为一条规则

## 现象（用户实测，2026-12-09）

用户原话：「优化一下底部的分支切换的弹窗 UI，一个是不够美观，二个是操作弹窗是往下展开有个问题
是选择底部的分支时还是往下展开导致看不到操作选项，这时应该往上展开」。

| # | 现象 | 复现 |
| --- | --- | --- |
| A | 右键**列表底部**的分支，动作菜单从指针往下长，越出窗口底边 ⇒ `Delete` / `Copy Name` 看不到、点不到 | 状态栏点分支名 → 右键最下面一行 |
| B | 该菜单与应用其它右键菜单**不是同一套视觉**（字号 `12px`、`min-w-160px`、禁用态 `opacity-50`、自带全屏背板 `<button>`） | 与文件树 / 编辑器 / 项目项右键菜单并排对比 |
| C | `Delete` 是**能点的空操作**（`case 'delete': break;`），点了没反应 | 右键任一分支 → Delete |

## 根因（已定位，非猜测）

这是**两个浮层、两条定位规则，各已实现过一遍，分支面板两条都自己重写**的问题：

| 浮层 | 锚点 | 正确规则 | 仓库已有的唯一实现 | 分支面板现状 |
| --- | --- | --- | --- | --- |
| 面板（分支列表） | 触发器 | 贴触发器 + 左右夹紧 | `shared/utils/popoverPosition.ts` | 手写 `bottom = innerHeight - rect.top + 4`，无左右夹紧 |
| 菜单（右键动作） | 指针 | 贴指针 + 视口夹紧 + 超长滚动 | `shared/components/ContextMenu.tsx` | 手写 `fixed left/top = clientX/clientY`，**零视口逻辑** |

- 现象 A 的根因：菜单没有碰撞检测。共享 `ContextMenu` 已内置「下边界夹紧 + `maxHeight` 滚动」，
  它被 7 处特性复用（文件树 / 编辑器运行菜单 / 项目项 / PR 详情 …），分支面板是唯一没接的。
- 现象 B 的根因：应用里浮层有两套视觉语言（`ui/` 的 shadcn 一套、`shared/components` 一套），
  分支菜单是**第三套**。接上共享组件即回到统一语言。
- 「上拉公式」被复制了 9 份（`BranchStatusBarWidget` / `ProjectSwitcherItem` / `LspSlotItem` /
  `PromptsStatusSection` / `useLspStatusMenus` / `NotificationList` / `ParamSelectors` /
  `ModelPicker` / `ModelSelector`），`ProjectSwitcherItem` 的注释写着「照搬
  `BranchStatusBarWidget` 的上拉模式」，`status-bar.md` 的硬性规则 5 还把这条公式写成了规范
  —— 规范本身就是复制源。

## Requirements

- **R1 菜单复用共享组件**：`BranchSwitcherPanel` 的右键菜单改为 `shared/components/ContextMenu`
  的声明式 `items`，删除手写菜单与全屏背板。菜单在任何指针位置都必须完整可见（含列表底部）。
- **R2 面板定位单一实现**：`popoverPosition.ts` 增加「锚在窗口底边触发器」的上拉函数，
  状态栏这一簇改调它；`status-bar.md` 硬性规则 5 从「写这条公式」改为「调这个函数」。
- **R3 视觉回到统一语言**：菜单不再自定义字号/宽度/禁用态；面板容器语言保持与
  `ProjectSwitcherPanel` 一致（`bg-bg-secondary` + `rounded-lg` + `shadow-xl`）。
  > 修正（2026-12-09，用户实测）：菜单换组件后的观感没问题，**要优化的是上拉列表本身**。
  > 菜单的材质/字号一律不动；面板行语言改为 `nav/NavRow` 那一套（圆角行块 + `bg-bg-selected`），
  > 详见 `design.md` §6。
- **R4 键盘与可达性不退化**：Escape 关菜单不连带关面板；菜单项禁用态不可点且语义可辨。
- **R5 不欺骗**：`Delete` 现在是空操作 —— 本轮改为**显式禁用**（`Coming soon`），不接后端命令。

## 非目标

- **不**在 `getFloatingPanelPosition` 里做「滚动跟随」：三个锚点都不在滚动容器内，
  真出现时按 `containerObserver` 同一套路补（`AnchoredPopover` 已观察锚点父容器）。

- **不**把 `Delete` 接到 `delete_branch` 命令。破坏性 git 操作需要二次确认、当前分支/工作树守卫、
  远端分支语义与错误出口，单独一个任务。
- **不**迁移 `agent-chat` 的 3 处（`ParamSelectors` / `ModelPicker` / `ModelSelector`）与
  `NotificationList`：它们的宿主容器与生命周期不同，单独一批做。
- **不**统一 `bg-popover` 与 `bg-bg-secondary` 两套 token 名（值相同，属另一类清理）。

## Acceptance Criteria

> AC5 的迁移范围按 design.md「实施时的范围修正」收窄为分支 / 项目两处；其余在 spec 里登记为待迁。

- [x] AC1 右键列表最底部一行：菜单**完整落在视口内**（断言渲染后的 `top + height <= innerHeight`）。
- [x] AC2 `BranchSwitcherPanel` 不再有手写的 `fixed ... style={{ left, top }}` 菜单节点，
      也不再有全屏背板 `<button>`。
- [x] AC3 菜单项 `Checkout` / `Copy Name` 行为不变；`Compare` / `Merge` / `Rebase` / `Delete`
      全部 `disabled`。
- [x] AC4 Escape 关闭菜单后，面板仍打开；再按一次 Escape 才关面板。
- [x] AC5 定位纯函数有单测（翻转 / 限高 / 左右夹紧 / 左·右对齐），三个宿主
      （`BranchStatusBarWidget` / `BranchInfo` / `ProjectSwitcherItem`）都经 `AnchoredPopover`
      调它，源码里不再出现 `innerHeight - rect.top` 字面量。
- [x] AC6 `status-bar.md` 硬性规则 5 已改为「用 `AnchoredPopover`」，定位规则落在
      `component-guidelines.md`「浮层定位」（单一落点）。
- [x] AC7 `pnpm check:quick` 全绿；`vitest src/features/git src/features/status-bar` 全绿。

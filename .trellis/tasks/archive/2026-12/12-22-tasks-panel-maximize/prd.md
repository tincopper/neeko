# Tasks 面板铺满中心区（可最大化/还原）

## Goal

为 Tasks 面板增加「铺满中心区 / 还原到分栏」的动态显示范围控制。默认仍在工作区│看板分栏的右格，用户可以一键让 Tasks 占满中心区，再恢复到原来的分栏布局。

本任务只交付显示范围控制；原需求中的整体 UI 美化（表面、字阶、列宽、头部拥挤等）另开任务。铺满入口本身不借此任务重排头部。

## Background

- Tasks 位于 `AppCenter.tsx` 的中心分栏右格，默认布局为工作区 62% / Tasks 38%，Tasks 最小宽度为 380px（`AppCenter.tsx:57-64,126-137`）。
- 现有自动全宽形态为 `tasksOwnsCenter = tasksActive && !hasRealContent`（`AppCenter.tsx:99`）：整条分栏使用 `hidden`，`ProjectView` 保持挂载，Tasks 通过独占中心的挂载点占满中心区（`AppCenter.tsx:119-148`）。
- `hasRealContent` 翻转时 Tasks 会在分栏右格与独占中心挂载点之间重挂（`AppCenter.tsx:74`），所以铺满状态不能只放在 Tasks 组件的局部 state。
- Tasks 面板内部已经用 `usePersistedSplit('neeko-work-items-split', ...)` 持久化详情分栏；中心分栏同样由 `usePersistedSplit` 管理，恢复时必须保留用户之前拖动的比例。
- 铺满范围是 `center-area`，左/右 dock 不收起。Tasks 的 dock 元数据刻意不声明 `centerTakeover`（`panelMeta.ts:140`），左侧 Projects 必须继续可见。

## Requirements

- **R1 两种显示范围**：支持「分栏右格」（默认）与「铺满中心区」两种状态，用户可以来回切换。
- **R2 铺满行为**：铺满时沿用现有全宽几何：整条中心分栏隐藏，`ProjectView` 保持挂载，Tasks 通过独占中心挂载点占满 `center-area`。
- **R3 触发入口**：在 `TasksPanelHeader.tsx:151` 的 Tasks identity 区标题旁增加图标按钮；分栏态使用 `Maximize2`，铺满态使用 `Minimize2`。
- **R4 按钮可见性**：只有 `hasRealContent === true` 时显示按钮。工作区无真内容时 Tasks 已自动占满中心区，不显示无意义的切换入口。
- **R5 状态持久化**：铺满偏好为全局机器级 UI 偏好，跨项目、跨会话、离开 Tasks 再回来继续保持；存储不可用或内容非法时回退到分栏态，且不影响面板使用。
- **R6 还原布局**：从铺满态还原后，中心分栏恢复此前由用户拖动保存的比例，不重置为 62/38。
- **R7 交互反馈**：按钮提供稳定的 accessible name、tooltip、焦点环和图标状态；点击后立即反映当前铺满/还原状态。
- **R8 单实例**：任一时刻只挂载一个可见的 Tasks 面板；铺满时不得同时保留分栏右格和独占中心两份 Tasks 子树。
- **R9 既有契约**：不破坏中心框架几何唯一所有者、表面层级契约、`usePersistedSplit` 的条件面板 ID 规则、左栏 Projects 可见性和现有 Tasks 数据行为。

## Acceptance Criteria

- [x] 有真工作区内容时，Tasks 默认显示在中心分栏右格；点击 identity 区的最大化按钮后，Tasks 占满 `center-area`，左/右 dock 状态不变。
- [x] 铺满态按钮显示还原语义和 `Minimize2`；点击后回到分栏右格，并恢复用户此前保存的中心分栏比例。
- [x] 工作区没有真内容时，Tasks 仍按既有逻辑自动全宽，最大化/还原按钮不显示。
- [x] 切换 `normal` / `library` / `settings` 再回到 Tasks，或因 `hasRealContent` 翻转导致 Tasks 重挂，铺满偏好不丢失。
- [x] 重启后仍恢复上次铺满偏好；localStorage 不可用、读取异常或非法值时安全回落到分栏态。
- [x] 铺满态不会同时挂载两个 TasksPanel；ProjectView 在分栏隐藏时仍保持挂载。
- [x] Header 入口具备可访问名称、tooltip、图标状态和 keyboard focus 样式；现有 Board/List、搜索、刷新、新建、provider 开关行为不变。
- [x] 相关组件/偏好测试覆盖正常路径、自动全宽边界、持久化异常、切换与恢复布局；前端类型检查、lint 和项目质量门禁通过。

## Out of Scope

- Tasks 面板整体视觉重设计：表面层级、颜色、字号、列宽策略、卡片信息密度、头部整体换行方案。
- 新增键盘快捷键、双击手柄或拖拽到边缘自动最大化。
- 隐藏左侧 Projects 或右侧 dock，让 Tasks 覆盖整个应用窗口。
- 改变 Tasks 面板内部 Board/List 详情分栏的默认比例或详情浮层策略。

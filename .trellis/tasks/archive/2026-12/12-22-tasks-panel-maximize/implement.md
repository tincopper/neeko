# 实施计划：Tasks 面板铺满中心区

## 前置条件

- [x] 复核 `prd.md`、`design.md` 与本计划，确认本任务只包含铺满/还原，不包含整体 UI 美化。
- [x] `task.py start` 后再进入实现；实现前按 `trellis-before-dev` 加载前端、状态管理、组件和测试规范。
- [x] 保持现有工作树其它改动不被覆盖；当前仅有本任务目录未跟踪文件。

## 实施顺序

### 1. 新增持久化布局偏好

- [x] 新增 `src/shared/utils/tasksMaximizedPreference.ts`，实现 key、解析、容错读写并复用/接线安全 `localStorageOrNull`。
- [x] 新增 `src/shared/hooks/useTasksMaximizedPreference.ts`，使用 `useSyncExternalStore` 订阅本窗口写入与跨窗口 `storage` 事件。
- [x] 默认值为 `false`；非法/缺失值、读异常、写异常和 storage 不可用均静默回落/忽略。
- [x] 增加 preference 纯函数测试与 hook 更新测试：默认值、合法读写、非法值、storage 异常、本窗口更新、跨窗口事件。

### 2. 接入 AppCenter 的中心几何

- [x] 在 `src/app/components/AppCenter.tsx` 订阅 `tasksMaximized`，计算 `tasksOwnsCenter` 与 `tasksInSplit`。
- [x] 将分栏右格条件从 `tasksActive && hasRealContent` 改为 `tasksInSplit`。
- [x] 保持分栏外层 `hidden`、ProjectView 常驻、独占中心挂载点和 `CENTER_PANEL_IDS` 不变。
- [x] 以稳定 callback 将 `maximized`、`canMaximize`、toggle action 传入 `TasksCenter`。
- [x] 扩展 AppCenter 测试：四种核心矩阵、铺满时只挂一个 Tasks 探针、ProjectView 仍挂载且被 hidden、还原回分栏。

### 3. 打通 wrapper 与 feature props

- [x] 在 `TasksPanelWrapper.tsx` 增加并转发布局 props。
- [x] 在 `TasksPanel.tsx` 增加布局 props，并原样传递给 `TasksPanelHeader`。
- [x] 更新现有 TasksPanel wrapper / component 测试 fixture，保留跨域动作与项目注入行为。

### 4. 增加 Header 入口

- [x] 在 `TasksPanelHeader.tsx` identity 区的 `Tasks` 标题旁增加条件按钮。
- [x] 分栏态使用 `Maximize2`，铺满态使用 `Minimize2`；按钮仅在 `canMaximize` 时存在。
- [x] 添加 accessible name、title、focus-visible 样式和必要的 data-testid。
- [x] 保持 header 不新增背景/边框/岛壳，避免触碰现有表面层级契约。
- [x] 增加 header 测试：隐藏条件、图标切换、accessible name/title、点击回调、焦点样式。

### 5. 收口与回归

- [x] 检查 AppCenter 中 `tasksOwnsCenter`、`tasksInSplit` 的四态逻辑没有重复的中心几何判据。
- [x] 检查持久化状态没有按项目复制，也没有镜像 `hasRealContent`。
- [x] 检查分栏比例 storage key 和 `CENTER_PANEL_IDS` 未改变。
- [x] 只在收尾按项目规则运行一次 `pnpm check:quick`；开发期间只运行必要的单文件测试观察 Red/Green。
- [x] 完成前端 diff review：导入边界、React memo/callback、可访问性、表面 token、组件规模。

## 计划验证命令

- `pnpm vitest run src/shared/utils/__tests__/tasksMaximizedPreference.test.ts src/shared/hooks/__tests__/useTasksMaximizedPreference.test.ts src/app/components/__tests__/AppCenter.test.tsx src/features/work-items/components/__tests__/TasksPanelHeader.test.tsx`
- `pnpm check:quick`

## 风险与回滚点

- **状态层**：若 preference 读写/订阅的异常行为不符合现有约定，先停在共享 preference 层修正，不继续改 UI。
- **几何层**：若出现两个 Tasks 实例，优先检查 `tasksInSplit` 是否排除了 `tasksMaximized`，不要通过 CSS 隐藏第二份实例掩盖问题。
- **布局层**：若还原后比例丢失，检查是否误改 `SPLIT_ID`、`CENTER_PANEL_IDS` 或把用户拖动布局写成了新 key。
- **交互层**：若窄分栏下按钮导致 header 进一步换行，记录为已知的后续 UI 美化任务，不扩大本任务范围。
- **回滚**：撤销新 preference 模块、布局条件与 header props 即可回到原有 `tasksActive && !hasRealContent` 行为；新 storage key 可自然遗留，不影响旧版本。

# 目录结构

> 前端代码在本项目中的组织方式。

---

## 概述

Neeko 是一个基于 **Tauri v2** 的桌面应用，前端使用 **React 18 + TypeScript + Vite 7** 构建。它是一个单视图应用，视图切换通过状态管理实现。包管理器为 **pnpm**。

---

## 目录布局

```
src/
├── app/                     # 应用壳层与组合层（组装 layout slots + 协调 features）
│   ├── App.tsx              # 组合根：Provider 装配 + <AppShell/>（零布局/面板编排）
│   ├── AppProviders.tsx     # Provider 组合层（ComposeProviders 平铺装配，含 DockRegistryProvider 注入）
│   ├── AppModals.tsx        # 模态框组合层
│   ├── shell/               # 窗口骨架单一来源（AppShell：TitleBar + 工作区 + StatusBar + 浮层）
│   ├── panels/              # 固定面板体系（registry placement 单一事实源 + PanelHost 按 placement/槽位渲染 + TitleBarActions）
│   ├── components/          # app 级协调组件（可 import features）
│   │   ├── AppCenter.tsx         # 中心视图路由（单一数据源 appViewStore）
│   │   ├── ProjectView.tsx  # 项目工作区协调器（原 layout/MainContent）
│   │   ├── ToolbarFooter.tsx     # 左 DockBar 底部按钮簇（Add Project + Settings，经 toolbarFooterLeft slot 注入）
│   │   ├── AddProjectMenu.tsx    # 添加项目菜单（原 layout/）
│   │   ├── DockBarButton.tsx     # Dock 栏按钮（读 feature store）
│   │   ├── OpenIdeButton.tsx     # IDE 打开按钮
│   │   └── SplashScreen.tsx
│   ├── dock/                # Dock 面板胶水 + UI 注册表
│   │   ├── registry.ts      # title/icon/lazy component 绑定（合并 DOCK_VIEW_META）
│   │   └── wrappers/        # 每面板一文件的薄适配层（store/context → panel，独立 lazy chunk）
│   ├── utils/               # app 级工具（ComposeProviders 平铺 Provider 组合、layoutId 等）
│   └── hooks/               # app 级共享 hooks（useAppShell 薄组合器 = useAppShellData 编排 + buildAppShellValues 纯装配）
│
├── main.tsx                 # 入口文件（ReactDOM.createRoot）
├── vite-env.d.ts            # 资源模块声明
│
├── features/                # Feature 域（每个域独立状态、组件、逻辑、IPC 封装）
│   ├── agent/               # Agent 管理域
│   │   ├── api/agentApi.ts  # Agent 相关 IPC 封装（invoke）
│   │   ├── hooks/           # Agent 相关 hooks
│   │   ├── components/      # Agent 相关组件
│   │   └── types.ts         # Agent 类型定义
│   ├── browser/
│   │   └── api/browserApi.ts
│   ├── editor/              # 编辑器域（文件 Tab / split layout / FileActionsContext）
│   │   ├── components/
│   │   ├── hooks/
│   │   ├── FileActionsContext.tsx
│   │   └── types.ts
│   ├── connection/
│   │   ├── api/connectionApi.ts
│   │   ├── components/          # Remote/WSL 连接对话框（ConnectionProjectCard, RemoteDialog, WSLDialog 等）
│   │   ├── contexts/           # RemoteContext.tsx, WslContext.tsx（legacy, prefer ConnectionProjectContext）
│   │   ├── hooks/              # 连接 hooks（useRemoteAuthActions 等）
│   │   ├── store.ts
│   │   └── types.ts
│   ├── file/
│   │   ├── api/fileApi.ts
│   │   └── types.ts          # FileTransportKind, FileContent, FileNode
│   ├── git/
│   │   ├── api/gitApi.ts     # Git + 文件操作 IPC（含 GitTransportKind, FileTransportKind）
│   │   ├── components/diff/  # Diff 组件
│   │   ├── components/gitlog/
│   │   └── types.ts          # FileDiffStats, GitInfo, CommitEntry 等
│   ├── project/
│   │   ├── api/projectApi.ts
│   │   ├── hooks/               # 含 use-active-project/ 子目录（kebab-case）
│   │   ├── components/          # 含 ProjectsPanel、SectionHeader、ContextMenu 等
│   │   ├── context.tsx
│   │   ├── store.ts
│   │   └── types.ts
│   ├── session/
│   │   ├── api/sessionApi.ts
│   │   ├── hooks/
│   │   └── types.ts
│   ├── settings/
│   │   ├── api/settingsApi.ts
│   │   ├── components/
│   │   ├── hooks/
│   │   └── types.ts
│   ├── skill/
│   │   ├── api/skillApi.ts
│   │   └── types.ts
│   ├── task/
│   │   ├── api/taskApi.ts
│   │   └── types.ts
│   ├── terminal/
│   │   ├── api/terminalApi.ts
│   │   ├── components/
│   │   ├── strategies/
│   │   └── types.ts
│   └── theme/
│       └── api/themeApi.ts
│
├── layout/                  # 窗口边框 & 导航（纯骨架：不 import features/ 或 app/）
│   ├── TitleBar.tsx         # 标题栏（actions slot，由 app 注入业务按钮）
│   ├── WindowControls.tsx
│   ├── useFullscreen.ts
│   ├── DockRegistryContext.tsx  # 注册表 Context（由 app 注入，layout 只消费）
│   ├── dock-layout/         # Dock 布局系统（纯框架，useDockRegistry）
│   │   ├── index.ts
│   │   ├── DockBar.tsx      # 工具栏（buttons: ReactNode[] prop）
│   │   ├── DockLayout.tsx
│   │   ├── DockZone.tsx
│   │   └── useZoneExpandCollapse.ts  # zone 展开/收起 + 双 rAF resize（防 pin-tab 0 宽竞态，rAF 随 effect 清理取消）
│   └── index.ts             # barrel：TitleBar / WindowControls / DockLayout / DockRegistry
│
├── ui/                      # UI 基元组件（shadcn-styled）
│   ├── index.ts
│   ├── ContextMenu.tsx
│   ├── DropdownMenu.tsx
│   ├── OverlayPanel.tsx     # 覆盖层可调宽面板（Resizable.tsx 为分栏基元封装，注意区分）
│   ├── ScrollArea.tsx
│   └── ToggleGroup.tsx
│
├── shared/                  # 共享层（contexts/hooks/store/utils/types）
│   ├── contexts/            # 基础 Context（全局配置、技能、编辑器、终端插入等）
│   │   ├── index.ts
│   │   ├── AppContext.tsx
│   │   └── skill-context.tsx
│   ├── components/          # 共享组件
│   │   ├── AppToast.tsx
│   │   ├── BranchDropdownContent.tsx
│   │   └── icons/
│   ├── hooks/               # 共享 hooks（含 __tests__）
│   ├── store/               # 共享状态（域 store：projectStore / uiStateStore / appViewStore …）
│   ├── ui-scope/            # 窗口视图现场的领域层（无 React / 无 zustand）
│   │   ├── types.ts         # ProjectUiContext / UiSnapshot / BottomPanelId
│   │   ├── context.ts       # emptyContext()（「缺键 = 默认」唯一实现点）
│   │   └── scope.ts         # selectContext / selectDockLayoutState / selectBottomPanelOwner
│   ├── dock/                # Dock 纯数据 meta（无 React / 无 features）
│   │   ├── types.ts         # DockViewMeta
│   │   ├── panelMeta.ts     # DOCK_VIEW_META
│   │   └── index.ts
│   ├── types/               # 共享类型（project、session、connection、file 等，无 adapter.ts）
│   └── utils/               # 纯工具函数
│       ├── agents.ts
│       ├── codemirror.ts
│       ├── distros.ts
│       ├── fileIcons.ts
│       ├── idePresets.ts
│       ├── platform.ts
│       └── terminal.ts
│
├── styles/                  # 样式入口（Tailwind CSS v4）
│   └── tailwind.css         # @theme + @layer components
│
├── lib/                     # 库包装
├── types.ts                 # 共享 TypeScript 接口（顶层兼容导出）
│
├── testing/                 # 测试配置
│   ├── setup.ts             # Vitest 全局配置
│   └── factories.ts         # 测试数据工厂
│
└── assets/                  # 静态资源（图片）
    ├── agents/              # Agent 图标（PNG/SVG）
    ├── distros/             # Linux 发行版图标（SVG）
    ├── icons/               # 文件类型图标（SVG）
    └── ides/                # IDE 图标（SVG/PNG）
```

Tauri 后端（Rust）：
```
src-tauri/
├── src/
│   ├── main.rs              # 入口文件
│   ├── lib.rs               # Tauri 命令 & 初始化
│   └── ...                  # 后端模块
├── Cargo.toml
└── tauri.conf.json          # Tauri 配置
```

---

## 模块组织

### 布局依赖方向

```
ui/          ← layout/     (纯骨架：DockLayout、TitleBar slot)
shared/      ← features/   (各自独立业务域)
features/    ← app/        (协调层：ProjectView、app/dock/wrappers/、slot 填充)
layout/      ← app/        (app 组装骨架并填充 slot)
```

Dock 注册表三分：`shared/dock/panelMeta.ts`（store 用纯 meta）、`app/dock/registry.ts`（UI + lazy 绑定）、
`layout/DockRegistryContext`（app 注入、layout 只消费）。改名 / 搬迁历史见 git，不在本文维护。

### 组件子目录按领域/功能组织

| 目录 | 领域 | 包含内容 |
|------|------|---------|
| `layout/` | 窗口边框（纯骨架） | TitleBar、WindowControls、DockRegistryContext、useFullscreen、islands |
| `layout/dock-layout/` | Dock 布局框架 | DockBar、DockLayout、DockZone、拖拽 Hook 等 |
| `app/components/` | app 协调组件 | ProjectView、DockBarButton、OpenIdeButton、SplashScreen |
| `app/dock/` | Dock UI 注册表 + 胶水 | registry、wrappers/（每面板一文件） |
| `shared/dock/` | Dock 纯 meta | DOCK_VIEW_META（供 dockStore） |
| `ui/` | UI 基元 | ContextMenu、DropdownMenu、Resizable（分栏基元）、OverlayPanel、ScrollArea、ToggleGroup |
| `features/project/components/` | 项目管理 | 项目卡片壳层 + Git 区段 + 拖拽/菜单 Hook |
| `features/terminal/components/` | 终端视图 | React 终端组件 + 缓存/工厂/命令 API |
| `features/connection/components/` | 远程连接 | SSH/WSL 对话框 |
| `features/git/components/diff/` | Diff | 算法、语言高亮、数据加载与渲染分层 |
| `features/git/components/gitlog/` | Git 日志 | CommitGraph、CommitList、GitLogPanel |
| `features/settings/components/` | 设置 | 按面板拆分的设置 UI |

### 桶文件导出

每个组件子目录都有一个 `index.ts` 桶文件，提供整洁的导入方式：

```tsx
// ui/index.ts
export { default as ContextMenu } from "./ContextMenu";
export { default as DropdownMenu } from "./DropdownMenu";
export { ScrollArea, ScrollBar } from "./ScrollArea";
```

Feature 桶文件还会导出工具函数和缓存：

```tsx
// features/terminal/components/index.ts
export { default as TerminalView } from "./TerminalView";
export { terminalCache, terminalCacheKey } from "./terminalCache";
export { createTerminalForProject } from "./terminalFactory";
```

### 新代码应该放在哪里

| 新代码类型 | 位置 |
|-----------|------|
| 新的领域组件组 | `features/<domain>/components/` 或 `app/<domain>/components/` 或 `ui/`（UI 基元） |
| 窗口视图现场的纯逻辑（类型 / 默认值 / 投影） | `shared/ui-scope/`（**不得** import `zustand` / `react` / `shared/store/*`） |
| 新 store 容器的一个职责面 | `shared/store/ui-slices/<x>Slice.ts`（单容器 = `uiStateStore`，见「场景：窗口视图状态按项目分槽」） |
| 独立组件 | `ui/<Name>.tsx` 或 `layout/<Name>.tsx` |
| 自定义 Hook | `features/<domain>/hooks/` 或 `app/<domain>/hooks/` 或 `shared/hooks/` |
| 新的全局基础状态分发 | `shared/contexts/<domain>-context.tsx` |
| 新的领域状态分发 | `features/<domain>/contexts/` 或 `app/<domain>/<Name>Context.tsx` |
| 纯工具函数 | `shared/utils/<name>.ts` |
| IPC 封装（必需） | `features/<domain>/api/<domain>Api.ts`，每个 feature 域一个；或 `app/<domain>/api/<domain>Api.ts`（如 editor 域） |
| 共享类型 | 跨域放 `shared/types/<domain>.ts`（`index.ts` 聚合）；域内放 `features/<domain>/types.ts` |
| Feature 域入口 | `features/<domain>/` 域目录结构参考 features/agent/ |
| App 协调组件 | `app/components/<Name>.tsx` / `app/dock/`；业务域仍在 `features/<domain>/` |
| 测试配置 | `testing/setup.ts`, `testing/factories.ts` |
| 静态资源 | `assets/<category>` |

> **IPC 封装规则**：所有 `invoke` 调用必须放在 `features/<domain>/api/` 或 `app/<domain>/api/` 目录下的文件中。禁止在其他位置直接 import `@tauri-apps/api/core`。ESLint 的 `no-restricted-imports` 规则强制执行此约束。

---

## 场景：Context 与 Store 文件布局契约

### 1. Scope / Trigger

- Trigger：跨组件共享状态字段过多时，Context 容易膨胀并引入重复读取路径。
- Scope：`src/shared/contexts/`、`src/features/*/contexts/` + `src/features/*/*Context.tsx`、`src/shared/store/`、`src/features/*/store.ts`、`src/shared/hooks/`、`src/app/hooks/`。

### 2. Signatures

```text
src/shared/contexts/        横切上下文（App / Editor / TerminalInsert / Wsl / Remote / ConnectionProject）
src/features/*/contexts/    域内动作上下文（如 features/editor/FileActionsContext.tsx、
                            features/project/ProjectContext.tsx、features/connection/contexts/*）
src/shared/store/           跨域状态（projectStore / workspaceStore / editorStore / dockStore /
                            appViewStore / gitStore / connectionStore …）
src/features/*/store.ts     域内状态（如 features/file/store.ts、features/skill/store.ts）
src/shared/hooks/           跨域共享 hook（useToast / useTauriEvent / useKeyboardShortcuts …）
src/app/hooks/              应用编排 hook（useAppShell / useAppShellData / useAppStoreSync …）
```

`src/context/`、`src/contexts/`、`src/store/`、`src/hooks/` 这四个扁平目录**都已不存在**（拆为域 store，见上表）。

### 3. Contracts

1. `shared/contexts/` 只放横切的稳定上下文，避免混入领域状态快照；域内动作上下文归属该 feature
   （`features/*/contexts/` 或根级 `<X>Context.tsx`）。
2. Context 字段以副作用函数为主。
3. 共享状态字段新增时进入**对应域的 store**（跨域放 `shared/store/`，域内放 `features/*/store.ts`），
   消费者通过 selector 读取；禁止再造大一统 store。
4. `src/app/AppProviders.tsx` 只负责 Provider 组装，禁止承担业务计算。

### 4. Validation & Error Matrix

| 检查项 | 规则 | 失败信号 |
|--------|------|---------|
| 新增共享字段位置 | 写对应域 store | 在 Context 中出现同名状态快照 |
| 新增 Context 文件位置 | 横切放 `shared/contexts/`，域内放该 feature | 混放导致 import 路径混乱 |
| Provider 组合深度 | 新增前评估是否可复用现有 Provider | `AppProviders.tsx` 持续膨胀 |

### 5. Good/Base/Bad Cases

- Good：新增文件域动作时扩 `features/editor/FileActionsContext.tsx`，状态仍放 store。
- Base：新增只在单页使用的 UI 状态，保持组件本地 `useState`。
- Bad：在 `features/*/contexts/*` 新增大块状态字段并与 store 并存。

### 6. Tests Required

- 静态检查：`rg "useProjectStateContext|project-state-context"` 结果应为空。
- 类型检查 + 回归测试：收尾跑一次 `pnpm check:quick`（已含 eslint/tsc/护栏 + 改动文件相关测试）。不要再单跑 `pnpm type-check` / `pnpm test:fe`。

### 7. Wrong vs Correct

#### Wrong

```tsx
// Context 中继续承载状态快照（双数据源）
interface ProjectStateContextValue {
  tabs: ProjectTabs[];
  activeTabId: string | null;
}
```

#### Correct

```tsx
// Context 只承载动作；状态由所属域 store 读取
interface FileActionsContextValue {
  onFileSave(content: string): Promise<boolean>;
}
const projectTabs = useEditorStore((s) => s.tabs[tabKey]);
```

---

## 命名约定

| 项目 | 约定 | 示例 |
|------|------|------|
| 组件文件 | PascalCase | `TitleBar.tsx`、`AgentIcon.tsx` |
| Hook 文件 | camelCase 带 `use` 前缀 | `useToast.ts`、`useTauriEvent.ts` |
| 工具文件 | camelCase | `platform.ts`、`fileIcons.ts` |
| 桶文件 | `index.ts` 或 `index.tsx` | `layout/index.ts` |
| 资源目录 | 小写复数 | `agents/`、`distros/`、`icons/` |
| CSS 类名 | BEM-lite，kebab-case | `titlebar-left`、`app-toast--error` |

---

## 示例

- 纯布局骨架：`src/layout/` —— TitleBar/DockLayout/WindowControls 只暴露 slots，不 import features（`AppLayout` 已删除）
- app 协调层：`src/app/components/ProjectView.tsx` + `src/app/dock/wrappers/`（每面板一文件）
- Hook 模式：`src/shared/hooks/` 与 `src/app/hooks/useAppShell.ts`
- 工具模式：`src/shared/utils/platform.ts`

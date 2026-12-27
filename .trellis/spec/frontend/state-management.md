# 状态管理

> 本项目中的状态管理方式。

---

## 概述

本项目使用 **React 内置状态** 与 **Context API**。跨领域共享状态放在 **Zustand 域 store**（`src/shared/store/` + feature `store.ts`），覆盖项目列表、激活项目/单元、编辑器 tab、文件视图、worktree、WSL/Remote 条目与认证状态。

状态协调已从 `App.tsx` 下沉到 `src/app/hooks/`：`useAppShell`（= `useAppGlobalEffects` + `useAppShellData` + `buildAppShellValues`）负责组装 Action Context 与连接领域 Hook，`useAppStoreSync` 只回写视图状态与动作引用。`App.tsx` 仅做装配。

---

## 状态分类

### 1. 应用级编排入口 `useAppShell`

跨领域状态由 `useAppShell`（`src/app/hooks/useAppShell.ts`）分层编排，**没有任何单一 app store**：

```tsx
// src/app/hooks/useAppShell.ts
export function useAppShell() {
  useAppGlobalEffects();                     // 应用级副作用（paste 监听 / quick-open 跟踪 / 滚动条自动隐藏）
  const data = useAppShellData();            // 领域 Hook 编排（useLocalProjects / useWorkspaceState / useFileView / useKeyboardShortcuts …）
  const values = buildAppShellValues(data);  // context value 装配（纯函数，可单测）
  return { initializing: data.initializing, appProvidersProps: values.appProvidersProps, ... };
}
```

- 状态按域落在 `src/shared/store/`（`projectStore` / `workspaceStore` / `editorStore` / `dockStore` /
  `appViewStore` / `gitStore` / `connectionStore` …）与 feature store（如 `@/features/file/store`）。
  消费者按域直导对应 store，禁止再造「大容器 hook」或统一聚合层。
- `App.tsx` 只做装配（`<AppProviders>` + `<AppShell/>`），零布局/面板编排；壳层骨架在
  `src/app/shell/` + `src/app/panels/`（registry 单一事实源）。
- 把「视图状态 + 动作引用」写回 `projectStore` 的那一段是 `useAppStoreSync`
  （`src/app/hooks/useAppStoreSync.ts`）：它同步 `isTerminalView` / `selectProject` / `openIde` /
  `setProjectIde`，**不再镜像 project/file 状态字段**（镜像 = 第二份表示）。

> **注意**：`useWslProjects` / `useRemoteProjects` 已废弃，统一入口请使用 `useConnectionProjects`（见 `features/project/hooks/`）。

#### 组合根在 Provider **之外**：`App.tsx` 里装配的 hook 不得依赖 Context

`App.tsx` 是「先算 header、后渲染 `<AppProviders>`」的形状 —— 在函数体里调用的 hook
**运行在 Provider 树之上**，任何 `useAppContext()` / `useEditorContext()` 都会在首帧抛错
（整棵应用进 ErrorBoundary）。所以组合根只允许装配两类东西：

| 允许 | 例子 |
| --- | --- |
| 域 store（直接导入） | `useProjectStore` / `useDockStore` |
| 从 `useAppShell` 取到的**值**（含回调）当参数注入 | `useDockBarOpenTab({ agents, onAgentClick })` |

命令式提示走 store 侧 `notify()`（`shared/store/notificationStore.ts`，`showToast` 与它同一映射），
**不要**为此抓 `useAppContext`。事故形态（2026-11-03 `11-03-dock-placement` P0→P2）：
`useDockBarMove` 在组合根用 `useAppContext()` 取 `showToast`，`tsc` 与单测（包了 Provider）全绿，
真机首帧崩 —— 该类缺陷**只能靠「不包 Provider 渲染」的用例**拦住，见
`app/hooks/__tests__/useDockBarMove.test.ts` 顶部的注释与写法；新增组合根 hook 必须照抄该用例形态。

### 2. Context 分发层

用于消除 prop drilling，按职责拆分为细粒度 Context：

| Context | 作用范围 | 典型消费者 |
|--------|---------|-----------|
| `AppContext` | 全局配置、agents、toast | `ProjectsPanel`、`ProjectView` |
| `ProjectActionsContext` | 项目与 worktree 副作用动作（含 local/WSL/Remote） | `ProjectsPanel`、`ProjectView` |
| `FileActionsContext` | 文件树加载、文件保存与 Tab 操作动作（`@/features/editor/FileActionsContext`） | `FilesPanel`、`FileViewer` |
| `WslContext` (legacy) | WSL 项目状态 + 操作（deprecated，使用 ProjectActionsContext） | `ProjectsPanel`、`ProjectView` |
| `RemoteContext` (legacy) | SSH 项目状态 + 操作（deprecated，使用 ProjectActionsContext） | `ProjectsPanel`、`ProjectView` |
| `EditorContext` | 终端 tabs 与 agent bar | `ProjectView` |

> Context 只放**动作**与稳定基础数据（`shared/contexts/` 为横切，feature 自带 `contexts/` 或
> `<X>Context.tsx`）。领域**状态**一律进 store —— 曾经的 `SkillContext` 已迁到 feature store
> （`@/features/skill/store` 的 `useSkillStore`），`ProjectStateContext` 已删除。

#### config 所有权唯一化（L0–L4，2026-11）

**事故**：`ViewSkillDialog`（`open=false` 也挂载）曾误调 `useAppConfig()`，成为第二个 config
owner —— mount 时把 `data-theme` 重置为 `DEFAULT_CONFIG.theme`（dark），异步 `load_config`
完成再改回用户主题（light）⇒ 整窗主题翻转，叠加卡片/按钮的 `transition-colors` 表现为
「进入 Skills 闪一下黑/灰」。当时 owner 从 `@/features/settings` barrel 导出，看起来与普通
feature hook 无异，任何组件都能再造一个 owner。

**第一性原理**：① React 组件生命周期 ≠ 应用生命周期（hook 每实例一份）；② CSS 与 TS 是同一份
config 的两个读者，投影者必须恰好一个；③ 「只挂一次」的注释不是接口，非法状态必须不可表达。

| 层 | 契约 | 落点 |
| --- | --- | --- |
| L0 | 唯一 owner `useAppConfigOwner()`，**不进任何 barrel**，唯一调用点 `useAppShellData`；`AppConfig` → DOM/终端/agent 主题的写入全部集中到唯一投影点；领域纯逻辑（解析/合并）在 feature 的公开面 `api/` | `src/app/hooks/useAppConfigOwner.ts`、`src/app/hooks/useConfigProjection.ts`、`src/app/bootstrap/configProjection.ts`、`src/features/settings/api/` |
| L1 | 机器判据：`check_config_owner_singleton` 钉死 owner 调用点 == 1、`data-theme` 只在投影模块写（`setAttribute` 与 `dataset.theme =` 两种写法都算）、settings barrel 不漏出 owner、hook 型全局 owner 接线点唯一；`expectNoGlobalSideEffectsOnMount` 提供挂载不变性断言 | `tools/guards/checks/`、`src/testing/mountInvariance.ts` |
| L2 | 所有「恰好一次」owner 收进一张声明式清单，安装入口只有 `bootstrap()`；`GlobalOwner` 是判别联合（`preRender` 必带 `start`），`reactHook` 形态的实现由 `Record<ReactHookOwnerId, …>` 适配器表接线 —— 清单增删漏改由 tsc 判 | `src/app/bootstrap/globalOwners.ts`、`src/app/hooks/useAppGlobalEffects.ts` |
| L3 | 主题首帧前注入：`themeHint` 同步缓存（localStorage）在 `createRoot().render()` 之前应用；`hydrated` 门控让投影不覆盖首帧 hint，splash 覆盖加载窗口（`load_config` 悬挂有 3s 兜底） | `src/app/bootstrap/themeHint.ts`、`configProjection.applyThemeHintBeforeRender` |
| L4 | 读侧 `AppContextValue.config: Readonly<AppConfig>` + `useConfig(selector)`（浅只读：嵌套对象仍可写，写侧只有 `saveConfig`）；写侧仍只有 `saveConfig` 一个 action | `src/shared/contexts/AppContext.tsx` |

**投影必须原子**：一次主题 = `data-theme` + 自定义主题的 CSS 变量表，两半必须同时生效。
`projectTheme()` 只接受三种结果 —— 内置主题写属性、自定义主题变量就绪时写属性 + 应用变量、
**变量未就绪时什么都不写**（返回 `false`，DOM 与 `themeHint` 都保留上一帧）。因此 owner 必须在
**提交新主题之前**把变量解析完（`resolveCustomThemeVars`），`setThemeVars` 与 `setConfig` 同一 tick。
把半套主题写进 `themeHint` 等于把「首帧错色」搬到下一次冷启动。

**下游扇出同样要断言**：投影除 DOM 还驱动两个看不见的下游 —— 终端主题
（`scheduleTerminalThemeRefresh` → `updateAllTerminalThemes`）与 agent 主题
（`syncAgentThemeForKnownProjects` → IPC 扇出）。它们是「mock 了但没人断言」最容易漏的地方：
`vi.mock(...)` 只让依赖不说话，不构成覆盖。判据：每个下游至少一条正例 + 一条负例
（「未投影时下游不被惊动」），改动删掉调用必须变红（变异验证）。

**组件规则**：业务组件只读 `useAppContext()` / `useConfig()`，**不得**调用 `useAppConfigOwner()`；
挂载组件必须是对全局状态观测纯的（不写 `document`、不发 `load_config`）。新增 `preRender` owner
只需在 `GLOBAL_OWNERS` 增一行，`reactHook` owner 需「清单一行 + 适配器一行」（漏改由 tsc 报错）。
回归用例：`ViewSkillDialog.test.tsx`、`LibraryPanel.test.tsx`（mount-invariance）、
`useAppConfigOwner.test.ts`（hydrated / 兜底超时 / 投影原子性）、
`configProjection.test.ts`（含终端 / agent 两个下游扇出）/ `themeHint.test.ts` / `globalOwners.test.ts`。

### 3. 组件本地状态

仅与当前组件 UI 行为相关的状态保留在组件内部：

```tsx
const [showAddMenu, setShowAddMenu] = useState(false);
const [dialog, setDialog] = useState<DialogState | null>(null);
```

### 4. Zustand 域 store

用于跨域状态读写和全局事件回调读取最新状态。**没有单一 app store** —— 按域直导对应 store：

```tsx
// 命令式读取（事件回调 / 命令式分支）：按需取那一个域，不是一个"全量快照"
useProjectStore.getState().selectProject(projectId);
// 渲染路径：用 selector 订阅
const appView = useAppViewStore((s) => s.appView);
```

#### 宽切片订阅的降噪（内容型高频写入）

订阅整个 `s.tabs` 会让「与订阅者无关的字段变化」也触发重算：编辑器内容回写（每 300ms 或每键）
会替换 tab 对象，侧边栏会话列表与编辑器分组布局随之重渲。

两条判据：

1. **selector 只取身份 / 原始值投影**：`selectActiveSessionRefsKey` 产出字符串键（JSON 编码的
   `[workspaceKey, kind, sessionId]`），hook 内再 `useMemo` 还原 —— 元素是新建对象时浅比较无效，
   必须换成原始值（`useActiveSessionRefs.ts`）；
2. **数组型派生用 `useShallow` 逐元素比较原始值**（`useEditorGroupLayout.ts` 的 `tabIds`），
   布局自愈函数只接收 id 集合，不接收 tab 对象。

回归：`useActiveSessionRefs.test.ts`（内容变化 ⇒ 同一引用、零重渲）、
`editorGroupLayoutStability.test.ts`（内容变化 ⇒ layout 引用不变；增删 tab ⇒ 变化）。

### 5. 基于 Ref 的可变状态

用于计时器、DOM 句柄等无需触发重渲染的数据：

```tsx
const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
```

### 6. 模块级缓存

终端实例在模块作用域缓存，跨 unmount/remount 保持会话：

```tsx
export const terminalCache = new Map<string, Terminal>();
```

### 7. 持久化状态

通过 Tauri IPC（经 API wrapper）写入本地文件：

```tsx
import { saveConfig } from "@/features/settings/api/settingsApi";
import { saveSession } from "@/features/session/api/sessionApi";

await saveConfig(config);
await saveSession(session);
```

### 场景：Tasks Provider 偏好与 CLI 能力快照

#### 1. Scope / Trigger

Settings 与 Tasks 共同消费 GitHub PR 来源开关和 `gh` / `glab` CLI 可用性。它们必须共享同一
**机器级**偏好与同一探测判据；否则设置页显示「已启用」而 Tasks 仍关闭，或不可用的 CLI 被误报
为已连接。

#### 2. Signatures

```ts
const PROVIDER_STORAGE_KEY = 'neeko.work-items.githubProvider';

type GithubCliProbe =
  | { status: 'ready'; reason: null }
  | { status: 'blocked'; reason: string };

function probeGithubCli(): Promise<GithubCliProbe>;
function probeGlabCli(): Promise<GlabProbe>;
function useGithubProviderPreference(): {
  enabled: boolean;
  setEnabled(enabled: boolean): void;
};

// 三个外部 provider 共用的读路径骨架（去重 / 分槽 / 失败保留 / loading 派生）
function useProviderFeed<T>(config: {
  slot: string | null;
  ready: boolean;
  visible: boolean;
  fetch: () => Promise<T[]>;
  fallbackError: string;
  describeError: (err: unknown, fallback: string) => string;
}): { items: T[]; loading: boolean; error: string | null; refresh: () => void };
```

`probeGithubCli` / `probeGlabCli` 位于 Git feature 的 `api/` 边界，只复用
`is_gh_installed_command` / `is_gh_authenticated_command` / `is_glab_*_command`，**不调用**
`list_prs_command`。跨 feature 消费经 `features/git` 门面。

#### 3. Contracts

- **Integrations 是机器/账户级页面，与项目无关**。`useIntegrations` 挂载即探测全部 provider，
  不读 `projectStore`，不因 active project 变化而改变内容。
- GitHub 偏好只存 `true` / `false`，默认 `false`；存储不可用时读回 `false`、写入静默失败。
- `useGithubProviderPreference` 用 `useSyncExternalStore`：当前窗口的写入通知订阅者，跨窗口响应
  `storage` 事件；不得在 Settings 或 Tasks 各自复制 key 和 localStorage 读写。
- `gh` / `glab` 探测失败、未安装或未登录均为 `blocked`，必须带可见原因；探测中的 UI 不允许启用开关。
- **`glab` 的机器级探测不下发工作目录**（`GlabCli::machine`）。传空路径会让执行层真的
  `current_dir("")`，Local 直接 `ENOENT` —— 那会让「本机装了 glab」永远显示成「没装」。
- **读路径只有一份骨架**：三个 provider 的去重判据（上一次已发出的请求）、按槽位分桶、
  失败保留同槽旧列表、`loading` / `error` 的派生全部住在 `useProviderFeed`。新增 provider
  只声明配置（槽位 + 就绪条件 + fetch），不改骨架。
- **槽位是身份**：GitHub / GitLab 用 `WorkspaceSession#key`（换 worktree 必须换列表），
  Linear 用账户常量（issue 与仓库无关，换 worktree 不该换列表）。
- **错误与不可用是两条通道**：读失败 → 可重试横幅；不可用（未装 CLI / 未连接）→ 无按钮提示。
  合成一条会让用户对着「glab 未安装」反复点 Retry。
- **GitHub 的不可用原因只有一个展示位**（面板头部与勾选框并排），不进通用提示条，避免同屏重复。

#### 4. Validation & Error Matrix

| 条件 | UI / 行为 |
| --- | --- |
| Integrations 页 | 与 active project 无关：永远探测，永远显示本机/本账户状态 |
| `gh` checking | 显示 checking 文案，开关 disabled |
| `gh` blocked | 面板头部显示具体原因，开关 disabled，不发 PR 列表请求 |
| `gh` ready | 允许切换 GitHub PR 偏好，Tasks 使用同一快照 |
| 无 active project（Tasks 面板） | GitHub / GitLab 显示 `No active project`，不探测、不请求；Linear 照常 |
| `git_provider !== 'GitLab'` | GitLab 段不发请求，提示「当前 workspace 不是 GitLab 仓库」 |
| `glab` blocked | 不发请求，提示条显示安装/登录指引（无重试按钮） |
| Linear 未配置 | 不发列表请求，提示条显示「去 Settings → Integrations 添加 API Key」 |

#### 5. Good / Base / Bad Cases

- Good：Settings 切换开关后，已挂载的 Tasks 订阅者立即看到相同值。
- Base：默认没有偏好时 Local 仍可用，GitHub 来源关闭；没有项目时 Linear 仍可刷新。
- Bad：Settings 自己声明另一个 `githubProvider` key；直接调用 `listPrs` 作为「连接检测」；
  或让 `useTaskFeed.refresh` 在 `projectId === null` 时把账户级的 Linear 一并跳过。

#### 6. Tests Required

- 组件测试覆盖 Local 卡片、GitHub/GitLab checking/blocked/ready、可见 blocked 原因、
  不读 active project、Linear token 提交后清空。
- 偏好测试断言 key、默认关闭、读写异常回退，以及订阅者在本窗口写入后更新。
- `useGithubPrs` / `useGitlabMrs` 回归测试断言：不可用时不发 `listPrs`；同一 Workspace
  重复渲染只拉一次；失败保留同槽旧列表。
- `useProviderErrors` 断言：只显示第一条错误、重试一次重拉全部、`refresh` 身份稳定。
- `providerStatusOf` 断言：`undefined` / 未知 `kind` 不抛错，落到兜底原因。

#### 7. Wrong vs Correct

```tsx
// Wrong：设置页复制一份开关和 key
const [enabled, setEnabled] = useState(localStorage.getItem('githubProvider') === 'true');

// Correct：Settings 与 Tasks 都消费唯一共享快照
const { enabled, setEnabled } = useGithubProviderPreference();
```

```tsx
// Wrong：每个 provider 各写一遍去重 / 分槽 / 失败保留
const lastRequest = useRef(null);
const [fetched, setFetched] = useState(null);
// …40 行与另一个 provider 逐行相同的 effect

// Correct：骨架共用，hook 只声明配置
const feed = useProviderFeed({ slot: session?.key ?? null, ready, visible, fetch, … });
```

### 场景：机器级呈现偏好（共享原语 + `useSyncExternalStore`，2026-12-22）

「Tasks 铺满中心区」这类**机器级 UI 偏好**（不进 SQLite、不过 IPC、不同步给别的窗口）
有四层固定形状，**四层都是共享原语**，新增一个偏好只写一行：

```
shared/utils/preferenceStorage.ts      PreferenceStorage + localStorageOrNull()（全仓唯一入口）
shared/utils/booleanPreference.ts      createBooleanPreference(key) → { storageKey, read, write }
shared/hooks/useBooleanPreference.ts   createBooleanPreferenceHook(preference) → () => { value, setValue }
<domain>/…Preference.ts                 createBooleanPreference(KEY) + 对外字段名（一行）
```

**判据（每条都对应一个已踩过的坑）**：

| 判据 | 反面 |
| --- | --- |
| 解析只认精确字面量（如 `'true'`） | `'1'` / `'TRUE'` / `JSON.parse` 兜底 ⇒ 垃圾值被当成开启 |
| 读失败 / storage 不可用回落**安全默认值** | 隐私模式下 `window.localStorage` **取属性本身就抛**，不是返回 `null` |
| 写失败**静默** | 一次偏好没存上不该让交互报错 |
| **setter 先更新内存快照，再尽力写 storage，最后通知订阅者** | 只通知不更新快照 ⇒ storage 被禁时按钮可见但点了没反应 |
| `useSyncExternalStore` 的快照是**原始值** | 返回对象字面量 ⇒ 每帧判不等 ⇒ 无限重渲 |
| 跨窗口靠 `storage` 事件（key 匹配或 `null`） | 只在组件内 `useState` ⇒ 另一个窗口改了这边不动 |
| 状态在**工厂闭包**里，每偏好一份 | 写成模块级变量 ⇒ 两个偏好共用一份快照，切一个另一个跟着变 |

反例（**不要用**）：Zustand `persist` 的默认 `createJSONStorage` 不包 `setItem` 的 try/catch，
而 `set()` 会同步调用 `setItem` —— 隐私模式下点一下开关就把异常抛到事件处理器里。
要用 persist 必须先包一层 `PersistStorage`。

**订阅生命周期**：最后一个订阅者离开时把内存快照清成 `undefined`，否则下一个挂载的组件
会读到上一个会话的陈旧值（测试之间也会互相污染）。

**非布尔偏好**（如 `viewPreference` 的 `'board' | 'list'`）套不进布尔工厂：它保留自己的
`read`/`write`，但必须复用 `PreferenceStorage` 与 `localStorageOrNull` —— 接口与 storage
访问只有一份，容错判据可以有两份。

**测试分层**：通用行为（严格解析 / 容错 / 同窗口共享 / 跨窗口 / 快照生命周期）只在
`booleanPreference.test.ts` + `useBooleanPreference.test.ts` 里测一遍；每个具体偏好只钉
**本域专有事实**（storage key 与默认值）—— key 变了会让用户偏好静默重置，值得单独钉。

### 8. 中心视图路由（单一数据源 `appViewStore`）
中心区域（`app/components/AppCenter.tsx`）只读 `useAppViewStore.appView` 决定渲染：

- `settings`：条件渲染（切走即卸载）
- `library`：**启动即常驻**（hidden 切换，见 `AppCenter`）——首进不经过 `React.lazy` 挂载间隙，
  避免与 `enterCenterView` 的左栏折叠重排叠加出一帧空绘制（闪黑）；再次激活后台刷新
- `normal`：`ProjectView`（常驻）

**常驻挂载 ≠ 可见**（2026-11）：常驻方案把子树的 mount 副作用从「用户真的打开它」提前到
**应用启动**，从不使用该子树的用户白付 IPC。故「可能隐藏但常驻」的子树必须包在
`VisibilityScope`（`src/shared/contexts/VisibilityScope.tsx`）里，子树自己用 `useVisible()` 门控
拉取：

- `LibraryPanel`：每次变为可见时刷新 prompts（替代原先 `AppCenter` 的激活刷新 —— 同一语义，
  只有一个机制）；
- `SkillContent`：首次可见才拉取 skills / tagGroups（`useRef` once，避免每次激活重拉）。

无 Provider 时 `useVisible()` 恒为 `true`，故 dock 面板 / 单测的独立挂载行为不变。

**写入方（禁止绕过）**：

- `settings`：`useToolbarFooterProps`（工具栏） / `SettingsView`（关闭）
- `library`：`openLibraryAt`（`src/features/library/store/libraryNavigation.ts`，唯一入口；先置选择态再开 tab，免 deferred 定时器）
- `normal`：上述视图退出后的兜底

注意：`dockStore` 持久化、`appViewStore` **不**用 zustand `persist`。中心页（`appView`）与
编辑器 tab / 布局由 `neeko.open-pages.v1`（localStorage）单独持久化，写入者是
`useOpenPagesPersistence`，启动时由 `useOpenPagesRestore` 一次性恢复 —— 两者的职责边界见
`state-management.md`「重启恢复：open pages 快照」。中心视图入口与左栏互斥：打开 Library
即收起左栏（含 Projects）、关闭即恢复原展开态（`enterCenterView` / `exitCenterView`，transient
不持久化）。禁止在 App.tsx / 业务组件里直接用 `dockStore.zones.*.activeView` 判断中心视图
（Library 在 `dockStore` 里只是一个 `host:'none'` 的**图标落位**，进不进 zone 由声明表决定）。

### 9. Dock 面板 toggle/activate 框架契约（`dockStore.toggleView`）

**落位（placement）是唯一真源**：`placements[ViewKey] = { slot, order, onBar }`，工具栏与 zone
都是它的派生投影 —— `zones[].panels` 与 `barItems[]` 已删除，所以「图标在 A 侧、面板开在 B 侧」
不可表示。槽位维度（`slot`/`order`/`onBar`）只经 `moveView` / `setViewOnBar` 修改，能力校验
（`movable`）在 store 的 action 层。

所有面板切换（dock 栏按钮、快捷键）统一走此契约，禁止各面板自研开关语义：

- **toggle-off 仅当该视图当前可见**：它所在槽的前台就是它且已展开 → 收起；其余一律按**激活**处理
> （切到该视图并展开其所在槽）。
- **从 tab 视图退出时的本次点击强制激活**：tab 覆盖期间 zone 可见态是过期/被收起的，
> 此时若走 toggle 会反直觉地关掉用户刚点的面板（如 Library 中点 Projects 反而收起列表）。
- 快捷键（`toggleDockProjects` 等）复用同一入口，自动获得该语义，无需分支处理。

**三个视图族由 `activation.kind` 显式分支**（不再靠一个 `openAs` 字符串推断）：

| `activation.kind` | 族 | 点击落地 |
| --- | --- | --- |
| `toggleZone` | 单例面板 / 槽位 tab 宿主 | `dockStore.toggleView`（上一条契约） |
| `appView` | 中心全宽视图（Library） | `dockStore.toggleView` → `appViewStore`（与左栏互斥） |
| `openTab` | 种类级入口（`tabKind:agent-chat` / `tabKind:terminal`） | **app 层** `useDockBarOpenTab`（`useDockBarButtons` 注入给按钮） |

**槽位宿主不上工具栏**（D10）：`host: 'tabHost'` 的视图 `onBar` 恒为 false —— `sanitize`
强制、`setViewOnBar` 对它是 no-op。工具栏那一列只放功能入口；宿主的可达性由「新建/接回/
移动都会 `activateView`」+「内容到达即前置自动展开」（`useDockTabHostReveal`，见 Contract 9）
承担。配套限制：**只有带功能入口的种类（`canDockTabKind`）允许停靠**，否则会造出「藏进侧区、
再也点不到」的 tab。

`openTab` **刻意不进 store**：store 不持有 tab 空间，在那里做「找已有 / 新建 / 移动」会把顺序知识
散到两个模块 —— 所以 `toggleView` 对该分支直接 `return`。落地语义两条：已有该 kind 的 tab 就
**激活**（在停靠宿主里同时展开宿主），否则新建并**停靠到图标当前所在的槽**（`placements` 读，
`meta.defaultSlot` 只是兜底 —— 禁止再造一条 `kind → slot` 策略）。无项目 / 拿不到 agent 必须提示，
静默 no-op 不可接受（`DockBarButton` 只调用注入的 handler，不 import 任何 feature 域）。

**种类入口的选中态只看「本栏」**（`selectSlotFrontTabKind` / `useSlotFrontTabKind`）：
图标亮 ⟺ **图标所在槽**的 tab 宿主可见（`slotVisibleView(slot)` 是宿主）**且**它的前台 tab
（`selectDockedActiveTab`）正是该种类。中心区的前台 tab **不参与** —— 中间的 chat / terminal 不是
「这一栏被打开」，把它算进来会让图标在右栏收起时也常亮（回归 2026-11：中间开 Terminal，右栏
Terminal 图标被点亮，用户无法从图标判断右栏到底是开还是关）。

这条判据的每个事实只有一个派生点：`shared/dock/placement.slotVisibleView`（**本槽**在显示
谁）与 `shared/store/editorTabSelectors.selectDockedActiveTab`（该宿主前台是哪条 tab，含存活
口径）。`useDockBarOpenTab` 的 toggle-off 与 `DockTabHost.isActivePane` 用的是同一对函数 ——
分叉的表现是「图标亮着但点一下不收起」/「图标说隐藏、webview 说显示」。

两个口径不得混用：**槽内**问题（这一栏在显示谁）用 `slotVisibleView`，**跨槽**问题（它是否出现
在屏幕上）用 `isViewVisible`。用错不会报错，只会在「另一个槽的前台指向本槽」这类异常快照下
待机出错。

高亮与点击不是等价关系：`dockEntryScope: 'slot'`（terminal）因为 `findTabInSlot` 同样前台优先，
高亮时点一下 = 收起；`'anywhere'`（agent-chat）点击是「回到我正在用的那条」，可能落在中心区。

---

### 10. memo 指纹必须覆盖全部可视字段（2026-12-17）

文件树行用 `React.memo` + `computeSubtreeFingerprint` 浅比较（`shared/utils/fileTree.ts`）。
**指纹是渲染的判据**：字段写进了 node 但没进指纹，行就**永远不会因它重渲染** ——
而且没有任何报错，数据层断言（`node.external.downloading === true`）照样绿。

事故（`12-17-external-libraries-tree`）：下载源码时 `downloading` 已写进 node，
但 `extKey` 漏了它 ⇒ spinner 永不出现 ⇒ 用户「点了下载没反应」。同批漏掉的还有
`downloadSources` / `downloadHint` / `expandable`。

| 层 | 断言 | 能否拦住此缺陷 |
| --- | --- | --- |
| hook 测试（node 上有值） | `rows[].node.external.downloading === true` | ✗（数据对了，渲染没动） |
| 组件测试（手喂 props） | 传 `downloading: true` 断言 spinner | ✗（绕过了指纹比较） |
| **指纹测试** | 改一个字段 ⇒ 指纹必须变化 | ✓ |

判据：`FileTreeViewNode.external`（及任何进视图的侧车字段）新增**可视**字段时，
`computeSubtreeFingerprint` 必须同步；`fileTree.test.ts` 的
「外部徽标的每个展示字段都参与指纹」逐字段钉住。

### 12. 「状态带输入键」的样板只写一次（2026-12-17）

「键不匹配即视为空」这个契约在 `useExternalTreeExpansion` 里出现过 **5 次逐字复制**
（展开态 / 子项 / 加载态 / 选择态 / 懒加载元数据），每份都是
`{key, value}` 包装 + 判键 + 写入时绑定当前键。现已收敛为 `useScopedState`。

| 判据 | 契约 |
| --- | --- |
| 读 | `state.key === key ? state.value : empty` —— 陈旧数据**不可表示**（不是靠 effect 抢时序） |
| 写 | 写入永远落在**当前键**的槽位；键不匹配时从 `empty` 起算 |
| `empty` | 必须是**稳定引用**（模块级常量），内联 `new Map()` 会每帧产出新对象，击穿下游 memo |
| 单槽 | 只持一个槽：切到 B 写过之后 A 的旧值被覆盖。跨键记忆是另一个需求（`Map<key,T>` + 淘汰），YAGNI |

护栏：`useScopedState.test.ts`（首帧即空 / 换键立刻读空 / 换键写入不带旧值 / 原引用不通知）。

**为什么不做成 effect 复位**：`setState(empty)` 发生在提交之后 ⇒ 新输入的首帧仍渲染旧数据
（用户可见「切项目后 External Libraries 还是旧的」）。键派生把窗口期消掉。

### 11. 虚拟列表 `estimateSize` 是布局契约（2026-12-17）

`VirtualList` 的 `estimateSize` **不是**"随便给个近似值"——它决定首次布局时每行的
`translateY`。行实际高度与它不符时，在 `measureElement` 修正之前所有行按错误间距堆叠
（症状：文字两两重叠）。

事故（`12-17-external-libraries-tree`）：文件树 `estimateSize` 写死 `20`，而行高是
`text-[var(--font-size)] + leading-normal + py-0.5`（默认 22px，字号调大更多）。
用户把界面字号调大后，External Libraries 展开即重叠。

| 判据 | 契约 |
| --- | --- |
| 高度来源 | 高度由 CSS 变量决定时，估计值必须**同源派生**，不能写死 |
| 唯一定义处 | 行 CSS 与 `estimateSize` 引用**同一份常量**（`features/file/utils/fileTreeRowHeight.ts`） |
| 行高确定性 | 行用 `height`（确定值）而非 `py`（内容撑开）——估计值才能等于实际值 |
| 字号取值 | 从 config 读（`useConfig`），**不用** `getComputedStyle`（渲染期强制布局 + 不触发重渲染） |
| 同类行一致 | 内联输入行（新建/重命名）替换普通行时高度必须相同 |

护栏：`fileTreeRowHeight.test.ts`（字号变大 ⇒ 估计值必须变大；「仍返回 20」即重叠回归）。

### 13. 重启恢复：open pages 快照（2026-12-25）

「重启后回到上次的页面」不是把 `editorStore` 挂上 zustand `persist` 就完事 —— tab 里有
内容型字段（文件正文 / 聊天消息 / 终端输出 / composer 草稿 / 队列 prompt），整体序列化既会
撑爆存储，也会把运行期事实变成第二份真相。

**契约**：快照只保存**页面结构**，恢复时逐项向各自的权威源重新求证。

| 事实 | 快照里有什么 | 恢复时从哪来 |
| --- | --- | --- |
| 中心页 | `appView` 字符串 | 走既有写入方（`toggleView` / `setAppView`），不直接改 store |
| 文件 tab | 路径 + 展示元数据 | `readFileContent` 重新读盘；读不到就跳过 |
| 终端 / Agent Chat | `sessionId` **引用** | live session 快照按 id + kind + 单元反查，再交 `recreateSessionTab` |
| 其余（Browser / Diff / 会话正文 / PR / 团队） | 地址 | 组件挂载后自己拉（红线 4） |
| 布局 | 五个 surface 的 id 数组 + 比例 | `editorStore.restoreLayout`（单次 `set`，只接受存活 id） |

**四条不变量**：

1. **身份只用 `WorkspaceSession`**：快照存 `{projectId, worktreePath}` 分量，恢复经
   `WorkspaceSession.of` 重建；不从 `WorkspaceKey` 字符串拆装（红线 12）。
2. **`editorLayout` 仍是唯一权威**：快照只是它的 DTO，写入只有 `restoreLayout` 一个 mutator。
3. **恢复失败逐项隔离**：单个文件 / 会话 / 空间失败只丢那一条，不影响其它 tab，也**不参与
   splash 门控**（`restored` 只决定何时开始写快照）。
4. **恢复完成前不写盘**：启动期 store 是空的，早订阅会用空快照覆盖用户上次的页面。

**为什么不持久化 `lastTabActivation`**：它只服务「当前输入落在哪个 tab」的仲裁，缺失时会
回落到 `selectActiveTabId`（布局派生的前台）—— 恢复后的前台本就来自布局，两者等价。

**为什么不把页面快照塞进 `sessions.json`**：那里是后端拥有的项目 / worktree 事实；让 Rust
解析前端 tab 联合类型会把两端的演进绑死。页面快照留在 WebView 的 localStorage，与 dock 布局
（`uiStateStore`）同一层级。

**为什么「项目列表还没加载」时不能带超时地继续**：那时 `projectsById` 为空，所有空间都会被
当成「项目已删」跳过，随后写盘会把一份**没有 tab 的快照**覆盖掉用户的好记录。所以恢复
**等待**项目列表（`projectsCount > 0`）而不是超时放行；代价是「用户真的一个项目都没有」时
恢复不启动 —— 那种状态下本就没有页面可恢复，且一旦有项目会自愈。

**落点**：`shared/utils/openPagesSnapshot.ts`（DTO / 校验 / storage）、
`app/hooks/useOpenPagesRestore.ts` + `app/hooks/open-pages/`（恢复编排）、
`app/hooks/useOpenPagesPersistence.ts`（防抖写入）。

**测试**：`openPagesSnapshot.test.ts`（字段裁剪 / 损坏输入 / 上限）、
`editorStore.restoreLayout.test.ts`（布局过滤与自愈）、`useOpenPagesRestore.test.ts`
（逐项降级 / id 映射 / 等待时序）、`useOpenPagesPersistence.test.ts`（防抖 / 去重 / 失败静默）。

## 何时使用全局状态

本项目的全局状态是**按域拆分的 Zustand store**（`src/shared/store/` + feature store）
**加** Context 分发层（只放动作与稳定基础数据）。没有单一 app store：

| 归属 | store | 典型字段 |
| --- | --- | --- |
| 项目 | `projectStore` | `projects` / `activeProjectId` / `activeProject` / `statuses` / `git_info` 投影 |
| Workspace激活态 | `workspaceStore` | `byProject[projectId].activePath / activeBranch / opened` |
| 编辑器 tab | `editorStore` | `tabs[tabKey]`（Tab 注册表） / `editorLayout`（唯一权威：顺序 + 前台） / `navigateGoal` |
| 文件视图 | `@/features/file/store` | `dirs` / `loadStates` / `activeFilePath` |
| 视图路由 | `appViewStore` | `appView` |

> 术语：`workspaceStore` 存的是**当前 `Workspace` 的激活态**（`Workspace` = Project 下的能力容器，
> 承载 IDE/Agent/editor/debug/LSP/terminal）。领域分层定义见
> [`docs/domain-model.md`](../../../docs/domain-model.md)（唯一定义处，本文不复述）。
| Dock | `dockStore` | 面板开合 / 宽度 |
| Git 元数据 | `gitStore` | `aheadBehind`（键 = `WorkspaceKey`） |

适合放入应用级状态的场景：

1. 多个区域需要读写同一份数据。
2. 存在跨领域联动，例如切换 WSL 项目时清理本地激活态。
3. 状态需要持久化到后端。

适合放入组件本地状态的场景：

1. 仅当前组件使用。
2. 状态只影响局部交互，不参与跨领域协调。

---

## 服务端状态

没有 HTTP API，所有后端状态通过 Tauri IPC（经 API wrapper）获取。

### 加载模式

```tsx
import { loadSession } from "@/features/session/api/sessionApi";

useEffect(() => {
  (async () => {
    try {
      const saved = await loadSession();
      // 校验并设置状态
    } catch (e) {
      console.error("[App] Failed to load session:", e);
    }
  })();
}, []);
```

### 保存模式

```tsx
import { saveSession } from "@/features/session/api/sessionApi";

const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

const debouncedSave = useCallback(() => {
  if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  saveTimerRef.current = setTimeout(async () => {
    await saveSession(buildSessionData());
  }, 500);
}, []);
```

---

## 架构图

```
┌────────────────────────────────────────────────┐
│ App.tsx 装配层                                  │
│  AppProviders + AppShell + AppModals           │
└────────────────────────────────────────────────┘
                    │
                    ▼
┌────────────────────────────────────────────────┐
│ useAppShell 编排入口                            │
│  useAppGlobalEffects + useAppShellData         │
│  （useLocalProjects / useProjectActions /      │
│    useWorkspaceState / useFileView / ...）       │
│  buildAppShellValues（纯函数装配 context value）│
│  useAppStoreSync（仅视图状态+动作引用回写）     │
└────────────────────────────────────────────────┘
                    │
                    ▼
┌────────────────────────────────────────────────┐
│ Zustand 域 store 层（无单一 app store）         │
│  shared/store/*：project / worktree / editor / │
│  dock / appView / git / connection …           │
│  feature store：@/features/file/store …        │
└────────────────────────────────────────────────┘
                    │
                    ▼
┌────────────────────────────────────────────────┐
│ Providers                                       │
│  shared/contexts/*: App + Editor + TerminalInsert│
│    + Wsl/Remote/ConnectionProject (legacy)      │
│  features/*: ProjectActions + FileActions       │
│  layout: DockRegistry                           │
└────────────────────────────────────────────────┘
                    │
                    ▼
┌────────────────────────────────────────────────┐
│ Consumer Components / Hooks / Stores           │
│  DockLayout / ProjectsPanel / useActiveProject  │
└────────────────────────────────────────────────┘
                    │
                    ▼
┌────────────────────────────────────────────────┐
│ Feature API Wrapper Layer                      │
│  features/*/api/*Api.ts                        │
│  (集中封装 invoke 调用)                        │
└────────────────────────────────────────────────┘
                    │
                    ▼
┌────────────────────────────────────────────────┐
│ Tauri IPC (invoke / listen)                     │
└────────────────────────────────────────────────┘
```

---

## 场景：Project/File 状态单源化迁移 2026-04-21

> **结论仍是硬约束，符号已随目录迁移**：本场景要根治的是「hook 内 `useState` 持状态 + 回写 store」
> 造成的双数据源（组件同时消费 Context 与 Store，两边各自演化）。这条禁令今天依然成立；下列名称
> 已改名/搬家（**不要按旧路径导入**）：
>
> | 旧 | 现 |
> | --- | --- |
> | `src/store/appStore.ts` | 2026-05-26 拆为 `src/shared/store/<domain>Store.ts`（project / worktree / editor / dock / appView / git / connection）+ feature store（`@/features/file/store`） |
> | `useAppContainer` | `useAppShell`（`src/app/hooks/useAppShell.ts` = `useAppGlobalEffects` + `useAppShellData` + `buildAppShellValues`） |
> | `useSyncToStore` | `useAppStoreSync`（`src/app/hooks/useAppStoreSync.ts`，只回写视图状态 + 动作引用） |
> | `src/hooks/` | `src/shared/hooks/`（共享）或 `src/features/<domain>/hooks/`（域内） |
> | `src/contexts/file-actions-context.tsx` | `src/features/editor/FileActionsContext.tsx` |
> | `src/AppProviders.tsx` | `src/app/AppProviders.tsx` |
> | `ProjectStateContext` | 已删除（项目状态进 `projectStore`；副作用动作在 `ProjectActionsContext`） |

### 1. Scope / Trigger

- Trigger：`ProjectStateContext` 与「hook 内 `useState` + 回写 store」造成双数据源，组件同时消费 Context 与 Store。
- Scope：`src/shared/store/`、`src/features/file/store.ts`、`src/app/hooks/`、`src/features/editor/hooks/useFileView.ts`、
  `src/features/editor/FileActionsContext.tsx`、`src/app/AppProviders.tsx`、`src/shared/contexts/`、消费端组件。

### 2. Signatures

```ts
// 状态按域分槽，不是一个 AppStoreState 大对象
// src/shared/store/projectStore.ts
projects: Project[];
activeProjectId: string | null;
activeProject: Project | null;
// src/shared/store/workspaceStore.ts
byProject: Record<projectId, { activePath: string | null; activeBranch: string; opened: CheckoutEntry[] }>;
// src/shared/store/editorStore.ts —— tabs 按 **checkout 身份 WorkspaceKey** 分槽（project + worktree 各有独立 tab 空间；
// 旧 `:wt:` 编码的 `resolveTabKey` 已退役）
tabs: Record<WorkspaceKey, ProjectTabs>;   // ProjectTabs = { tabs: Tab[] }，**只**是 Tab 注册表
editorLayout: Record<WorkspaceKey, EditorSplitLayout>;  // 唯一权威：顺序（tabIds）+ 前台（activeGroupId → 组的 activeTabId）
// 无顶层 activeTabId、无 ProjectTabs.activeTabId、无 Tab.order（2026-10-15 单源化删除）；
// 前台/顺序的唯一派生点在 src/shared/store/editorTabSelectors.ts。
// src/features/file/store.ts —— 文件树按目录分槽 + 归属校验
owner: FileTreeOwner | null;               // `${projectId}:${rootPath}`，切换即作废旧缓存与在途响应
dirs: Record<DirPath, FileNode[]>;         // 目录 → 该目录一级条目
loadStates: Record<DirPath, DirLoadState>;
activeFilePath: string | null;

// src/features/editor/FileActionsContext.tsx —— Context 只放动作
interface FileActionsContextValue {
  onFileSelect(filePath: string): void;
  onFileRefresh(): void;
  onFileCloseTab(tabId: string): void;
  onFileActivateTab(tabId: string): void;
  onFileSave(content: string): Promise<boolean>;
  onLoadFileTree(projectId: string): void;
}
```

### 3. Contracts

1. 状态归属契约
`projects` / `activeProject*` 在 `projectStore`；`activeWorktree*` 在 `workspaceStore`；tabs 在
`editorStore`；文件树与 `activeFilePath` 在 `@/features/file/store`。组件按域经 selector 读取，
**不存在「一个 store 装全部」的聚合层**。

2. Context 职责契约
`ProjectActionsContext` 只承载项目与 worktree 的副作用动作。
`FileActionsContext` 只承载文件读取、保存、标签页操作动作。
`ProjectStateContext` 不再作为共享状态入口（已删除）。

3. 同步层契约
`useAppStoreSync` 只同步视图状态与动作引用（`isTerminalView` / `selectProject` / `openIde` /
`setProjectIde`），**不接受 `projects` / `activeProjectId` / `activeProject` 参数**（镜像写回 = 第二份表示）。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 | 错误处理 |
|------|------|------|---------|
| 目录加载成功 | `loadDir(owner, dirPath)` | `dirs[dirPath]` 更新、`loadStates` = loaded | 无 |
| 目录加载失败 | IPC 抛错 | **保留旧内容**并标 error（不置空） | UI 可重试 |
| 归属已切换 | 在途响应回来时 `owner` 变了 | 丢弃响应 | 静默 |
| 请求乱序 | `requests[dirPath]` 序号不匹配 | 丢弃迟到响应 | 静默 |
| `openFile` 命中已打开 tab | 同一 tab 身份 | 仅切换激活（布局的激活组 `activeTabId`，经 `selectActiveTabId` 派生） | 无 |
| `saveFile` 失败 | `write_file_content` 抛错 | 返回 `false`，`isDirty` 保留 | 编辑器保持编辑态 |

### 5. Good/Base/Bad Cases

- Good：打开未打开文件 → 新增 tab 并激活，`activeFilePath` 与激活 tab 对齐。
- Base：关闭当前 tab → 激活相邻 tab；关闭最后一个 tab 后前台（`activeTabIdOf`）为 `null`。
- Bad：无激活 tab 时执行保存 → 返回 `false`，store 不写入脏数据。

### 6. Tests Required

- `useFileView` 单测断言
`openFile` 命中已存在 tab 时不追加 file tab 数量。
`closeTab` 关闭当前 tab 时布局激活组回退到相邻 tab（`activeTabIdOf`）。
`saveFile` 成功后 `isDirty=false`，失败后保持 `isDirty=true`。
- 组件集成断言
`FilesPanel`（原 `FileViewer` / `AppLayout` 时代）读 `@/features/file/store` 的 `dirs` / `activeFilePath` 渲染。
文件动作经 `FileActionsContext` 下发，组件不直接 invoke。
- 回归断言
收尾跑一次 `pnpm check:quick`（已含 `pnpm type-check` 与改动文件相关的 `vitest`）；
不要再单独补跑 `pnpm type-check` / `pnpm test:fe` —— 它们不是更细的检查，只是重做同一批工作。

### 7. Wrong vs Correct

#### Wrong

```tsx
// 状态在 hook 内 useState 持有，再镜像回 store（双数据源）
const [dirs, setDirs] = useState<Record<string, FileNode[]>>({});
useAppStoreSync({ projects, activeProject, dirs, ... });
```

#### Correct

```tsx
// 状态直接进所属域 store，hook 只负责动作与错误处理
const dirs = useFileStore((s) => s.dirs);          // @/features/file/store
await useFileStore.getState().loadDir(owner, dirPath, loader);
const projectTabs = useEditorStore.getState().tabs[tabKey]; // tab 按复合 tabKey 分槽
```

---

## 场景：异步全量刷新防陈旧覆盖 (git status 竞态) 2026-08-07

> **机制已被下文「Workspace分槽 + 激活态单源」(2026-09-26) 取代**：本场景要解决的问题（乱序
> 响应回退 store）依然存在，但解法从「前端自造 per-project generation Map」换成了「后端为每
> 个Workspace盖权威 version + 前端 per-key 闸门」。换的原因不是风格，而是 generation Map 与
> `worktreePath` 全局镜像同构 —— 都是前端自己维护的第二份身份/顺序表示，恰恰是 worktree 串
> 数据的来源。以下代码只作历史保留，**不要照抄**。

### 1. Scope / Trigger

- Trigger：高频事件（如 `git-changed` 在 `pnpm tauri build` 期间每秒数十次触发）回调里以 fire-and-forget 调用全量刷新函数（`refreshGitFileStates`），后端响应不保证按入队顺序到达，晚到的陈旧响应覆盖新响应写入的 store 状态，文件列表的 git status 标记出现"已变更但仍显示旧状态"。
- Scope：`src/features/git/utils/gitStatus.ts` 的 `refreshGitFileStates` 及其所有 fire-and-forget 调用方（`useSessionBootstrap` 的 `git-changed` 监听、`refreshGitInfo` 的 `changed_files` patch 路径）。

### 2. Signatures

```ts
// src/features/git/utils/gitStatus.ts
// 模块级 generation 计数器，跨调用方共享
const refreshGenerations = new Map<string, number>();

export async function refreshGitFileStates(
  projectId: string,
  worktreePath?: string,
): Promise<void> {
  const myGen = (refreshGenerations.get(projectId) ?? 0) + 1;
  refreshGenerations.set(projectId, myGen);
  const [changedFiles, ignoredFiles] = await Promise.all([
    getWorktreeChangedFiles(projectId, worktreePath).catch(() => []),
    getIgnoredFiles(projectId, worktreePath).catch(() => []),
  ]);
  // 写入前再读：陈旧响应直接 return
  if (refreshGenerations.get(projectId) !== myGen) return;
  useProjectStore.setState({ projects: nextProjects });
}
```

### 3. Contracts

1. **Generation 单调递增契约**：每次进入函数 `myGen = (prev ?? 0) + 1` 并写回 `refreshGenerations`；新调用必须使旧调用的 `myGen` 失效。
2. **写入前再读契约**：拿到 `setState` 调用权时（无论在 `await` 前还是 `await` 后），必须 `refreshGenerations.get(projectId) === myGen`，否则放弃本次写入。
3. **模块级共享契约**：counter 必须是模块级 `Map`（不是 hook 内 `useRef`），保证 `git-changed` 监听与显式调用走同一个 generation 域。
4. **静默丢弃契约**：陈旧响应不抛错、不向 UI 报"陈旧"错误。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 | 错误处理 |
|------|------|------|---------|
| 单次刷新 | 一次 `refreshGitFileStates` | generation 自增 1，正常写入 | 无 |
| 并发 A→B，B 先 resolve | A 入队后 B 入队；B 先返回 | A 写入前发现 generation 改变，return | 无 |
| 并发 A→B，A 先 resolve | A 写入后 B 再 resolve | B 写入前发现 generation 改变，return | 无 |
| API reject | `getWorktreeChangedFiles` reject | 已提前 return，不进入守卫分支 | 静默忽略（保持原契约） |

### 5. Good/Base/Bad Cases

- Good：build 中 50 次 `git-changed` 事件只产生 1 次最终有效写入（最后一次），UI 不抖动。
- Base：单次刷新，generation 1→2，写入正常。
- Bad：不带 generation 守卫的 fire-and-forget，后端响应乱序到达导致 store 回退到旧 snapshot。

### 6. Tests Required

- `src/features/git/utils/__tests__/gitStatus.test.ts` 必须包含「并发刷新时仅最新一代的全量快照生效,陈旧请求的结果被丢弃」（或同义命名）。
- **测试必须确定性暴露 bug**：不能用「`A` 的 `setState` 排在 `B` 之后」这种依赖 Node 微任务 FIFO 顺序的断言（`.catch()` 会为每个 promise 引入额外微任务跳，使未修复代码也碰巧通过——假 GREEN）。正确做法：让**先 `setState` 的回调主动 `resolve` 后入队的 promise**，把后者的 `setState` 强制排进下一轮微任务，确定性暴露顺序差异。
- **回归验证**：提交前临时删除 `refreshGenerations` 守卫，测试必须 RED（最后写入非最新代）；恢复守卫后 GREEN。

### 7. Wrong vs Correct

#### Wrong

```ts
// 每次调用独立 setState，后到达的响应覆盖先到达的
export async function refreshGitFileStates(projectId: string) {
  const [changed, ignored] = await Promise.all([
    getWorktreeChangedFiles(projectId).catch(() => []),
    getIgnoredFiles(projectId).catch(() => []),
  ]);
  useProjectStore.setState({ projects: nextProjects });
}
```

#### Correct

```ts
const refreshGenerations = new Map<string, number>();

export async function refreshGitFileStates(projectId: string) {
  const myGen = (refreshGenerations.get(projectId) ?? 0) + 1;
  refreshGenerations.set(projectId, myGen);
  const [changed, ignored] = await Promise.all([
    getWorktreeChangedFiles(projectId).catch(() => []),
    getIgnoredFiles(projectId).catch(() => []),
  ]);
  if (refreshGenerations.get(projectId) !== myGen) return;  // 陈旧响应丢弃
  useProjectStore.setState({ projects: nextProjects });
}
```

---

## 场景：跨域共用切片 + 复合 key 2026-05-18

> **「复合 key」部分已被下文「Workspace分槽 + 激活态单源」(2026-09-26) 取代**：本条要解决的
> 问题（三端共用一张 `Record<key, T>` 表、key 不许各处手拼）依然成立，但**key 的形态**换了 ——
> `aheadBehindKey(kind, entryId, projectId)` 工具已删除（护栏 `RETIRED_FRONTEND` 按符号钉），
> 定址只允许Workspace身份 `WorkspaceKey` 本身。换的原因不是风格：`{source}:{connectionId}` 前缀在
> 三个写入点各有一种 `connectionId` 约定（`distro` / `${host}:${port}` / `host`），读侧永远
> 拼不出写侧的键，于是徽标时有时无。下面第 3 节的「单一切片 / 幂等写入 / 清理」三条契约仍然
> 有效；第 2、4、7 节已按现行形态改写（历史形态只在对应位置留下一行注记，不要照抄）。

### 1. Scope / Trigger

- Trigger：同一后端结果需要跨多个目标缓存（本场景的实例是 ahead/behind），不许每个消费点各自持
  一份状态。**当年的前提已被证伪**：`projectId` 在 wsl/remote 之间并非不唯一 —— `project.id` 是
  `ProjectManager` 生成的 UUID，全局唯一。于是当时的「复合 key」方案
  （`{source}:{connectionId}:{projectId}`）不但冗余，还因为三个写入点各用一种 `connectionId`
  约定（`distro` / `${host}:${port}` / `host`）而让读侧永远拼不出写侧的键 —— 键最终收敛为Workspace
  身份 `WorkspaceKey`（见 2026-09-26 场景第 7 条）。
- Scope：`shared/store/gitStore.ts`（`aheadBehind` 切片）、`shared/hooks/useAheadBehindSync.ts` 与读取
  `aheadBehind` 切片的所有展示组件（`shared/utils/aheadBehindKey.ts` 已删除，见下）。

### 2. Signatures

```ts
// 历史形态（已删除）：key = `${kind}:${entryId}:${projectId}`，且三端各用一种 entryId 约定
// export function aheadBehindKey(kind: AheadBehindKind, entryId: string, projectId: string): string;

// 现行形态：键的语义类型是Workspace身份 `WorkspaceKey`（`shared/utils/workspaceRef.ts` 的 `WorkspaceSession#key`）；
// 结构类型仍是 `string`，因此「传了非 WorkspaceKey 的字符串」不会编译报错 —— 靠本契约与护栏守。
interface GitStoreState {
  aheadBehind: Record<string, AheadBehind>; // 键 = WorkspaceKey
}

interface GitStoreActions {
  setAheadBehind(workspaceKey: string, info: AheadBehind | null): void;
}
```

### 3. Contracts

1. Key 派生契约（**已改**）：所有写入/读取路径必须经过唯一产出点 `WorkspaceSession.of(projectId, worktreePath ?? null).key`
   —— 就是「场景：Workspace分槽 + 激活态单源」第 7 条。不允许任何前缀拼接（`source` / `connectionId`
   维度已判为冗余：`project.id` 是 UUID，`WorkspaceKey` 已全局唯一）。
2. 单一切片契约：跨三域的同语义状态共用一张表（`Record<key, T>`），不为每域单建独立切片。
3. 写入幂等契约：`setAheadBehind` 必须做同值短路（防止无意义 re-render）。
4. 清理契约：传 `null` 时从表中删除该 key，避免命令失败后陈旧数据残留。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 |
|------|------|------|
| local 写入 | `setAheadBehind(WorkspaceSession.of(pid, null).key, ab)` | 只在主仓单元读到 |
| worktree 写入 | `setAheadBehind(WorkspaceSession.of(pid, wt).key, ab)` | 只在该单元读到，主仓单元不受影响 |
| 命令失败 | invoke reject | `setAheadBehind(workspaceKey, null)` 删除 key |
| 重复同值写入 | 现值 deepEqual 新值 | 不触发 setState |

### 5. Good/Base/Bad Cases

- Good：active 单元切换时单次 invoke 写一个 key，其余 key 不动。
- Base：active 离开后旧 key 仍在表里——展示侧由「是否当前单元」守卫，不渲染陈旧 chip。
- Bad：重新引入任何 `{source}:{connectionId}` 前缀或直接 `aheadBehind[projectId]` 读
  —— 键空间里不存在这种键，徽标恒空（`BranchStatusBarWidget` 曾经的既存 bug）。

### 6. Tests Required

- `WorkspaceSession#key` golden 形态与后端 `WorkspaceRef::key()` 逐字一致（`shared/utils/__tests__/workspaceSession.test.ts`）。
- `gitStore` 单测：`setAheadBehind(workspaceKey, null)` 后该 key 不存在；同值写入不触发订阅。
- 集成断言：主仓单元与 worktree 单元的 key 互不读到对方数据
  （`useRefreshGitInfo.test.ts` / `BranchStatusBarWidget.test.tsx` / `ConnectionProjectCard.test.tsx`）。

### 7. Wrong vs Correct

#### Wrong

```ts
// 重新引入前缀拼接：读侧拼不出写侧的键
const k = `${distro}:${projectId}`;
useGitStore.getState().setAheadBehind(k, info);
```

#### Correct

```ts
import { WorkspaceSession } from '../utils/workspaceRef';

// 单元身份本身即键；unitPath 取自 store selector，不各自猜
const k = activeWorkspaceSession(projectId).key;
useGitStore.getState().setAheadBehind(k, info);
```

---

## 场景：资源库双视图 + 分类持久化 2026-07-29

### 1. Scope / Trigger
- Trigger：Resource Library 面板需要记住用户上次查看的 kind（Skills/Prompts/Actions）和视图模式（grid/list）
- Scope：`src/features/library/store/libraryStore.ts`

### 2. Signatures

```ts
// src/features/library/store/libraryStore.ts
interface LibraryState {
  activeKind: ResourceKind;        // 'skill' | 'prompt' | 'action'
  viewMode: ViewMode;              // 'grid' | 'list'
  searchQuery: string;
  tagFilter: string[];
  scopeFilter: 'all' | 'global' | 'project';
  selectedId: string | null;
}

interface LibraryActions {
  setActiveKind(kind: ResourceKind): void;
  setViewMode(mode: ViewMode): void;
  toggleViewMode(): void;
  setSearchQuery(q: string): void;
  // ...
}
```

### 3. Contracts
- 持久化契约：`activeKind` 和 `viewMode` 通过 zustand `persist` 中间件持久化到 `~/.neeko/config.json` 的 `library` 域
- `partialize` 仅持久化 `{ activeKind, viewMode }`，不持久化搜索/过滤等临时状态
- 默认值：`activeKind='skill'`、`viewMode='grid'`

### 4. Validation & Error Matrix
| 场景 | 输入 | 预期 |
|------|------|------|
| 首次打开 | 无持久化数据 | 使用默认值 skill + grid |
| 切换 kind | 点击 Prompts tab | `activeKind='prompt'`，持久化 |
| 切换视图 | 点击列表图标 | `viewMode='list'`，持久化 |
| 关闭再打开 | 读取持久化 | 恢复上次的 kind + viewMode |

### 5. Good/Base/Bad Cases
- Good：用户切换到 Prompts + list 视图，关闭面板，下次打开保持该状态
- Base：用户在 Skills tab 刷新页面，保持 Skills
- Bad：搜索关键词被持久化 — 不应持久化临时状态

### 6. Tests Required
- Store 单测：`setActiveKind` 更新状态并触发 persist
- Store 单测：`toggleViewMode` 在 grid/list 间切换
- 集成：关闭/打开面板后状态恢复

### 7. Wrong vs Correct
#### Wrong
```ts
// 持久化整个 state（含临时搜索状态）
persist((set) => ({ ... }), { name: 'library' })
```
#### Correct
```ts
// 仅持久化用户偏好
persist((set) => ({ ... }), {
  name: 'library',
  partialize: (s) => ({ activeKind: s.activeKind, viewMode: s.viewMode }),
})
```

---

## 场景：浏览器按项目隔离 2026-08-06

### 1. Scope / Trigger

- Trigger：浏览器原本所有项目共用一个 webview（全局单 store），需要按项目隔离——每个项目独立 webview、切换项目时 show/hide、URL 保持。
- Scope：`src-tauri/src/browser/commands.rs`、`src/shared/store/browserStore.ts`、`src/features/browser/`（api/hooks/utils）。

### 2. Signatures

```ts
// src/features/browser/hooks/useBrowserConstants.ts
export const getProjectBrowserLabel = (projectId: string): string =>
  `neeko-browser-${projectId}`;

// src/shared/store/browserStore.ts
interface BrowserPanelState {
  label: string;
  url: string;
  isCreated: boolean;
  isLoading: boolean;
}

interface ProjectBrowserStore {
  states: Record<string, BrowserPanelState>;              // 按 projectId 索引
  getPanelState: (projectId: string) => BrowserPanelState; // 幂等创建默认态
  setPanelState: (projectId: string, patch: Partial<BrowserPanelState>) => void;
  removeState: (projectId: string) => void;
  navigateTo: { (url: string): void; (projectId: string, url: string): void }; // 单参重载取 activeProjectId
  reset: () => void;
}
```

Rust 端事件 payload（`browser://url-changed` / `browser://page-loaded` / `browser://open-url` / `browser://loading`）：

```rust
serde_json::json!({ "label": &label, "url": &url_str })
```

**元素选择器协议**（`browser://prompt-submitted` / `browser://picker-cancelled` / `browser://element-picked`）：注入脚本经 `neeko://` 自定义协议 POST 回传，Rust `uri_scheme.rs` 解析后转事件。`prompt-submitted` 载荷为**元素数组**（单选长度 1，多选长度 N）：

```ts
// 前端 PromptSubmittedPayload（src/features/browser/hooks/useBrowserPanel.ts）
{
  prompt: string;
  elements: Array<{ html: string; selector: string }>; // selector 为注入脚本简写（tag+#id+前两个 class）
}
```

前端校验 `Array.isArray(data.elements) && length > 0` 后才组装 `formatPickerMessage`；未选中 Agent CLI tab 时 toast + 重新注入。

### 3. Contracts

1. **Label 契约**：dock 面板 webview label 恒为 `neeko-browser-{projectId}`；编辑器 Browser tab webview label 恒为 `neeko-browser-tab-{tabId}`。前端一律经 `getProjectBrowserLabel()` / `getBrowserTabLabel()` 派生，禁止手写拼接。
2. **事件隔离契约**：Rust 事件 payload 必须携带 `label` 字段；前端监听后按 `eventLabel !== getProjectBrowserLabel(activeProjectId)`（面板）或 `data.label !== label`（tab）过滤，忽略其他 webview 的事件。
3. **Store 隔离契约**：`states` 按 `projectId`（面板）或 `tabId`（tab）索引，`setPanelState` / `setTabState` 只 patch 目标，互不影响。
   - **禁止部分写入残缺状态**：`set{Panel,Tab}State(id, patch)` 在 `states[id]` 不存在时必须先用 `default{Panel,Tab}State(label)` 完整初始化再合并 patch。若直接 `{ ...states[id], ...patch }`（对 undefined 展开），会生成缺 `history`/`label`/`url` 的残缺状态，渲染时 `canGoBack(browserState.history)` → `undefined is not an object (stack.index)` 整个应用崩溃（2025 实测）。
   - 调用方若在无状态时写 store（如 panel 的 `navigate` 直接 `setPanelState`），也必须依赖此完整初始化语义，不得假设状态已由 `getPanelState` 创建。
4. **项目切换契约**：切换项目时隐藏旧项目 webview；新项目浏览器已开启（`isCreated`）则恢复其 webview 可见并激活 dock 浏览器面板（保持布局），未开启则把右侧 dock 从浏览器面板切到默认面板或收起——不展示空浏览器面板。该决策已随「右 zone 前台按项目记忆」收束为同一条规则，实现见 `features/browser/hooks/useBrowserPanelSession.ts`（旧的 `decideProjectSwitchDock` 已删除，见 §7）。
5. **URL 持久化**：仅内存（当前会话），不落盘。
6. **浮层 z-order 契约**（`overlayStore`）：DOM 浮层（action 菜单 / quick-open / 右键菜单 / 确认对话框）打开时 `setOverlayOpen(id, true)`，关闭时 `setOverlayOpen(id, false)`，`useBrowserTab` 据此在浮层期间隐藏悬浮 webview。**浮层所属组件必须在 unmount 时兜底清除自身 overlay id**（`useEffect(() => () => setOverlayOpen(id, false), [])`）：否则 pane 在浮层打开状态下被卸载（切项目/关 pane）会让 `count` 永久 >0，Browser webview 一直隐藏直到其他浮层开关。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 |
|------|------|------|
| 首次 getPanelState | 新 projectId | 创建默认态（label 派生、url=''、isCreated=false） |
| 切换项目（目标已开浏览器） | isCreated=true | dock 激活 browser 面板 + webview 可见 + bounds 恢复 |
| 切换项目（目标未开浏览器） | isCreated=false | 右侧 dock 切到 zone 内第一个非 browser 面板；只剩 browser 则收起 |
| 右侧 dock 收起 | expanded=false | 不打扰布局（decision 返回 none） |
| 浏览器被用户移到别的槽 | 右槽 views 不含 browser | none（布局是用户决定，切项目不搬动它；`add-and-activate` 已随后位模型删除） |

### 5. Good/Base/Bad Cases

- Good：项目 A 开浏览器访问 URL_X，切到项目 B（未开浏览器）右侧显示默认面板，切回 A 恢复浏览器面板 + URL_X + 布局。
- Base：项目 B 浏览器已开启，切走再切回，webview 保持 URL_Y 与滚动位置。
- Bad：事件 payload 不带 label——项目 A 的导航事件被项目 B 误收，地址栏串台。

### 6. Tests Required

- `useProjectBrowserStore`：getPanelState 幂等、项目隔离、navigateTo 单参重载、reset/removeState。
- `decideProjectSwitchDock`：8 个决策分支（已开/未开 × 面板状态）。
- `getProjectBrowserLabel`：label 派生格式。

### 7. Wrong vs Correct

#### Wrong

```ts
// selector 中调用带 set 副作用的 action（渲染期触发 setState）
const browserState = useProjectBrowserStore((s) => s.getState(activeProjectId));
```

#### Correct

```ts
// selector 无副作用读取；写操作统一走 action
const browserState = useProjectBrowserStore((s) =>
  activeProjectId ? (s.states[activeProjectId] ?? null) : null,
);
```

---
## 场景：Tab 关闭入口统一走未保存确认编排 2026-09-04

### 1. Scope / Trigger

新增或修改任何「关闭 editor tab」的入口（TabBar X 按钮、菜单 `CLOSE_TAB_EVENT`、键盘快捷键、保存后自动关等）时，必须经 `closeTabWithConfirmation` 统一编排，禁止直调 `closeEditorTab`。直调会绕过未保存确认，导致用户输入内容静默丢失（历史事故见常见错误 10）。

### 2. Signatures

```ts
// src/features/editor/store/closeConfirmStore.ts —— **只做「问」**：待确认请求 + resolver 槽位
useCloseConfirmStore.request(fileName: string): Promise<'save' | 'discard' | 'cancel'>;
useCloseConfirmStore.requestTerminalClose(title: string): Promise<'background' | 'exit' | 'cancel'>;
useCloseConfirmStore.resolve(action): void;

// src/features/editor/store/closeTab.ts —— **只做「做」**：无状态编排（三条关闭路径共用）
closeTabWithConfirmation(tabKey: string, tabId: string, saveTab?: (tabId: string) => Promise<boolean>): Promise<boolean>;
```

两个文件同目录、职责相反：state 与副作用分开，各自的测试方式与失败面才分得开
（store 测「回传 / 并发排队 / overlay 幂等」，编排测「弹不弹、选完怎么关」）。
两者都在 `store/` 下是因为 `store/` 是 editor 域对其它域唯一放行直导的非门面路径 ——
app 层（Cmd+W / `AppModals`）必须能直接用到它，塞回门面会把 CodeMirror / LSP 整张
依赖图拖进每个只想关 tab 的调用点。

### 3. Contracts

- dirty 文件 tab（`isDirtyFileTab`）→ 经 store 弹三选确认框（全局唯一实例，渲染于 `AppModals`）。
- `'cancel'` → 不关；`'discard'` → 直接关；`'save'` → `saveTab` 成功才关（失败含 Save As 取消 → 不关）。
- 非 file tab / 非 dirty → 直关，不弹框。
- **会话还在跑**（terminal tab 的 `ptySessionId` 命中注册表且 `isBusySession`：`running` /
  `awaitingApproval`）→ 弹「后台运行 / 退出进程 / 取消」。`ready`（agent 干完、进程还在）
  不问 —— 那时关 tab 就是普通的关 tab，弹「它还在跑」是在说假话。
- `'background'` → `closeEditorTab(tabKey, tabId, { keepSession: true })`：只拆界面。
  **drain 转分离态的唯一写入点在 `terminalCache.destroyCache(keepSession)`** —— 它按每个
  pane 的缓存条目切（一个 tab 可拆多 pane、各自一条 PTY），编排层只看到 `tab.data.ptySessionId`
  一个 id。不要在编排层再 detach 一次（同一事实两个 owner，且会漏掉其它 pane）。
- **切走 tab ≠ 关 tab**：隐藏（切走但没关）的终端继续**无损**消费 drain —— 视图层只在
  `TerminalViewBase` 的 cleanup / attach 调 `drainControl.hide()` / `show()` 调拉取时延，不暂停、
  不分离。T6（`8d100c3e`）曾让切走也走分离态，agent TUI 切回即内容重叠（2026-12-19 修复，
  任务 `12-19-terminal-hidden-lossless-drain`）。契约全文见
  `.trellis/spec/backend/concurrency-guidelines.md`「终端可见性策略」。
- **接回 = 新模拟器接一条旧 PTY ⇒ 必须逼 TUI 整屏重绘**。分离态只留尾部，新 xterm 从流的中段
  开始解析，而 TUI 只做差量重绘。唯一入口是 `utils/sessionAttach.ts` 的 `repaintLiveSession`
  （`attachLiveSession` 已内置）：后端做 SIGWINCH 双跳，同尺寸 resize 逼不出重绘。实机验证期可用
  `VITE_TERMINAL_REPAINT_KNOCK=0` 退回旧行为。契约见 `backend/concurrency-guidelines.md`
  「接回既有会话的整屏重绘 knock」。
- **写流水线卡死的自愈只换模拟器，不动会话**。`refreshTerminalEntry`（关 PTY + 重建会话）只属于
  agent 切换；stall 回调走 `rebuildTerminalEmulator`。契约见 `api-layer.md`「终端模拟器生命周期」。
- 关闭一律经 `@/features/terminal` 门面 `closeEditorTab`（PTY 回收等清理不绕过）。
- 保存动作显式注入（如 `useAppShellData` 把 `fileView.saveTabById` 传给 `closeActiveTabCommand` / `useTabManagement`），不设模块级注册器。

### 4. Validation & Error Matrix

- `saveTab` 缺省或返回 `false` → 视同保存失败，tab 不关闭。
- 并发 `request()` → 旧 Promise resolve `'cancel'`（旧 tab 保持打开，无悬挂泄漏）。
- `resolve()` 幂等（resolver 已空时 no-op）；overlay 'close-confirm' 计数幂等。

### 5. Good/Base/Bad Cases

- Good：`useTabManagement.handleCloseTab` → `closeTabWithConfirmation(tabKey, tabId, saveTabById)`。
- Base：非 dirty 文件 tab 关闭 → 直关，无弹框。
- Bad：任何路径直接 `closeEditorTab(tabKey, tabId)` 关闭可能 dirty 的文件 tab。

### 6. Tests Required

- 每条关闭入口 4 分支：cancel 不关 / discard 关（不调 saveTab）/ save 成功关（调 saveTab）/ save 失败不关；外加非 file 与非 dirty 直关分支。断言点：`closeEditorTab` 门面调用参数 + `saveTab` 是否被调。
- `closeConfirmStore.test.ts`：三选回传、并发排队（旧 Promise resolve 'cancel'）、overlay 计数幂等。
- `store/__tests__/closeTab.test.ts`：运行中会话的决策矩阵（cancel 不关 / background 带
  `keepSession` / exit 普通关 / `ready`·已结束·会话缺失不问）+ tab 已消失时不挂起。
- `terminal/components/__tests__/terminalTabCleanup.test.ts`：`keepSession` ⇒ **每个 pane**
  的 session 各切一次分离态，且不调用 `closeTerminalSession`。

### 7. Wrong vs Correct

#### Wrong

```ts
// 新增关闭入口直调门面，绕过确认
listen(SOME_CLOSE_EVENT, () => closeEditorTab(resolveTabKey(), activeTabId));
```

#### Correct

```ts
listen(SOME_CLOSE_EVENT, () => {
  void closeTabWithConfirmation(tabKey, activeTabId, saveTabById);
});
```

## 场景：停点跟随（异步链代际守卫 + 跟随改为派生状态） 2026-09-16

### 1. Scope / Trigger

- Trigger：issue #13 —— 调试停点 / 单步时编辑器**有时**不跳到当前断点位置，重新点一下栈帧中的函数才能定位。两个成因叠加：
  1. 停点的异步链（取栈 / 取变量 / 取源码内容）**只校验 `sessionId`**：旧停点迟到完成的链会把 `frames` / 位置写回 store，覆盖新停点（「黄线在新停点、编辑器停在旧停点」）；
  2. 「编辑器跟随停点」被实现成**一次性事件**（全局单槽 `editorStore.pendingNavigateTarget` + 命中即清槽 + rAF 兑现）：槽清掉后若兑现落空（视图被重建 / 尚未测量），跳转**静默丢失且无从补偿**。
- Scope：`src/features/runner/store/debug/**`（栈切片 + 代际）、`src/features/runner/stopLocation.ts`（位置单一归属：类型 / 构造 / 状态对，切片 3 / R5）、`src/features/runner/navigate.ts`（tab 生命周期）、`src/features/runner/hooks/useStopLocation.ts`（编辑器侧唯一输入面，切片 3 / R6）、`src/features/editor/hooks/useDebugStopReveal.ts`、`src/features/editor/stopMatch.ts`。
- 与「异步全量刷新防陈旧覆盖 (git status 竞态)」**同类**（异步乱序落地），但本例多一条更强的结论：**能从状态推导的「期望视图」不该做成事件**。

### 2. Signatures

```ts
// ① 代际（runner/store/debug/stopGeneration.ts，纯函数）
export type StopGeneration = { sessionId: string; seq: number };
export function nextGeneration(sessionId: string): StopGeneration;
export function isSameGeneration(a: StopGeneration | null, b: StopGeneration | null): boolean;

// ② 位置 = 唯一真相 + 严格单调的事件键（**单一归属**：runner/stopLocation.ts）
//    —— 类型 / 构造 / 状态对 / 变更函数同住一个叶子模块（切片 3 / R5）。位置**不**放
//    `store/debug/`：那会让域层（stackFrames.ts）反向依赖 store 内部件。
export interface StopLocation { identity: string; line: number; column: number } // 规范源身份
export interface StopLocationState {
  location: StopLocation | null;
  locationSeq: number;                    // 停点/切帧/清空都 +1
}
export function buildStopLocation(frame: StackFrameDto, projectRoot: string): StopLocation | null;
export function withStopLocation(cur: StopLocationState, next: StopLocation | null): StopLocationState;
// 一次停点 = 一次原子 set（帧 + 选中帧 + 位置 + 序号），不允许分次写
// 依赖方向：store/debug/* → stopLocation.ts → stackFrames.ts → fileRef.ts（单向，无环）

// ③ 跨 feature 的异步落地许可（runner/navigate.ts）
export async function ensureStopSourceTab(
  req: { projectId; projectPath; frame; sessionId?; isCurrent: () => boolean },
  onError?: (m: string) => void,
): Promise<string | null>;   // await 之后、addTab/activateTab 之前必须 isCurrent()

// ④ 编辑器侧：**唯一**只读派生输入面 + 幂等兑现
export function useStopLocation(): { identity; line; column; seq; status } | null; // 含 activeProject 门控
export function useDebugStopReveal(p: {
  absFilePath; tabFilePath; editorViewRef; viewEpoch;
}): void;   // effect 依赖 [stop, targetLine, viewEpoch]，按 seq 判「新事件」并重放
```

### 3. Contracts

1. **代际单调**：每次停点刷新入口取新代际并使在途旧链失效；所有 `await` 之后落地前必须 `isSameGeneration(get().generation, gen)`，否则**整条链放弃**（不写帧 / 位置 / 变量，也不建 tab、不抢激活）。
2. **原子写**：一次停点的 `frames` / `selectedFrameId` / `location` / `locationSeq` 必须在**同一次 `set`** 内落地 —— 分次写会产生「新位置 + 旧帧」的可观测中间态。
3. **位置单写者 + 规范身份**：位置只能由唯一构造点产出（`stopLocation.buildStopLocation`）；同一停点的多个写入口径（裸 `Source.path` vs 规范身份）会让黄线与跳转判定分叉。位置的**类型 / 构造 / 状态对 / 变更函数**必须同住 `runner/stopLocation.ts` —— 概念被拆到多处时，任一处单独演化都会让「位置」出现第二种口径。
4. **事件键必须严格单调**：`locationSeq` 不是可派生冗余 ——「位置值相同」≠「事件相同」（循环里连续命中同一行），编辑器必须能区分「又停了一次」才能重新接管光标。
5. **事件型 vs 派生型判据**：能用 store 状态推导的「期望视图」（编辑器展示当前停点）必须**派生 + 幂等重放**；只有真正的**用户意图**（定义跳转 / quick-open / 链接 / 点断点）才用一次性槽消费。
6. **异步链的落地许可用注入式谓词**：跨 feature 的异步落地把「还算不算数」作为 `isCurrent: () => boolean` 注入，调用方各自给出正确判据（自动停点 = 代际；点栈帧 = `selectedFrameId` 仍是该帧 **且** 停点上下文未变），navigate 不认识代际类型。
7. **「代际相等」与「停点上下文未变」是两个谓词，不可互换**：`isSameGeneration(null, null) === false` 是该模块的**有意约定**（链条由 `beginStop` 起；store 代际变 null = 已结束 ⇒ 丢弃在途链）。但**切帧不 `beginStop`**，它的复查是「捕获一次、await 后比对」，此时「捕获时无代际、复查时仍无代际」= **什么都没发生** ⇒ 必须用 `stopContextUnchanged(current, captured)`（双方皆无 = 未变；仅一侧无 = 已变；都有 = 比代际）。用错会让未过 `beginStop` 的停止态（attach 到已暂停进程、测试直接 seed frames+session）**静默不写变量、不打开源码 tab**。
8. **视图局部接管**：光标离开「我方放置的位置」即视为用户接管，本次事件键内不再夺回；新事件键恢复跟随。释放光标只在「光标仍停在我们放置的行」时执行。
9. **停点输入面只有一处 store 读取（单视图订阅槽 = 2）**：编辑器侧的两个消费者（`useDebugStopReveal` 光标 / `useCurrentLineHighlight` 黄线）都必须只消费 `useStopLocation`，不得自行读 debug / project store 或再调 `useVisibleDebugSession()`。理由：两者都需要「位置 + 会话状态」，各自订阅会把单视图展开成 6 个槽，且「会话属于当前项目」门控在多处各判一遍 —— 漏一处就是 #14（别项目停点画到本项目编辑器）。`useStopLocation` 用**一次** `useShallow` 选择器取齐（位置 + 序号 + 会话身份 + 状态）+ 一次 `activeProjectId`，把门控与状态一并交出。结构不变量由 `runner/__tests__/architecture.test.ts` **护栏 12** 钉住（源码扫描；不用行为断言是因为 React `useSyncExternalStore` 会按 `subscribe` 去重，多个 selector 运行时只产生一条订阅，行为上测不出差别）。
10. **匹配判定只需一个参数（规范源身份）**：`resolveDebugHighlightLine(absFilePath, location, status)`。
    `absFilePath` 必须由 `sourceIdentityOf` 算出 —— 它对 fs / jdt / 虚拟源码（`dap-source:`）三种身份都成立
    （身份构造点**幂等**：`id(id(x)) === id(x)`，由 `fileRef` 的「值域 = 真实身份种类集合」保证）。
    曾有的第二个参数（tab 原始路径）是为绕过「虚拟身份被拼根」而设的权宜，身份文法闭合后已删除；
    若再出现「同一文件要传两种表示才能判定」，说明身份构造点又有洞，应当去修构造点而不是加参数。
11. **#14 门控只有一处实现**（`isSessionVisibleFor(session, projectId)`）：会话可见性判定曾被写在三处
    （`useVisibleDebugSession` / `useStopLocation` / `useEditorViewSnapshot`）—— 漏一处就是
    「切项目后旧项目的停点画到本项目编辑器上」。判定散落即回到「同一规则多处解释」，新增消费方一律调用它。
12. **selector 返回对象必须套 `useShallow`**：`useStopLocation` 的合并选择器若不套，每次 `getSnapshot` 都是新引用 → React 判定 tearing 并持续重渲。
13. **路径形态归一只能住在身份所有者里，且出现点必须登记**：任何消费方都不得自造 `\`→`/`、去尾斜杠这类字符串重写来做同文件判定 —— 那是同一份文件的第二种表示。确属展示/URL/树结构/命令入参派生的归一可以保留，但必须在 `tools/guards/ledger/path_identity_scope.json` 登记分类（`owner` / `legit` / `debt`）与计数。该护栏已接入 `pnpm lint` 与 CI：**未登记命中 / 登记失效 / 计数漂移 / 扫描集为空** 四种情况都会判失败。改动前请先跑它（`pnpm guards list check_path_identity_scope` 看全量台账）。
14. **Console 行的归属是「行」而不是「会话」，且换项目不得清空**：`ConsoleLine.projectId` 在写入时由唯一写入渠道
    `pushConsole` 盖戳（取自 `consoleProjectId` 上下文，37 处调用点不手传）；读取一律经
    `consoleLinesFor(lines, activeProjectId)`（与 `isSessionVisibleFor` 并列的唯一判定）。
    - **禁止用 `session` 当 Console 的门控**：构建失败 / 产物预检阻断发生在会话建立**之前**，
      用会话门控会让「通知说去看日志、面板却是空的」（2026-11-22 的 Go 构建失败事故）。
    - **禁止“换项目就清空”**：一次失败往往要对照着修代码，切走再切回证据必须还在；
      限长按项目各自 200 行（`capPerProject`），不再用“全局清空”保证不串台。
    - **禁止另写 `isConsoleVisibleFor`**：空态就是 `consoleLinesFor(...).length === 0`，同一件事两种问法即两套实现。
    - 会话建立前的失败**只有一条出口** `failDebugSession({projectId, message, detail})`：认领归属 → 推证据尾部 →
      置 `error`/`errorProjectId`/`panelOpen`/`panelTab` → 发同一摘要的通知。分两步手写就会出现“只弹通知、面板无内容”。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 | 错误处理 |
|------|------|------|---------|
| 单次停点 | 一次 `refreshStackAndVars` | 一次原子写，位置/序号同步 +1 | 无 |
| 旧链迟到（栈结果后到） | 两个 deferred `dapStackTrace`，旧的后 resolve | 旧代际整链丢弃，状态属新代际 | 静默丢弃（不弹错） |
| 旧链迟到（源码内容后到） | 旧停点的 `readFileContent` 晚于新停点完成 | 不建 tab、不激活、不写跳转目标 | 静默丢弃 |
| 切帧 | `selectFrame(otherId)` | 代际不变、`locationSeq+1`、位置为规范身份 | 帧不存在 / 会话非 live → 直接返回 |
| 停点结束 / 继续 / 终止 / 复位 | `continued` / `terminated` / `resetSession` | `location=null`、`locationSeq+1`、代际作废 | 无 |
| 用户挪走光标后再重放 | 同 `seq`、`viewEpoch` 变化 | 不夺回光标；黄线照常标记 | 无 |
| 视图重建 | `viewEpoch` 变化 | 重放（幂等）→ 自愈回到停止行 | 越界（doc 未就绪）时不放置也不记账，等下次触发 |

### 5. Good/Base/Bad Cases

- Good：停点1（源码内容慢）→ 停点2（快）→ 停点1 的内容最后到达：编辑器始终停在停点2，活动 tab 属于停点2，旧文件既不建 tab 也不抢激活。
- Base：同一文件连续单步（位置值可能相同）：每次都重新跟随（新事件键），用户接管后下一次停点仍恢复跟随。
- Bad：跳转目标进全局单槽、由异步链写入、命中即清槽 —— 迟到者覆盖 + 清槽后丢失，两者都表现为「有时不跳」。

### 6. Tests Required

- `runner/store/debug/__tests__/stopGeneration.test.ts`：代际单调 / 相等判定（`null` 永不相等）/ 用例独立重置。
- `runner/__tests__/debugStore.test.ts`：**反转 resolve 顺序**（新链先完成、旧链后完成）后状态仍属新代际；订阅快照中不存在「新位置 + 旧帧」；切帧保持代际且序号 +1；四条清空路径清位置且序号 +1。
- `runner/__tests__/navigate.test.ts`：`ensureStopSourceTab` 不写跳转目标；许可在 `await` 后变 false 时不建 tab / 不激活。
- `runner/__tests__/stopReveal.integration.test.ts`：**不 mock `navigate`** 的端到端交错（症状级回归）。
- `editor/hooks/__tests__/useDebugStopReveal.test.ts`：命中 / 幂等重放（不重复记录原光标位置）/ 用户接管 / 释放两分支 / 不误伤 / 越界不伪造位置。
- `runner/__tests__/debugStore.test.ts`：切帧的**双向**用例 —— 无代际时变量仍写入（`[T14]`）、切帧期间出现新停点则迟到变量被丢弃（`[T15]`）；两者都要能用「撤掉守卫 / 换成错误谓词」跑出真红。
- **必须真红**：提交前临时移除代际守卫（或让 `isCurrent` 恒真），上述交错用例必须 RED；恢复后 GREEN。

### 7. Wrong vs Correct

#### Wrong

```ts
// 跟随 = 一次性事件 + 全局单槽；异步链直接写槽
async function applyFrames(frames) {           // 只校验 sessionId
  set({ frames });                              // 与位置分两次 set
  set({ stoppedAt: { filePath, line } });       // 裸路径，且与上面不同步
  if (!existing) await load();                  // ← 迟到者在这里之后写槽
  store.setPendingNavigateTarget({ ..., debug: true });
}
// 消费侧：命中即清槽，真正的动作塞进 rAF（丢失后无从补偿）
```

#### Correct

```ts
// ① 停点 = 带代际的原子写（位置为规范身份）
const gen = get().beginStop(sid);
const frames = await dapStackTrace(sid);
if (!isCurrent(gen)) return;                    // 旧代际整链放弃
set({ frames, selectedFrameId: nav.id, ...withStopLocation(get(), buildStopLocation(nav, root)) });

// ② 只确保源码可见，并把「落地许可」注入给 tab 生命周期
ensureStopSourceTab({ ..., isCurrent: () => isCurrent(gen) });

// ③ 编辑器侧从 location 派生（幂等重放；用户接管后不夺回）
const stop = useStopLocation();
const targetLine = resolveDebugHighlightLine(absFilePath, stop, stop?.status ?? null);
useEffect(() => { /* 判新事件 / 用户接管 → applyNavigateCaret / releaseDebugCaret */ },
  [stop, targetLine, viewEpoch]);
```

---

## 场景：调试断点禁用/静音/重跑 2026-09-16

### 1. Scope / Trigger

- Trigger：补齐 IDE 标配的①单个断点可禁用/启用（保留在列表与 gutter 置灰）②Rerun（运行中亦可，语义 = 停旧起新）③全局静音（mute，恢复时仅恢复此前开启的断点）。
- Scope：`src-tauri/src/dap/{types,config,manager,session,commands}.rs`、`src/features/runner/store/debug/{breakpointSlice,sessionSlice,eventsSlice}.ts`、`DebugToolbar/DebugBreakpointsPane/breakpointContribution`、`javaDebugStore`。
- 第一性原理：DAP `setBreakpoints` 按文件全量替换、**无 enabled 位**（`session.rs:558`）——「禁用」只能是客户端过滤；「重跑」本质是记住 launch 意图并重放，后端已保证单项目单会话（`launch_session` 内 `stop_project_sessions` 停旧）。

### 2. Signatures

```rust
// dap/types.rs — BreakpointSpec +=
pub struct BreakpointSpec {
    pub file_path: String,
    pub line: u32,
    pub verified: bool,
    #[serde(default = "bp_enabled_default")]  // 老文件缺字段 → true
    pub enabled: bool,
}
// dap/manager.rs — dap_set_breakpoints 请求载荷（同命令名变参，无需注册变更）
pub struct BreakpointLine { pub line: u32, pub enabled: bool }
// 命令：dap_set_breakpoints(project_id, file_path, breakpoints: Vec<BreakpointLine>, session_id)
//       dap_set_breakpoints_muted(project_id, muted: bool) -> ()   // 落盘 + 即时下发 effective 全集
//       dap_get_breakpoints_muted(project_id) -> bool
// BreakpointsFile version 0.1.0 → 0.2.0（loader 双版本容忍；enabled/muted 缺字段即 true/false）
```

```ts
// runner/types.ts — store 内态（verified 是下发回填，不存）
export interface BreakpointEntry { line: number; enabled: boolean }
// runner/store/debug/types.ts — DebugSessionSlice +=
export interface DebugLaunchIntent {
  projectId: string;
  label: string;                 // toolbar title `Rerun <label>`
  kind: DebugOperationKind;      // native-test | native-main | config | jdtls（仅展示/重跑选择用）
}
lastLaunch: DebugLaunchIntent | null;
pendingOperationsByRequest: Record<string, PendingDebugOperation>;  // 本窗口已准入、未终态的 operation
startOperation: (request: DebugRequest, opts?) => Promise<AcceptedAttempt | null>;
rerun: (projectId: string, sessionId?: string) => Promise<void>;
```

> 迁移后（2026-12-20）：`DebugLaunchIntent` **不再携带重放闭包或 recipe**。重跑 = `debug_retry(requestId)`，
> 由后端按 registry 里的不可变 request 快照重建 build/artifact/session；`program` 永不进前端意图。

### 3. Contracts

1. **DAP 无 enabled 位 ⇒ 过滤点必须在后端 manager**：前端过滤会被 `set_breakpoints` 当删除持久化（`manager.rs` 先全量替换内存再落盘）。`verified`（适配器只读）与 `enabled`（用户可写）正交。
2. **effective 过滤单点、双路径（本任务真 bug，勿再犯）**：`effective = enabled && !muted` 抽成后端纯函数，**实时（`set_breakpoints`）与启动/重跑（`adapter_breakpoints` → `launch_session`）两条下发路径都必须走它**。只堵实时路径 ⇒ **mute 后 Rerun 经启动路径把全部断点重新下发命中**。
3. **mute 是叠加态，不是批量改写**：mute=true 时适配器载荷为空（全部扣留，单个 enabled 位原样保留）；unmute 只恢复此前 enabled 的行。mute 按 projectId 存、持久化进 `breakpoints.json`（`breakpoints.json` 本身是 per-project 文件，文件内 `muted` 是单 bool）。
4. **断点身份 = `(file, line)`，enabled 是属性位**：拒绝 `lines[] + disabledSet` 双 map（双真相漂移）。持久化全量、下发只取 effective。
5. **rerun = request retry，不是协议 restart**：`ControlAction` 无 restart；后端恒停旧起新，前端只保存 `requestId + operation kind + label`，通过 `debug_retry(requestId)` 由 registry 的 immutable request snapshot 重建。失败 / reset / stop / terminated 不清除 intent；跨项目门控仍然生效。Native 构建产物只能由当前 attempt 产生，Java/JDTLS 也走公共 operation coordinator；revision reducer 缓存 attempt 快照，只有当前 pending attempt 的快照能驱动启动/失败 effects，retry ack 后回放已缓存的新 attempt 快照。
6. **operation admission 是唯一启动互斥点**：native/config/Java 都经过同一个 coordinator，统一 busy check、live submission 排队、pending seed、accepted ack 和失败清理；禁止语言 store 自己复制 wait + setLaunching。
7. **事件堵口**：状态流 `!cur + terminated/ended → 忽略`（死亡通知不许创建会话）。`!cur` 时若照常 `endedSessionPatch(info)` 会用 `info` **凭空创建**一个 terminated 会话对象。**补充（架构审查）：`cur.sessionId !== info.sessionId` 的死亡通知同样忽略**——rerun 停旧起新时旧会话 terminated 晚到会覆盖新会话；镜像 DAP_EVENT 的 identity filter。非死亡状态流（`!cur + starting`）仍照常建会话。
8. **merge 同行一个 entry、enabled 优先**：adapter remap 把 enabled 行移到相邻行（42→43），若 43 恰有另一条 disabled entry → 按行合并为一个 entry、enabled 优先；disabled 行永不进实时载荷因此不会被 remap 掉。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 |
|------|------|------|
| 单点禁用 | `setBreakpointEnabled(line, false)` | 内存/磁盘保留该行，实时载荷不含它 |
| mute=true | `setBreakpointsMuted(pid, true)` | 载荷空（实时与启动/重跑两条路径都空） |
| mute=true + Rerun | 停住 → Rerun | 新会话启动载荷为空，不断（P1 关键用例） |
| unmute | `setBreakpointsMuted(pid, false)` | 恢复此前 enabled 子集；单点禁用的保持禁用 |
| 老文件（0.1.0） | 读 `breakpoints.json` | 缺 enabled → true、缺 muted → false |
| 启动失败 / reset / stop / terminated | — | `lastLaunch` 不清除（D6） |
| 跨项目 rerun | `rerun(otherProjectId)` | 拒绝（projectId 门控） |
| attach 会话点 Rerun | attach 后点 Rerun | 停 attach、重放上次 launch 意图 |
| native Debug 改码后 Rerun | Rust/Go 构建产物已更新 | 再构建并使用新产物启动，不得复用旧 `program` |

### 5. Good/Base/Bad Cases

- Good：mute 中 rerun → 新会话一个断点都不下；unmute 后只恢复此前开启的行。
- Base：单点禁用 → 重启 app 仍在（0.2.0 roundtrip）；工具栏 mute 在零断点时 disabled 但仍显示 active 态（muted 残留可见）。
- Bad：只堵实时路径不堵启动路径 → mute 后 Rerun 断点复活命中（本任务 P1 的真实风险）。

### 6. Tests Required

- Rust（manager/config）：`effective_breakpoints` 纯函数；`adapter_breakpoints_skips_disabled_and_muted_without_notes`（**变异验证：删过滤行 ⇒ 红**）；`effective_lines_for_file`；`set_breakpoints_persists_disabled_and_muted` roundtrip；0.1.0/0.2.0 双版本 loader。
- TS（slice）：`setBreakpointEnabled` 缺行 no-op / 乐观 + 失败回滚 + notify；merge 冲突（42→43 remap 撞 disabled）；mute 置空/恢复/while-muted 改单 bit 保留；`lastLaunch` 只增不丢；`isLaunching` 互斥（rerun 期间 no-op + startWithConfig 期间置位）；跨项目拒绝；attach 重放 launch。
- TS（eventsSlice）：`!cur + terminated/ended → 忽略`；正常 terminated 清理不受影响。
- 组件：pane Eye/EyeOff 开关 `aria-pressed` + 点击调 `setBreakpointEnabled`；toolbar rerun disabled/title 含 label；mute 零断点 disabled 但 active 态可见。

### 7. Wrong vs Correct

#### Wrong

```ts
// 前端下发时过滤 enabled —— 后端 set_breakpoints 按文件全量替换，disabled 被当删除持久化
await dapSetBreakpoints(pid, file, entries.filter((e) => e.enabled).map((e) => e.line), live);
```

```rust
// 只堵实时路径 —— mute 后 Rerun 经 adapter_breakpoints 启动路径把全部断点重新下发
// set_breakpoints: 按 effective 过滤 ✓
// adapter_breakpoints: 不滤 → mute 态启动载荷全量 → 命中 ✗
```

#### Correct

```rust
// effective 单一纯函数，实时 + 启动两条路径都走它（评审 P1）
fn effective_breakpoints(bps: &[BreakpointSpec], muted: bool) -> Vec<BreakpointSpec> {
    bps.iter().filter(|b| b.enabled && !muted).cloned().collect()
}
// set_breakpoints（实时）→ effective_lines_for_file；launch_session（启动）→ adapter_breakpoints(…, muted)
```

```ts
// rerun = 先停旧会话，再经 debug_retry(requestId) 重建 attempt（意图只有身份，没有 program）
rerun: async (projectId, sessionId) => {
  const id = targetId(get(), projectId, sessionId);
  const record = id ? get().sessionsById[id] : null;
  if (!record?.lastLaunch || isProjectLaunchBusy(get(), projectId)) return;
  await retryDebugOperation(get, api, projectId, id);
},
```

---

## 场景：Workspace分槽 + 激活态单源（git status 身份补全）2026-09-26

### 1. Scope / Trigger

- Trigger（issue #2）：worktree 场景下 changes 列表「总是不可见，还可能出现 main 中的内容，
  要手动刷新才恢复」。第一性原理：`git status = f(HEAD, index, workdir)`，linked worktree 的
  这三者全都独立（只共享 object DB）⇒ 一个 project 在 git 语义下是 **1 + N 个Workspace**。前端
  当时只有 per-project 一个 `changed_files` 槽 + 一个 per-project version 计数，两个单元共槽
  必然互相覆盖；worktree 又没有权威生产者，于是「不刷新就不动」。
- Scope：`shared/utils/workspaceRef.ts`（身份）、`shared/store/projectStore.ts`（`statuses` 分槽 +
  唯一写入口）、`shared/store/workspaceStore.ts`（激活态单源）、`app/hooks/useVisibleWorkspaces.ts`
  （可见集合唯一发送端，C4）、`features/git/utils/gitStatus.ts`。

### 2. Signatures

```ts
// shared/utils/workspaceRef.ts —— key 的唯一产出/反解处（与 Rust WorkspaceRef::key() 双端 golden 对齐）
export const WORKSPACE_KEY_SEP = '\u0000';
export type WorkspaceKey = string & { readonly __workspaceKey: unique symbol };
class WorkspaceSession { get key(): WorkspaceKey; static of(projectId: string, worktreePath: string | null): WorkspaceSession }
export function parseWorkspaceKey(key: string): { projectId: string; worktreePath: string | null };
// 单元工作树根（= Rust WorkspaceRef::work_dir()）：事件相对路径的归一基准，主仓回落项目登记路径
export function workspaceRootOf(workspaceKey: string, projectRoot: string): string;

// shared/store/projectStore.ts
statuses: Record<string, WorkspaceStatus>;                    // 缺失 = 未知，不是「无变更」
applyStatus: (snapshot: WorkspaceStatus) => void;             // 唯一写入口，内含 per-key version gate
invalidateStatus: (workspaceKey: WorkspaceKey | string) => void;   // 切走 / unwatch 时作废
export function selectEntries(state, workspaceKey): FileChange[] | undefined;  // undefined = 未知

// shared/store/gitStore.ts —— 键 = WorkspaceKey（单元身份），无 source/connection 前缀
aheadBehind: Record<string, AheadBehind>;                // 键 = WorkspaceKey（结构类型是 string）
setAheadBehind: (workspaceKey: string, info: AheadBehind | null) => void;

// shared/store/workspaceStore.ts —— 只有 byProject，没有任何全局镜像
byProject: Record<projectId, { activePath: string | null; activeBranch: string; opened: CheckoutEntry[] }>;
// 「当前视图单元」的唯二派生点（React 形态 / 命令式形态）
export function selectActiveWorkspaceKey(state, projectId: string | null | undefined): WorkspaceKey | null;
export function activeWorkspaceKeyOf(projectId?: string | null): WorkspaceKey | null;

// features/git/utils/gitStatus.ts
export async function refreshWorkspaceStatus(workspaceKey: WorkspaceKey | string): Promise<void>;
export function createDebouncedStatusRefresh(ms: number): { schedule(workspaceKey, run): void; clear(): void };
```

### 3. Contracts

1. **身份单源**：`WorkspaceKey` 只能由 `WorkspaceSession#key` 产出、只能由 `WorkspaceSession.fromKey` 反解。任何调用点手拼
   `` `${projectId}\0${wt}` `` 或自行 `split('\0')` = 同一身份的第二种表示，必然与后端漂移。
   刷新目标必须是 `WorkspaceKey` 入参，**禁止**「projectId + 现取全局镜像的 worktreePath」。
2. **一格一单元**：status 按 `workspace_key` 分槽。跨单元的数据共享只允许发生在**投影**上
   （主仓单元的 branch 投影进项目卡片 `git_info.current_branch`，写者唯一）。
3. **唯一写入口 + 单一闸门**：`applyStatus` 是 `statuses` 的唯一写者，闸门只有一条规则
   `version <= prev ⇒ 丢弃`（同一 key 内比较）。禁止 `version === 0 恒放行`、禁止
   `allowEqual` —— 后端两条生产者（push worker / pull 计算）的 `version` 由注册表统一盖章，
   恒有意义，前端不需要也不可能「遇到无语义版本就放行」。
4. **未知 ≠ 空**：槽位缺失或 `invalidateStatus` 后，消费端必须渲染加载/空态（`ChangesList` 的
   `unknown` 形态），不得沿用上一个单元的数据、也不得把空数组当「工作区干净」的断言。
5. **激活态只有一个真源**：`workspaceStore.byProject[projectId]`。全局
   `activeWorktreePath / activeWorktreeBranch / openedWorktrees` 镜像字段已删除 —— 镜像需要有人
   同步，而「谁在看」这件事一旦有两份表示，就会有两份不一致的视图。
6. **可见集合只有一个写者，且形态是声明式 reconcile**（C4）：只有 `app/hooks/useVisibleWorkspaces.ts`
   会向后端声明「现在谁可见」——一个 effect、一次 `set_visible_workspaces(hotSet)`；用户动作
   （点 worktree、切回主仓）只写激活态。后端的语义是**收敛**：挂载集合内的单元、释放集合外已
   挂载的单元（同一次调用、同一临界区内完成，不是「挂一个踢一个」）。

   - **热集合 = 内容可见性**：当前视图单元。停靠面板都渲染当前单元，所以集合恒为 1 元素；形状
     保留集合（多面板同时展示两个不同 Workspace 才是 2，见任务 prd 的开放问题）。
   - **发送去重判据 = `WorkspaceKey` 排序后的字符串签名**。**禁止**按对象 / 数组身份去重 ——
     集合每次渲染都是新对象，那等于「永远变了」（`hook-guidelines.md` 常见错误 5）。
   - **没有重试环、没有记账**：`pending`（挂载已成立、首快照在途）⇒ 什么都不做，读路径
     （C1 起读永远给得出答案）与 `git-status-snapshot` 推送会收敛；`failed` ⇒ 一条
     `logFrontendError`（不弹用户可见错误）。**禁止**引入 `requestedIntent` / `inflightMount` /
     `retryTick` 类「我请求过谁 / 后端挂了谁」的变量 —— 那是后端资源状态的影子副本（红线 17，
     护栏 `check_frontend_resource_mirror`）。
   - **判死点**：激活单元从清单消失 ⇒ 回落主仓只由「用户动作」（`useWorktreeListActions` 的
     `clearActiveWorkspace`、切项目）与「清单读取」（`useSessionBootstrap` 恢复、
     `useRefreshGitInfo` 刷新 → `fallbackToMainIfWorkspaceGone`）触发。**禁止** render-time 逐渲染
     比较 `git_info.worktrees`（两处判死互抖是 2026-09-28 的既成事故，C4 已删掉那个 effect）。

   **机制与实现取舍**见 `app/hooks/useVisibleWorkspaces.ts` 的 docstring（本规则只留判据与禁令 ——
   同一条理由写两遍，改一处必漏另一处）。把 `WorkspaceKey` 写进日志/提示一律走
   `workspaceKeyLabel` —— 键含 NUL 分隔符，直接插值会让日志文件被判成二进制（`file(1)` 报
   `data`，检索与轮转一并失效）。
7. **ahead/behind 的键就是 `WorkspaceKey`**（无 `{source}:{connectionId}` 前缀）。复合键 helper
   `aheadBehindKey(kind, entryId, projectId)` 已退役（护栏 `RETIRED_FRONTEND` 按符号钉）。
   **Why**：同一份数字曾有四种键约定 —— 写侧 `{kind}:{distro|host}:{unit}` 与
   `{kind}:{host}:{port}:{projectId}`，读侧 `local:{projectId}` 与裸 `aheadBehind[projectId]`；
   读侧永远拼不出写侧的键 ⇒ `BranchStatusBarWidget` 的徽标恒空、主仓行显示的是**激活单元**的数字。
   而 `project.id` 已是 UUID（`ProjectManager` 生成）、`WorkspaceKey` 已全局唯一 ⇒
   `{source}:{connectionId}` 维度纯冗余，且三个调用点各用一种 connectionId 约定（`distro` /
   `${host}:${port}` / `host`），只制造漂移。**How to apply**：写侧四个触发时机
   （`useRefreshGitInfo` / `useLocalProjects` / `useGitStatusEventsSync` / `useAheadBehindSync`）
   是**同一事实的不同时刻**，键必须同形；读侧一律 `aheadBehind[WorkspaceSession.of(projectId, unitPath ?? null).key]`，
   `unitPath` 取自 store selector（`selectActiveCheckoutPath`）。
8. **激活单元 key 只有一个派生点**：`selectActiveWorkspaceKey(state, projectId)`（React 形态）/
   `activeWorkspaceKeyOf(projectId?)`（命令式形态）、`useActiveWorkspaceKey(projectId)`（渲染期形态），
   都在 `workspaceStore.ts`。任何文件直读 `.byProject[...].activePath` 即违规
   （护栏 `STORE_STATE_ACCESS_RE` 钉住）—— 判据拦的是
   **形态**而非字段名，因为「别处再手写一遍 `activeWorkspaceSession(pid).key`」
   正是下一次分叉的入口（`projectId` 为空时还会产出 `'\u0000'` 这种谁也匹配不上的键）。渲染期直读
   还会停在旧值（非响应式）。
9. **`file-changed` / `file-tree-changed` 的路径基准 = 单元工作树根**：载荷是
   `{ workspace_key, project_id, paths | dirs }`，路径**相对该单元工作树根**（后端
   `strip_prefix(repo.work_dir_pathbuf())`，失败才回退绝对路径）。消费侧的归一基准必须由
   `workspaceRootOf(workspace_key, projectRoot)` 给出 —— 主仓单元回落项目登记路径，linked worktree 用
   后端回传的 canonical 路径；**禁止用 `project.path`**：worktree 视图下工作树文件的相对路径
   拼到主仓根 ⇒ 同文件判定恒不命中 ⇒ HTML 预览 / 浏览器 auto-refresh 静默不再刷新。
   同理，**事件载荷形状本身是契约**：`git-changed` 已从裸 `project_id` 字符串改为
   `GitChangedEvent{workspace_key, project_id}`，仍按 `useTauriEvent<string>` + `payload !== projectId`
   比较的消费点会「对象 ≠ 字符串」恒早返回 ⇒ 整条通道静默死亡（不报错、不留痕）。事件名与载荷
   类型一律取自 `shared/events.ts` + `shared/types`，禁止手写 `listen<string>`。
10. **`statuses` 只能经 selectors 读（消费端不摸内部表示）**：`selectStatus` / `selectEntries` /
    `selectBranch` / `selectHasStatus`（均在 `projectStore.ts`）。生产代码里 `.statuses` 直读或
    解构 `{ statuses }` 即违规（护栏 `check_workspace_identity` 判据 7，白名单仅 `projectStore.ts`）。
    **Why**：字段是 store 的内部表示，公开它就等于让每个消费者都耦合到「容器形状 + key 拼法 +
    缺失 = 未知语义」；selector 是追加式约定（可绕过），判据才是排他式机制。**How to apply**：
    需要按**多个 key** 取值（循环里不能订阅 hook，如 worktree 侧栏为每个 worktree 取条目）用
    `useProjectStore(useShallow((s) => keys.map((k) => selectEntries(s, k))))` —— 精确到「本列表
    这些单元」，别的单元 / 项目的快照不触发重渲；存在性判断用 `selectHasStatus`（区分「未知」与
    「已知且干净」）。
11. **列表行数字的来源 = 同一个快照，按单元读**（`↑N` 待 push 提交数等）：行组件的 props
    由 **adapter** 提供（`ProjectGitSection` / `ConnectionProjectCard` 已接 `gitStore`），
    **展示组件不得读 store / `invoke`**（`component-guidelines.md` 的「展示组件 + 数据 adapter
    跨域复用模式」）。键 = `WorkspaceSession.of(projectId, unitPath ?? null).key`，
    `unitPath` 取自 `useActiveWorkspaceKey(projectId)`——与 local 行逐字同一条规则，
    **禁止**另造 worktree 专属通道，也禁止把 adapter 层逻辑下沉到行组件。
    **未知（store 无该键）⇒ `undefined` 不渲染**，不得折算成 `0`。
12. **快照只承载廉价且必得的派生值**：`entries` / `branch` / `ahead` / `behind` 与快照**同批同
    版本**产出（`GitStatusSnapshot`），行级 `+A/−D`（`git diff --numstat`）**不进快照**——
    它由 G4 有意移出 status 热路径，正确出口是按需的 `get_changed_files_diff_stats`
    （Git 面板内使用，不回写 store）。**禁止**在消费侧对 `entries[].additions/deletions` 求和
    当行级统计：porcelain 不产出行数（`parsers/status.rs` 恒 0），那是恒空的死码通道
    （栈侧同款契约见 `backend/git-domain.md`）。
13. **异步响应落地前必须做单射取代判定（`requestId` / 序号），且号源不得在清空时归零**：
    store 自己的 async handler（如 `searchStore.run`）在 `await` 前后可能已被更晚的请求（新查询 /
    **切单元**）取代。此时旧响应携带的是**另一个根**下的相对路径，写进去就是把别的单元的文件
    当成本单元的事实（与红线 12 同族的「基准错位」形态，只是出现在异步路径上）。
    - **判据**：`if (get().requestId !== requestId) return;` —— 成功与**失败**两条分支都要判
      （旧请求的 reject 不得把新单元的搜索报成 `error`）。
    - **号源约束**：`clear()` **不得**重置单调计数器。否则切单元后的新请求**重用旧 id**，
      两个请求不可区分，陈旧响应照样能写进去（实测：切 A→B 后 A 的迟到响应污染 store）。
    - **与 §3 契约 3（后端 version 闸门）的分工**：后端 version 管「同一 key 内新老」，
      本条的 `requestId` 管「同一发起者在飞请求的取代」—— 两者不可互代。
    - **与已退役的「2026-08-07 generation Map」的区别**：那里是前端自造 per-project 身份
      （错），这里只是**单次请求的代际**（与身份无关，不回退成第二份身份表示）。
    **回归测试**：`searchStore.test.ts` —— 发起 A → `clear()` → 发起 B → 再 resolve A，断言
    A 的路径**不得**出现在结果里（临时删掉 `requestId` 判定必须 RED）。

14. **点侧栏里的一行 = 切**项目**+ 切单元**（2026-11-18）：侧栏列出所有项目的单元与会话，
    只切单元就会出现「tab 在 B 的 tab 空间里被激活、中心视图还停在 A」——用户报的就是
    「点了没反应」。判据只有一处：`features/live-sessions/utils/activateUnit.ts`（会话行与
    团队行三个动作共用），两条硬约束：
    - **项目相同 ⇒ 不切**。切项目的唯一序列（`ProjectActionsContext.onSelectProject` →
      `useCrossTypeSelection.handleSelectProject`）会**清掉所有项目的激活单元**，local 分支
      再清一次目标项目并回主仓 —— 对已激活项目重跑它是纯破坏（把用户刚点的工作树单元清回主仓）；
    - **单元在切换序列结算之后落回**。`onSelectProject` 是 `async` 而类型曾是 `=> void`，
      「先 select 后 set」今天成立只是因为它第一个 `await` 落在所有变更之后。类型已放宽为
      `void | Promise<void>`，调用侧 `Promise.resolve(...)` 后接续 —— 否则任何一天有人在序列
      中间插一个真正的 `await`，单元就会被清回主仓，而症状只是「点了没落到那个工作树」。

    能力的**来源分两种形态，都是必填不给默认值**（静默降级成「只切单元」正是这个缺陷本身）：
    树内消费者用 `useProjectActionsContext()`（缺 provider 抛错）；`App.tsx` 里的组合根装配
    （`useDockBarOpenTab` → `useActivateSession`）在 provider **树外**，任何 `useContext` 首帧
    即抛，所以它由 `useAppShell()` 的 `projectActionsValue.onSelectProject` **入参注入**。

    上下文模块住在 `shared/contexts/ProjectActionsContext.tsx`（不是 `features/project/`）：
    `live-sessions` 要用它而 `project` 又渲染侧栏子树，从 feature 门面取会成环
    （`import/no-cycle` 实测命中）；`features/project/ProjectContext.tsx` 保留为 re-export 门面。


### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 | 错误处理 |
|------|------|------|---------|
| 首个快照到达 | `applyStatus(v1)` 且槽位空 | 写入槽位 | — |
| 乱序/回退 | `applyStatus(v2)` 后再来 `v2` 或 `v1` | 丢弃，槽位不变 | 静默 |
| 另一单元的高版本 | A 已有 v9，收到 B 的 v1 | B 的槽写入 v1 | — |
| 切换单元 | `invalidateStatus(oldKey)` + 新单元尚未推送 | 旧槽删除、新槽 `undefined` | 渲染加载态 |
| 刷新失败 | `getWorkspaceStatus` reject | **不动槽位**（不写空列表） | `console.error`，由调用方决定是否提示 |
| 非 git 项目 | `project.git_info === null` | 不发任何 git 命令 | — |

### 5. Good/Base/Bad Cases

- Good：主仓 ↔ worktreeA ↔ worktreeB 交替，每格只显示自己单元的条目；未挂载的 B 在侧栏走
  pull 通道，仍然按 key 定址同一张表。
- Base：单主仓项目，行为与改造前一致（多了一层 `WorkspaceSession.of(projectId, null).key`）。
- Bad（都会重新引入本 issue 的症状）：把 `statuses` 又拍平回 per-project；在组件里
  `useWorkspaceStore.getState().activeWorktreePath`（或 `.byProject[pid].activePath`）取当前单元；
  给 `applyStatus` 加「`version === 0` 也放行」的兼容分支；再引入第二个「声明谁可见」的发起点
  （或在前端记账「后端挂了谁」）；给 ahead/behind 再拼一次 `{source}:{connectionId}` 前缀；
  事件消费点用 `project.path` 当相对路径基准。

### 6. Tests Required

- `shared/utils/__tests__/workspaceRef.test.ts`：golden key 形态必须与后端
  `workspace_ref.rs::golden_key_format_matches_frontend_contract` 逐字一致（`'proj-1\0'` /
  `'proj-1\0/srv/app/.worktrees/dev'`）；`workspaceRootOf` 主仓回落 / worktree 取路径。
- `shared/store/__tests__/projectStore.test.ts`：`applyStatus` 拒旧（含同版本）、跨单元互不覆盖、
  `invalidateStatus` 只作废一个。
- `shared/store/__tests__/workspaceStore.test.ts`：`selectActiveWorkspaceKey` / `activeWorkspaceKeyOf` 的
  两个形态同语义、跨项目不串用。
- `app/hooks/__tests__/useVisibleWorkspaces.test.ts`：集合不变不重发（含重渲染）/ 集合变化只发一次 /
  `ready` 写槽位 / `pending` 什么都不做 / `failed` 只记一条 dev 日志且不重发 / 非 git 项目声明空集合。
- `shared/store/__tests__/workspaceStore.test.ts`：`fallbackToMainIfWorkspaceGone` 三态
  （仍在清单 ⇒ 不动 / 不在 ⇒ 回落主仓并作废槽位 / 空清单也算消失）。
- ahead/behind 键契约：`useRefreshGitInfo.test.ts`（键空间里只有单元身份，旧前缀键必须为
  `undefined`；worktree 刷新不碰主仓键）、`git/components/__tests__/BranchStatusBarWidget.test.tsx`
  （**读侧此前无测试，恒空 bug 因此长期无人发现**）。
- 事件基准：`HtmlPreview.test.tsx` / `useBrowserPanelEvents.test.ts` / `useBrowserTab.test.ts`
  各自断言「单元相对路径 + 绝对回退 + 非规范等价形态（重复斜杠 / 尾斜杠）」三种输入都必须命中；
  `useUntrackedDirExpansion.test.ts` 断言**别的单元**的事件不得驱动本列表重拉。
- 护栏 `tools/guards/checks/check_workspace_identity.py`：退役符号 / 镜像属性 / 裸 `.byProject[..]`
  直读 / status 命令出口白名单 / 手拼 key 五类判据，命中即违规且**刻意不配计数台账**
  （要的是永远为零）。植入违规必须红 —— 退化方式不是「忘了」，而是「把旧通道又接回来」。

### 7. Wrong vs Correct

#### Wrong

```ts
// 身份来自全局镜像 + 兼容无语义版本：worktree 视图串主仓内容、pull 覆盖 push
const worktreePath = useWorkspaceStore.getState().activeWorktreePath;
await refreshGitFileStates(projectId, worktreePath);
if (payload.version === 0 || payload.version > prev.version) applyGitStatus(payload);
// 「没有数据」被渲染成「没有改动」
<ChangesList entries={gitInfo?.changed_files ?? []} />;

// 同一份 ahead/behind 有四种键约定 —— 读侧拼不出写侧的键 ⇒ 徽标时有时无
setAheadBehind(aheadBehindKey('wsl', `${host}:${port}`, projectId), ab); // 写
const ab = useGitStore((s) => s.aheadBehind[projectId]); // 读：键空间里没有这个键

// 事件的路径基准取主仓根（worktree 视图下恒不命中 ⇒ 预览/浏览器不再刷新）
const root = useProjectStore.getState().projects.find((p) => p.id === projectId)?.path ?? '';
if (pathsContainFile(root, event.paths, filePath)) reload();
// 载荷形状没跟：对象与字符串永不相等 ⇒ 整条通道静默死亡
useTauriEvent<string>(GIT_CHANGED_EVENT, (payload) => {
  if (payload !== projectId) return;
});
```

#### Correct

```ts
// 身份由入参给出，闸门只有一条规则，未知与空是两种界面形态
const workspaceKey = activeWorkspaceSession(projectId).key;
await refreshWorkspaceStatus(workspaceKey);
useProjectStore.getState().applyStatus(snapshot); // 内部：version <= prev ⇒ 丢弃
const status = useProjectStore((s) => selectStatus(s, workspaceKey));
<ChangesList entries={status?.entries ?? []} unknown={status === undefined} />;

// ahead/behind 的键 = 单元身份本身；写侧四个时机同形，读侧经唯一派生点取
setAheadBehind(snapshot.workspace_key, ab); // 写
const unitKey = useWorkspaceStore((s) => selectActiveWorkspaceKey(s, projectId)); // 读
const ab = useGitStore((s) => (unitKey ? s.aheadBehind[unitKey] : null));

// 事件的归一基准与产出侧同源（单元工作树根）
if (pathsContainFile(workspaceRootOf(event.workspace_key, projectPath), event.paths, filePath)) reload();
// 载荷类型跟着契约走
useTauriEvent<GitChangedEvent>(GIT_CHANGED_EVENT, (payload) => {
  if (payload.project_id !== projectId) return;
});
```

---

## 场景：文件 Rename 与稳定 tab 实例身份 2026-12-14

### 1. Scope / Trigger

- Trigger：文件树里重命名一个**已经打开**的文件后，编辑器 tab 仍显示旧文件名；进一步发现 tab 身份与文件路径被耦合在同一个字段里。
- Scope：`shared/utils/fileRef.ts`（`FileRenamePlan` / `rewriteFilePath`）、`shared/utils/fileTabIdentity.ts`、
  `shared/store/editorStore.ts`（`migrateFileTabPaths`）、全部「打开文件」入口、`app/dock/wrappers/FilesPanelWrapper.tsx`、
  `app/file_rename.rs`（后端编排）、`dap/breakpoints/migration.rs`。

### 2. 第一性原理：两个身份必须分开

```text
Tab 实例身份   tab.id               opaque，创建后不变（布局 / React key / 快照 / 回写登记键）
文件资源身份   (WorkspaceSession, FileRef(filePath))   文件读写 / LSP / Git / 断点
```

历史实现用 `getTabId(tabKey, filePath)`（`${tabKey}:${filePath}`）同时承担两者，于是「文件改名」被
实现成「tab id 改名」。代价是结构性的：

- 布局 `tabIds` 必须跟着重写（多一份要维护的映射）；
- `FileViewer` 用 `tab.id` 当 React key ⇒ 改名即卸载重挂**非受控** CodeMirror，未保存文本 / 选区 / 滚动全丢；
- 视图快照按 `(tabKey, tabId, variant)` 缓存 ⇒ 改名即换槽；
- flush 注册、insert port、层级投影全部按 tab id 登记 ⇒ 改名即全失效。

因此 `tab.id` **不得编码路径**，文件 Rename 只迁移资源地址。

### 3. Contracts

1. **稳定 id 铸造点唯一**：`createFileTabId()`（`shared/utils/fileTabIdentity.ts`）。`getTabId` 已删除，
   生产代码不得再按路径推导 tab id。
2. **同文件判定唯一**：`findFileTabByPath(tabs, workspaceRoot, filePath)`（内部 `sameFile`）。
   所有「打开文件」入口（文件树 / quick-open / history / LSP / DAP 源码 / 终端与任务链接 / agent 链接 / Save As）
   必须先经它去重，命中后用 `existing.id`，不得字符串等值或 `endsWith`。
3. **Rename 是资源迁移，不是实例迁移**：`editorStore.migrateFileTabPaths(tabKey, plan)` 在**单次 `set`**
   内只改 `data.filePath` / `data.fileName` / `title`；`tab.id`、`editorLayout`、`content`、`savedContent`、
   `contentRevision`、`isDirty`、`externallyModified`、`isUntitled`、`readOnly`、`virtualUri` 全部原样。
   目标 FileRef 与另一条**未受影响** tab 冲突时整次失败且不写任何 tab（原子性）。
4. **路径重写唯一**：`rewriteFilePath(plan, filePath)`（`fileRef.ts`）。只作用于 fs FileRef（`jdt:` / `dap-source:`
   返回 null），目录按**路径段边界**匹配（`/src/a` 不命中 `/src/abc`），形态保持（相对进相对出）。
5. **顺序**：后端 Rename 成功之后才允许迁移 tab。失败时 tab / 断点 / 布局一律保持原状。
6. **目标存在即冲突**（VS Code 语义）：普通 Rename 不覆盖目标文件或目录，后端 Local / WSL / Remote 三端
   一致返回 `AppError::Conflict`。前端在调后端前可做 FileRef 预检（目标已作为 tab 打开），那是防御，
   不是另一套用户语义。
7. **断点跟着资源走**：后端 `app/file_rename.rs` 在一次 IPC 内完成「文件系统改名 + 断点路径迁移」；
   断点按行合并（目标 stale 独有行保留，源同一行优先），行号 / `enabled` / 全局 `muted` 不变。
   前端成功后只经 `useDebugStore.loadBreakpoints(projectId)` 重读快照 —— **禁止**在前端手写 breakpoint map。
8. **事件边界**：不通过 `file-tree-changed`（只带目录，无 old→new 映射）推断外部 Rename。

### 4. Validation & Error Matrix

| 场景 | 预期 | 错误处理 |
| --- | --- | --- |
| 单文件 Rename，tab 已打开 | title / fileName / filePath 更新，tab.id 与 layout 不变 | 无 |
| 目录 Rename | 后代 tab 按后缀迁移；目录外 tab 不动 | 无 |
| 目标路径已存在 | 后端 `Conflict`，什么都不改 | 通知要求换名 |
| 目标已作为 tab 打开（文件不存在） | 前端预检拒绝，不发 IPC | 通知要求换名 |
| 后端失败 | tab / 断点 / 布局保持原状 | 通知错误 |
| 迁移时 FileRef 冲突（并发 stale） | 整次迁移失败，不写任何 tab | 抛可读错误（磁盘已改名，指引重开） |
| **该 Workspace 没有 tab 空间**（文件从未打开） | 迁移返回 `no-space`，**改名照常成功** | **不通知**（没有 tab 需要更新） |
| 同一文件两种路径形态打开 | 命中同一 tab（`findFileTabByPath`） | 无 |

**`no-space` 不是失败**（2026-12-14 实测）：`migrateFileTabPaths` 在该 Workspace 没有 tab 注册表时返回
`{ ok: false, reason: 'no-space' }`，语义是「没有任何 tab 需要更新」—— 这正是「改名一个从未打开过的
文件」这一最常见路径。调用方**不得**把「非 ok」一律当错误：只有 `reason === 'conflict'` 才是真失败
（磁盘已改名但新地址被另一条 tab 占用，那条 tab 仍指向不存在的旧路径，必须指引重开）。
反例形态：把两者合并成一个 `if (!migration.ok) throw` —— 于是每次改未打开的文件都弹
「the editor tabs could not be updated. Reopen it.」的假失败，用户看到的是「改名成功却报错」。
回归：`FilesPanelWrapper.rename.test.tsx` 的「文件没有打开的 tab：改名成功且不报错」。

### 5. Good / Base / Bad

- Good：打开 `a.ts`（脏）→ 改名 `b.ts` → tab 位置 / id / 未保存文本 / 选区不变，标题与保存目标变成 `b.ts`。
- Base：目标已存在 → 改名失败，两个文件与全部 tab 原样。
- Bad：改名时换 tab id（布局跟着重写、编辑器重建、断点留在旧路径）—— 本任务消灭的形态。

### 6. Tests Required

- `shared/utils/__tests__/fileRef.test.ts`：`rewriteFilePath` 精确 / 目录递归 / 相邻前缀 / 虚拟 FileRef。
- `shared/utils/__tests__/fileTabIdentity.test.ts`：稳定 id 形态、按 FileRef 命中（含相对/绝对混用）。
- `shared/store/__tests__/editorStore.test.ts`：`migrateFileTabPaths` 全字段保持 + 冲突原子失败。
- `app/dock/wrappers/__tests__/FilesPanelWrapper.rename.test.tsx`：真实接线级（单文件 / 目录 / 脏 tab / 失败零写入 / 目标已打开 / 断点重载 / **未打开的文件不报错** / **真冲突仍报错**）。
- `editor/hooks/__tests__/useEditorViewSnapshot.rebind.test.ts`：Rename 后视图不重建、identity 重绑。
- Rust：`path_ops` 目标冲突、`breakpoints::migration` 段边界与按行合并、`app/file_rename` 顺序与失败策略。

---

## 场景：Tab 身份模型（按 Workspace 值对象寻址）2026-10-10

### 1. Scope / Trigger

- Trigger：`Tab.projectId: string` + `addTab(spaceKey, tab)` 让「键」可被调用方指定、身份是
  未类型化的裸 string。事故实证：点击 agent 时 `tabKey`（复合 `WorkspaceKey = projectId\0wt`）
  被写进 `tab.projectId`，激活后 `check_agents_installed` 收到 37 字节（尾随 NUL）id → 后端
  精确匹配失败 `Project not found`。diff tab 修过一次同类回归，agent tab 原样复发 —— 点修无效。
- Scope：`shared/utils/workspaceRef.ts`（**唯一概念模块**：身份词汇 + 铸造点）、`shared/types/tab.ts`
  （`Tab.scope`）、`shared/store/editorStore.ts`（`addTab` 构造律）、`shared/types/git.ts`
  （`DiffSource`）、全部 tab 创建 / 消费点。`shared/types/workspace.ts` shim **已删除**（不再有 `types → utils` re-export 反转）。
- 第一性原理：身份只有三种形态，键是身份的**派生索引**不是身份本身；「键 A、tab 身份 B」的
  不一致必须在构造上不可能（非法状态不可表示），而不是下游检测。

### 2. Signatures

```ts
// shared/utils/workspaceRef.ts —— 身份词汇的唯一正文（含 key 材质，护栏白名单文件）
export const WORKSPACE_KEY_SEP = '\u0000';
export type WorkspaceKey = string & { readonly __workspaceKey: unique symbol };
export type ProjectId = string & { readonly __projectId: unique symbol };

export class WorkspaceSession {
  private constructor(readonly projectId: ProjectId, readonly worktreePath: string | null) {}
  static of(projectId: string, worktreePath: string | null): WorkspaceSession; // '' / 空白 → 主仓
  static fromKey(key: string): WorkspaceSession | null; // 反解：日志 / golden / wire 边界
  get key(): WorkspaceKey; // 唯一铸造点（≡ Rust WorkspaceRef::key()），惰性缓存
}

export const APP_TAB_SPACE_KEY = '__app__';
export function tabSpaceKeyOf(scope: TabScope): string; // 'workspace' → session.key；'app' → __app__
export function tabProjectId(tab: Tab): ProjectId | null; // 项目粒度投影；app 空间 → null
export function tabWorkspaceSession(tab: Tab): WorkspaceSession | null;

// shared/types/tab.ts
export type TabScope =
  | { kind: 'workspace'; session: WorkspaceSession }
  | { kind: 'app' };
export interface Tab { id: string; scope: TabScope; title: string; data: TabData }
// 注意：无 order 字段 —— 顺序是布局（editorLayout[key].groups[*].tabIds）的职责，
// 唯一派生点 selectOrderedTabIds（editorTabSelectors.ts）。

// shared/store/editorStore.ts —— 构造律：键由 tab 自身推导，调用方无权指定
addTab: (tab: Tab, targetGroup?: EditorGroupId | 'pinned') => void; // 内部 tabSpaceKeyOf(tab.scope)
```

### 3. Contracts

1. **身份词汇封闭**：只允许 `ProjectId`（项目粒度）、`WorkspaceSession`（Workspace 地址值对象）、
   `WorkspaceKey`（只出现在 map/record 键位）。不存在第四种身份表示。
2. **Tab 携带完整领域地址**：`tab.scope` 是唯一身份字段；`TabData` 不再有 `workspace`。
   项目粒度消费读 `tabProjectId(tab)`；Workspace 粒度消费读 `tab.scope.session`。
3. **构造律（键由 tab 推导）**：`addTab` 内部取 `tabSpaceKeyOf(tab.scope)` —— 键与身份不一致
   在构造上不可能。任何「外部传键」重载都不允许存在。
4. **键是投影不是拼装**：`session.key` 是对象属性；散件函数 `WorkspaceSession#key` / 反解
   `WorkspaceSession.fromKey` 已退役（护栏 `RETIRED_FRONTEND` 按符号钉），生产代码零命中。
5. **`__app__` 是 App 节点的合法空间**（`App → Project → Workspace` 层级），用 `{ kind: 'app' }`
   联合分支吸收；字面量只允许出现在 `tabSpaceKeyOf` 实现文件。
6. **Rust 权威**：`WorkspaceRef::key()` 与 `session.key` 双端 golden 逐字一致；后端
   `project_context` 对含 NUL 的 id 返回 `InvalidInput`（不是 `NotFound`），防止身份污染
   被误诊为「项目缺失」。
7. **「投影」与「组装」的判据**：`WorkspaceSession.of(projectId, path?).key` 是**合法投影**当且仅当
   `path` 来自身份源本身（`useActiveCheckoutPath()` / `selectActiveCheckoutPath` / tab 携带的
   `scope.session`）；此时它等价于 `activeWorkspaceSession(projectId).key`（纯形式，避免第二次
   store 读取）。**禁止**的是「按裸 `projectId` 查按单元存的表」或「拿无关分量拼一个键」——
   那才是本场景要消灭的「组装」。非 tab 域（git status / 文件树 / 终端缓存）因手头只有
   `(projectId, worktreePath)`，统一经 `WorkspaceSession.of(...).key` 这一**唯一 mint** 取键。
11. **持有 session 本体的组件下传本体，不传 tabKey 字符串再反解**：`PaneContent` 经
   `requireTabWorkspaceSession(activeTab)`（=`tab.scope.session` 的非空收窄）拿到本体后，
   需要 session 的子组件/hook（如 `useAgentInputRegistration`）收 `session: WorkspaceSession` prop，
   **禁止**只传 `tabKey: string` 再 `WorkspaceSession.fromKeyOrId(tabKey)` 反解 —— 那是同一身份的
   第二种表示，且 `fromKeyOrId` 的宽容分支（裸 id → 主仓）会把传错的键静默归一为主仓，
   worktree 下错配而不报错（2026-10-13 实证，见本任务 `design.md` §8.1 注记 14）。
   `fromKey` / `fromKeyOrId` 只允许出现在 wire 边界（事件载荷、分量解析、日志/golden），
   手头有 `Tab` 对象时一律用 `tabWorkspaceSession(tab)` / `requireTabWorkspaceSession(tab)`。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 |
|------|------|------|
| 主仓 tab | `scope = { workspace, session: of(pid, null) }` | store 键 = `pid\0` |
| worktree tab | `session = of(pid, '/wt')` | store 键 = `pid\0/wt`，按单元隔离 |
| App 设置 tab | `scope = { kind: 'app' }` | 键 = `__app__`，`tabProjectId` = null |
| agent 点击 | 新建 terminal tab | 身份 `session.projectId` 不含 NUL；`check_agents_installed` 收裸 id |
| 空串 worktree | `of(pid, '')` | 归一为主仓（key 与 `isMainCheckout` 同一结论） |
| wire 载荷 | 事件只带 `workspace_key` | 边界经 `WorkspaceSession.fromKey`（唯一 codec） |

### 补充契约（2026-10-10 全链路收口）

8. **`ProjectId` 品牌贯穿身份槽位与源头**：`activeProjectId` / `ProjectView.id` / `WSLProject.id` /
   `RemoteProject.id` / `ProjectListItem.id` / 各 DTO `projectId` 全为 `ProjectId`；`ProjectId → string`
   可赋、反向必须经身份边界。**有意的非身份 `projectId: string` 槽位（不得误品牌）**：
   `editorStore` 的 tab 键形参（名 `projectId` 实为 `WorkspaceKey | '__app__'`）、`useTerminalTabs`
   的键形参、`getProjectBrowserLabel`（名 formatter）、`onboardingApi` 的
   onboarding 键形参、`WorkspaceSession.of` / `mintWorkspaceKey`（入场 mint）。**注意 `terminalCacheKey`
   相反**：它取**真实 `ProjectId`**（`activeProject.id`）构造本地终端缓存键，属身份槽位。
   裸 string 在此类槽位与身份槽位间流动即违规 —— 原事故（tab 键被当 project 身份）正是这一类。
10. **消费端读 `tabs` 必须用 tab 空间键，禁止裸 `projectId`**：`editorStore.tabs` 按 `WorkspaceKey`
    （`id\0…`）分槽。任何 `tabs[projectId]`（裸 id）恒 miss —— 典型症状：worktree 下读到别的单元。派生点唯一：渲染期 `useActiveWorkspaceKey(projectId)`；命令式
    `activeWorkspaceSession(projectId).key`；特定单元（主仓 / 指定 worktree）用 `WorkspaceSession.of(id, wt).key`。
    （`useLocalProjects` / `useProjectSelection` / `useWorktreeActions` / `useEditorAgentActions` /
    `DebugRunButton` / `useFileDrop` / `useBrowserPanelEvents` / `useBrowserTab` / `TerminalView` 已按此收口。）
    **前台 tab 的读侧只有一个派生点** `editorStore.activeTabIdOf(tabKey)`（内部即 `selectActiveTabId`，
    从 `editorLayout` 的激活组派生）；**渲染期**用 `useActiveWorkspaceKey(projectId)` 派生键后同上。
    全局 `activeTabId` 与 `restoreActiveTabId` **已删除**（2026-10-15 单源化）—— 切项目/单元不再需要「恢复」
    任何前台位；调用方也不得再 `setState({ activeTabId })`（该字段不存在，编译期即拦）。
    禁止 `'' as ProjectId` 伪身份（缺值即 `null` + guard；`GitDialog.projectId` 为必填）。

9. **`DiffSource = { workspace: WorkspaceSession; revision: DiffRevision }`**：环境（local/WSL/SSH）
   维度由 `ProjectCommands`（按Workspace构造）承载，**禁止**再进 `DiffSource`；修订维度只有
   `worktree | commit | stash` 三种。远端 worktree 因此获得 `workspace.worktreePath` 维度
   （旧 8-variant 联合缺此维度）。`buildDiffSource` 已删除，构造点用**手头已有的 session**。

### 5. Good/Base/Bad Cases

- Good：worktree 激活时新建 agent/fi/browser tab，键 = `session.key`、tab 身份 = 同一 session，
  后端按裸 `ProjectId` 找到项目。
- Base：主仓单项目，行为不变（键多一层 `\0`）。
- Bad（重新引入根因）：`addTab(spaceKey, tab)` 再出现；`tab.projectId` 槽位复活；
  `projectId: tabKey` 形态；`WorkspaceSession#key` / `WorkspaceSession.fromKey` 被接回；`'__app__'` 散落硬编码。

### 6. Tests Required

- `shared/utils/__tests__/workspaceSession.test.ts`：golden ↔ Rust `WorkspaceRef::key()`、
  `JSON.stringify` 字段白名单（getter 不入 wire）、`fromKey` 往返 / 非法返回 null、getter 缓存、
  空串归一。
- `shared/types/identity.test-d.ts`：品牌互斥负向类型测试（`tsc` 覆盖）。
- `shared/store/__tests__/tabIdentity.test.ts`：8 个 TabData kind 键-身份一致性 + worktree +
  `__app__` + 原事故路径（身份不含 NUL）。
- `tools/guards/tests/test_check_workspace_identity.py`：判据 8（复合键入身份槽位）/ 判据 9
  （`__app__` 单点）/ 退役符号正反例。
- Rust `app_state::tests::project_context_rejects_nul_in_project_id`。
- `editor/hooks/__tests__/useTabManagement.test.ts`：`handleAddTab` 以**真实 `projectId`** 调用
  `addTab`（**不得**传复合 tab 键 —— 撤掉收敛即 RED）；`handleTabAgentClick` 把 tab 键形参收敛为 `projectId`。
- `git/hooks/__tests__/useOpenDiffTab.test.ts` / `useDiffData.test.ts`：`DiffSource` 为
  `{ workspace, revision }` 两字段形态（**环境维度不在其中**）。
- `shared/types/identity.test-d.ts`：`ProjectId` ↔ `WorkspaceKey` 品牌互斥、裸 string 不可赋（`tsc` 覆盖）。

### 7. Wrong vs Correct

#### Wrong

```ts
// 键由调用方指定 + 身份是裸 string：tabKey 可被误当 projectId
useEditorStore.getState().addTab(tabKey, { id, projectId: tabKey, title, order, data });
// 散件拼键（生产）
const key = WorkspaceSession.of(projectId, worktreePath ?? null).key;
```

#### Correct

```ts
// 身份是值对象；键由 tab 自身推导（调用方无从指定）；order 已删除（顺序属布局）
useEditorStore.getState().addTab({
  id,
  scope: { kind: 'workspace', session: activeWorkspaceSession(projectId) },
  title,
  data,
});
// 键 = session.key（投影）；项目粒度消费 = tabProjectId(tab)
```

#### Wrong（已持本体处逆向重建 —— 契约 11）

```ts
// PaneContent 手头已有本体，却只下传字符串，子层再反解：多一层耦合 + 宽容分支静默归一
<AgentChatTabView tabKey={tabSpaceKeyOf(activeTab.scope)} ... />
const session = WorkspaceSession.fromKeyOrId(tabKey); // worktree 下传错键 → 落主仓，不报错
```

#### Correct（本体下传）

```ts
// 本体只解析一次，下传对象；tabKey 仍按需另传（store 键位），但身份只认 session
const tabSession = requireTabWorkspaceSession(activeTab);
<AgentChatTabView session={tabSession} tabKey={tabSpaceKeyOf(activeTab.scope)} ... />
```

---

## 场景：编辑器 tab 前台/顺序单源化（删除 `activeTabId` / `order` 双表示） 2026-10-15

### 1. Scope / Trigger

- Trigger（用户实测缺陷）：**分屏后拖文件复制路径，落到上一个 pane 的输入框而非当前激活 pane**；
  同日实测 Cmd+W 关错 tab。
- 根因（第一性原理）：`editorStore` 用两个数据结构描述同一个「tab 空间」——平铺的
  `ProjectTabs { tabs, activeTabId }`（含 `Tab.order`）与分屏权威的 `editorLayout`。于是**两个事实
  各有两个表示**：「哪个 tab 在前台」与「tab 顺序」。分屏之前两者恰好重合（只有一个组），冗余无害；
  2026-05-13 引入分屏后二者分离。
- 为何必须结构性消除而非补同步：`activateTab` 同 commit 同步了两处、`setActiveGroup` 只改布局 ——
  即从出生起就是**约定**而非**构造**；此后 `splitRight` / `moveToRight` / `moveToLeft` / `unsplit` /
  `pinTab` / `unpinTab` 全部只改布局。让 15 个写 tab 状态的 store 动作各自记得刷缓存 = 概率来源，
  与具体哪个动作漏了无关（`projectActiveTab` 补丁实测仍漏 pin/unpin）。
- Scope：`shared/types/tab.ts`（`ProjectTabs` / `Tab`）、`shared/store/editorStore.ts`、
  **新增** `shared/store/editorTabSelectors.ts`、`shared/types/terminal.ts`、全部前台/顺序读点、
  护栏 `check_terminal_foreground_arbitration`（A5）。

### 2. Signatures

```ts
// shared/types/tab.ts —— 容器只是注册表；顺序/前台都不在这里
export interface Tab { id: string; scope: TabScope; title: string; data: TabData }
// 注意：无 order 字段
export interface ProjectTabs { tabs: Tab[] }
// 注意：无 activeTabId 字段

// shared/store/editorTabSelectors.ts（新增）—— 「tab 空间视图」的唯一读取面
export interface EditorTabSpaceState {
  tabs: Record<string, ProjectTabs>;
  editorLayout: Record<string, EditorSplitLayout>;
}
export function selectOrderedTabIds(state, tabKey: string): string[];   // left → right → pinned → docked.left → docked.right
export function selectOrderedTabs(state, tabKey: string): Tab[];         // 跳过已失效 id
export function selectActiveTabId(state, tabKey: string): string | null;  // 激活组的 activeTabId
export function selectCurrentTabId(state, tabKey: string): string | null;  // 当前 tab：最近激活且存活的 lastTabActivation，否则回落 selectActiveTabId
export function selectActiveTab(state, tabKey: string): Tab | null;       // 前台 Tab 对象
export function hasCenterTabs(state, tabKey: string): boolean;           // 中心画面是否有可渲染 tab（不看 docked）
export function countDockedTabs(state, tabKey: string | null, slot: DockSlot): number;  // 某槽宿主里**可渲染 tab 的条数**（zone 可见性 + 揭示的唯一内容事实；tabKey=null → 0）

// shared/store/editorStore.ts —— 命令式薄封装（内部即 selectActiveTabId）
export function activeTabIdOf(tabKey: string): string | null;
// 已删除：restoreActiveTabId(tabKey) / EditorStoreState.activeTabId / ProjectTabs.activeTabId / Tab.order
```

### 3. Contracts

1. **布局是唯一真源**：顺序 = `editorLayout[tabKey].groups[*].tabIds`（左 → 右 → pinned →
   docked.left → docked.right）；前台 = `editorLayout[tabKey].groups[activeGroupId].activeTabId`。
   **不得再存第二份表示**。
2. **唯一派生点**：所有前台/顺序读取必须经 `editorTabSelectors.ts`（React 用同名 selector，
   命令式用 `activeTabIdOf`）。禁止任何消费侧自读 `tabIds` 拼顺序、或另存「当前 tab」。
3. **pinned 与「前台」正交**（有意保留）：`selectActiveTabId` **只反映编辑器组**，不含
   `pinnedActiveTabId`。`activateTab(pinnedTab)` 只置 `pinnedActiveTabId`；pinned tab 不可关、
   Cmd+W 从不命中它（与今日行为一致）。
   **「当前 tab」另有一个派生点 `selectCurrentTabId`**（2026-12-24）：`lastTabActivation` 指向
   本空间且仍存活的 tab 优先（中心 / dock / pinned 皆可），否则回落 `selectActiveTabId`。
   插入端口 `isActive()` 与「插入当前」仲裁消费它 —— 只用 `selectActiveTabId` 会把右侧 dock
   里的 agent-chat / 终端（`docksNewTabs: true` 默认停靠右栏）误判为非激活，表现为「明明在用
   却提示没有可插入的输入框」。
4. **不变量 I1**：有 tab 的空间必有 layout，且 `left.tabIds ∪ right.tabIds ∪ pinnedTabIds ∪
   docked.left ∪ docked.right` 恰好枚举该空间的 tab。`addTab` 是唯一 tab 创建入口 → 由构造满足。
   `useEditorGroupLayout` 与 `editorStore` 的缺-layout 分支是纯防御（生产中不可达），缺 layout 时
   前台降级为 `null`（不抛）。
5. **顺序语义变更（有意）**：仲裁按**视觉顺序**取首个，而非创建序 —— 拖拽重排后插入落点随之改变。
6. **顺序不需要 `sort`**：顺序直接来自布局数据，消费方**不得**再写 `sort((a,b) => a.order - b.order)`
   （护栏 A1 在 terminal/browser/status-bar 域内拦）。
7. **错误不可表示才是根治**：删字段后，`existing.activeTabId = ...` 编译不过 —— 这是选择
   「删字段」而非「加同步 helper」的唯一理由。
8. **形态判据也从布局派生**：某个 surface「有没有东西可渲染」（`ProjectView` 的编辑器 / 引导页、
   `DockTabHost` 的宿主）= **该 surface 的组里还有存活 id**（布局给归属与顺序，注册表裁定存活）。
   禁止用注册表数量当判据（`tabs[tabKey].tabs.length`）：停靠后注册表非空而中心组为空，表现是
   空 panes 顶掉引导页（2026-11 P4 实测）；同理，布局残留已关闭 tab 的 id 也不算可渲染。
   判据实现：`hasCenterTabs`（中心）/ `countDockedTabs`（槽位宿主，返回**条数**）—— 两者共用
   `liveIdsOf` + `liveIdCount`（`editorTabSelectors.ts` 内的唯一实现）；宿主读取面 `useDockedPane`
   按同一口径（布局给顺序、注册表裁定存活）跳过幽灵 id。
   返回条数而不是布尔是**同一事实的更细形式**（不是第二个判据）：可见性只需 `> 0`（由
   `isZoneRenderable` 内部决定一处），揭示还需要 `1 → 2` 可观测（见第 9 条）。

9. **zone 级形态判据（P5，2026-11-03）：容器可见性从内容派生**。`zone 渲染 = 展开 ∧ 前台视图
   有内容可渲染`，唯一实现是 `shared/dock/zone.ts` 的 `isZoneRenderable`（前台是谁的唯一派生点是
   同文件的 `zoneFrontView`）：
   - 无状态面板「有内容」恒真 ⇒ 既有行为不变；槽位宿主 = `countDockedTabs(state, tabKey, slot) > 0`
     （该判断**只在 `isZoneRenderable` 内部**出现一次；内容事实由 `AppShell` 经
     `useDockTabHostContent` 注入 `tabHostTabCounts`，layout 层不 import tab 域、也不做布尔映射）；
   - **禁止把「宿主空不空」写回 store**（`setSlotExpanded(false)` 等）：持久化的 `zones.expanded`
     会比不持久化的 tab 活得更久，正是「空岛 + 解释文案」的成因（D7 已退役）；
   - `host: 'none'` 的视图（Library / 种类级入口）只有落位没有 zone 内容 ⇒ `DockZone` 的渲染列表
     与前台回落一律走 `zoneHostedViews` / `zoneFrontView`，**不得**再用「registry 里有没有 component」
     当过滤器（Library 有组件但不是 zone 面板）或自写 `views.includes(activeView) ? … : views[0]`。
   - 规格与场景：「空宿主不占位」的验收面是 `shared/dock/__tests__/zone.test.ts`（纯函数）、
     `layout/dock-layout/__tests__/DockLayout.test.tsx`（接线：zone 宽度 = 0%）与
     `DockTabHost.test.tsx`（空即渲染为空、关光不写 intent）。
   - **内容到达即前置（P6，2026-11-03）：揭示也由 app 层承担，宿主零布局写入**。「某槽宿主的
      可渲染 tab **条数增加**」时，该槽要被激活并展开 —— 否则自动停靠（Action Menu / 侧栏点会话 /
      history 恢复，只经 `addTab` 问种类策略 `docksNewTabs`）会把 tab 建在**收起的槽**里，tab 存在
      但看不见。
      - **唯一实现**：`app/hooks/useDockTabHostReveal`（`AppShell` 装配），入参就是上面那个内容事实
        `useDockTabHostContent()`；只在 **`counts[slot] > prev[slot]`**（到达 = 条数增加）上
        `activateView(tabHostView(slot))`，初值取当前值（挂载时不触发），两槽同一规则（遍历 `DOCK_SLOTS`）。
        不变 / 减少一律不动 —— 关 tab 不得把用户收起的槽重新打开。
      - **判据是条数而不是布尔**（P6-2b 转正）：布尔只有「假 → 真」一次跃迁，漏掉最常见的一击 ——
        槽已折叠且已非空（1 条）时再自动停靠一条（2 条），没有跃迁可观测，那次点击静默无反应。
        计数与可见性判据读的是**同一个事实**（`countDockedTabs`），不要同时维护布尔与计数两份。
      - **workspace 边界不构成到达**：内容事实同时携带当前 `WorkspaceKey`。workspace key 变化时，
        `useDockTabHostReveal` 只更新上一帧基线，不调用 `activateView`；目标单元已有 docked tab 是
        内容投影变化，不代表用户刚打开了该 tab。切换后同一 workspace 内的计数增加仍正常揭示。
      - **揭示会退出 Library**：`dockStore.activateView` 的既有语义（打开任何 dock 面板即退出全宽
        中心视图）不变。要改就改 `activateView` 的语义，不得在这条路径上加分支。
      - **为什么不在宿主组件里**：`DockTabHost` 只在「槽展开 ∧ 自己是前台」时挂载（`DockZone` 对收起的
        槽 `return null`）—— 写在宿主 effect 里的揭示在槽收起时永远不执行。宿主因此只读布局、渲染内容，
        **不写任何布局**。
      - **禁止**在 `registerTabSurfacePolicy` / `registerNewTabDockPolicy` 的 updater 内写 `dockStore`：
        那段回调跑在 `editorStore.addTab` 的 `set((state) => …)` updater 内部，在纯推导里写另一个 store
        是副作用（updater 重跑会重复触发），也是跨域耦合。
      - 验收面：`app/hooks/__tests__/useDockTabHostReveal.test.ts`（0→1 揭示 / **1→2 仍揭示** /
        2→1 与关光不动 / 挂载不揭示 / 真实缺陷路径 —— 槽收起时 `addTab` 自动停靠仍揭示 / 左槽同规则）。

### 4. Validation & Error Matrix

| 场景 | 输入 | 预期 |
|------|------|------|
| 分屏后 `moveToRight(B)` | 拖文件到输入框 | 落 **B**（当前激活 pane） |
| 分屏后 `setActiveGroup('left')` | 拖文件 | 落左 pane 的激活 tab |
| 分屏后 `pinTab` → `unpinTab` | 拖文件 | 仍落正确的编辑器组前台（补丁漏掉的路径） |
| 分屏后 Cmd+W | — | 关闭**当前激活 pane** 的 tab |
| `reorderTab` 把 C 拖到 A 前 | 仲裁「首个终端」 | 按**新视觉顺序**取首个 |
| `activateTab(pinnedTab)` | 组前台 | **不变**（pinned 激活态正交） |
| 缺 layout（防御分支） | 前台读取 | `null`（不抛、不伪造） |

### 5. Good/Base/Bad Cases

- Good：分屏 + 换 pane + pin/unpin 后，拖拽/Cmd+W/仲裁全部跟随布局。
- Base：单 pane 无分屏，行为与改造前一致（前台 = 左组激活 tab）。
- Bad：重新引入 `ProjectTabs.activeTabId` / `Tab.order` / 顶层 `activeTabId`，或用
  `projectActiveTab` 式的「逐点补同步」——下一条新增写点必再漏（护栏 A5 拦字段回潮）。

### 6. Tests Required

- `shared/store/__tests__/editorTabSelectors.test.ts`：顺序（left→right→pinned→docked、跳过失效 id）、
  前台（组内 / 换组 / 缺 layout → null）、**pinned 不影响组前台**、形态判据 `hasCenterTabs`（仅
  docked → false；中心任一组的活 id → true；布局残留已关闭 tab 的 id → false）。
- `shared/store/__tests__/editorStore.test.ts`：AC1（分屏后前台）/ AC2（pin→unpin 后前台）/ AC4
  （`reorderTab` 后 `selectOrderedTabIds` 反映新顺序）。
- `app/hooks/__tests__/closeActiveTabCommand.test.ts`：AC3（分屏后 Cmd+W 关当前 pane 的 tab）。
- `features/terminal/components/__tests__/terminalRouting.test.ts`：仲裁落到正确 pane。
- **变异验证**：把 `selectActiveTabId` 改回「忽略 activeGroupId」/ 把 `selectOrderedTabIds` 改回
  「按创建序排序」，上述用例必须 RED；恢复即 GREEN。
- 护栏 `tools/guards/tests/test_check_terminal_foreground_arbitration.py`：A5（字段回潮）正反例。

### 7. Wrong vs Correct

#### Wrong

```ts
// 第二份表示：分屏 / 拖拽重排后与布局分叉
useEditorStore.getState().addTab({ id, scope, title, order: tabs.length, data });
const active = projectTabs.tabs.find((t) => t.id === projectTabs.activeTabId);
const sorted = [...tabs].sort((a, b) => a.order - b.order);
```

#### Correct

```ts
// 布局唯一权威；派生点唯一
useEditorStore.getState().addTab({ id, scope, title, data });
const active = selectActiveTab(useEditorStore.getState(), tabKey);
const ordered = selectOrderedTabs(useEditorStore.getState(), tabKey);
```

---

## 场景：文件树展开态与目录缓存同槽（「展开即加载」不变量）2026-10-18

### 1. Scope / Trigger

- Trigger：文件树里点开一个目录，chevron 显示已展开、子项一片空白、无 spinner 也无错误红点；
  必须再点一次（先收起再展开）内容才出来。
- 第一性原理：**「目录已展开」与「目录内容已就绪」是同一事实的两个侧面**，必须共享坐标系
  `(owner, dirPath)` 与生命周期。当时展开态是面板组件 `useState<Set<dirPath>>`（只有 `dirPath`
  一个分量），目录缓存 `dirs` / `loadStates` 在 store 里按 `owner = fileTreeOwner(projectId, root)`
  分槽。切项目 / 切 worktree 时 store 惰性丢弃缓存，组件态却跨项目存活 ⇒ 新树里该路径
  「已展开但无缓存」。`store.reset()` 也救不了：唯一调用者 `clearFileView` 在生产里没有调用点。
- 第二性原理：**「确保展开」与「翻转展开」是两个意图**。`locateFile`（定位到某文件）、
  打开 tab 联动、在目录内新建，都要的是「确保展开（幂等）」；只有用户点行才是「翻转」。
  旧实现把两者混为一个 `onExpandDir`，于是重复定位会把已展开的祖先**收起**。
- Scope：`features/file/store.ts`（展开态所有者 + 两个原子动作）、
  `features/file/hooks/useDirExpansion.ts`（展开命令层 + 包链策略）、
  `features/file/hooks/useFilePanelState.ts`（`locateFile` / `startCreating` 的编排）。

### 2. Signatures

```ts
// features/file/store.ts —— 展开态与目录缓存同槽（同一个 owner，同一个 reset）
export function fileTreeOwner(projectId: string, rootPath: string): FileTreeOwner;  // owner 唯一铸造点

interface FileStoreState {
  owner: FileTreeOwner | null;
  dirs: Record<DirPath, FileNode[]>;
  loadStates: Record<DirPath, DirLoadState>;
  expandedDirs: Set<DirPath>;            // ← 与 dirs 同槽，owner 跳变时一起作废

  /** 确保展开（幂等）：已展开则只补内容就绪；不翻转 */
  expandDir(owner: FileTreeOwner, dirPath: DirPath, loader: () => Promise<DirTreeResult>): Promise<void>;
  /** 翻转展开态：仅用户点击；收起不动缓存（再展开零请求） */
  toggleDir(owner: FileTreeOwner, dirPath: DirPath, loader: () => Promise<DirTreeResult>): Promise<void>;
  collapseAll(): void;
}

// features/file/hooks/useDirExpansion.ts —— 展开命令层（含 Java 包链视图策略）
interface UseDirExpansionParams {
  owner: string | null;                                    // 无 owner = 无树，动作全部 no-op
  makeLoader: (dirPath: string) => () => Promise<DirTreeResult>;
  readDir?: (dirPath: string) => FileNode[];               // 包链判定探针
}
// 展开的 UI 层唯一入口；包链策略在此叠加，所有触发点共用
export function useDirExpansion(params: UseDirExpansionParams): {
  expandedDirs: Set<DirPath>;
  expandDir(dirPath: string): Promise<void>;
  expandPathParents(filePath: string): Promise<void>;
  handleToggleDir(path: string): Promise<void>;
  collapseAll(): void;
};
```

### 3. Contracts

1. **同槽不变量**：`expandedDirs` 与 `dirs` / `loadStates` 必须同处 `FileStoreState`、同一个 `owner`、
   同一个 `reset()`。任何「展开态放组件态 + 内容放 store」的组合都是 bug 温床 —— 两个坐标系在
   切项目 / 切 worktree 时必然不同步。`ownerSwitchPatch()` 是这条不变量的唯一落地点，
   `loadDir` 与 `expandDir` 共用它，禁止各写一份。
2. **展开即加载**：写入 `expandedDirs` 的同时必须让内容就绪（已 loaded 或在途）。因此展开态
   **只能**经 `store.expandDir` / `store.toggleDir` 写入，禁止外部 `setState` 展开集合。
   加载失败**不上抛**：store 置 `error`（行尾红点可重试），目录保持展开，由用户决定重试还是折叠。
3. **确保展开 ≠ 翻转**：`expandDir` 幂等（已展开不收起），供 `locateFile` / tab 联动 /
   `startCreating` 使用；`toggleDir` 才翻转，仅供行点击。二者不可互相替代。
4. **包链策略在 UI 层单点**：Java「单子目录链压行」是视图策略（与目录数据无关），**不得**下沉进
   通用 store；但所有祖先展开必须走同一个 `useDirExpansion.expandPathParents`，否则不同入口
   会得到不同视图（历史缺陷：定位走包链、联动不走）。
5. **祖先展开只有一个编排点**：`useDirExpansion` **不监听**激活文件。激活文件联动与定位按钮
   同属「展开到某文件」，若两者各自触发展开，同一级目录会被请求两次（见 §6 与常见错误 13）。

### 4. Validation & Error Matrix

| 情况 | 期望行为 | 判据 |
| --- | --- | --- |
| 首次展开未加载的目录 | 展开态 + 内容就绪同时成立 | `expandedDirs.has(p)` 与 `loadStates[p]` 不为 `undefined` 同帧出现 |
| 重复定位同一文件 | 祖先保持展开，不收起 | 连续两次 `locateFile` 后祖先集合不缩小 |
| 单级目录加载失败 | 目录保持展开，标 `error`，行尾红点可重试 | `loadStates[p] === 'error'` 且 `expandedDirs.has(p)` |
| 切项目 / 切 worktree | 展开态与缓存一起作废 | 新 owner 下 `expandedDirs.size === 0` 且旧 `dirs` 键不存在 |
| 收起再展开同一目录 | 零请求（命中缓存） | loader 未被调用 |
| 展开目标同时经两条链路触发 | 每级目录只请求一次 | loader 调用计数每级 = 1 |

### 5. Good/Base/Bad Cases

```ts
// Good：展开态与内容同一次调用建立（唯一入口）
await useFileStore.getState().expandDir(owner, 'src/deep', makeLoader('src/deep'));

// Good：展开到某文件——逐级「确保展开」，包链策略由 expandDir 统一叠加
for (const p of getParentPaths(filePath)) await expandDir(p);

// Bad：只改展开态、不加载（旧 activeFilePath 联动的写法）
setExpandedDirs((prev) => new Set(prev).add(path));   // ← 展开但空白

// Bad：用翻转做「确保展开」——重复定位会把已展开的祖先收起
await store.toggleDir(owner, parent, loader);

// Bad：展开态留在组件态，与按 owner 分槽的缓存各活各的
const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
```

### 6. Tests Required

- `features/file/__tests__/useFileStore.test.ts` —— store 层不变量：展开即加载、收起留缓存、
  owner 跳变丢弃展开态、`expandDir` 幂等 vs `toggleDir` 翻转、失败保留展开态。
- `features/file/hooks/__tests__/UseFilePanelState.test.tsx` —— 编排层：`startCreating` 触发加载、
  重复定位不收起祖先、包链策略在两条入口下结果一致（**目标文件必须落在包链中间**，
  否则父链恰好覆盖包链，两条路径结果相同、测不出分歧）。
- `features/file/components/__tests__/FilesPanelNoDoubleExpand.test.tsx` —— 每级目录恰好请求一次
  （`loadDir` 的幂等只挡「已 loaded」，挡不住两次并发）。
- `app/dock/wrappers/__tests__/FilesPanelWrapper.wiring.test.tsx` —— **生产接线级**：不 mock 面板，
  走真实 Wrapper + 真实 store + 真实 tab 空间，断言 `is_active` 高亮、头部路径与深层祖先加载。
  面板级测试直接注入 props 会绕过接线断链，全绿也掩盖缺陷。

### 7. Wrong vs Correct

| 症状 | 错误归因 | 正确归因 |
| --- | --- | --- |
| 「展开后空白，点两次才好」 | 当成渲染 / 虚拟滚动问题 | 展开态与缓存的坐标系不一致（本场景 §3.1） |
| 「定位后目录反而折叠了」 | 当成展开态计算错 | 用翻转语义实现了「确保展开」（§3.3） |
| 「每级目录请求两次」 | 当成 store 幂等失效 | 有两条链路各自展开同一目标（§3.5） |
| 「切项目后还残留展开」 | 当成 `reset` 没调 | 展开态不在 store 的 owner 槽里（§3.1） |

> 交叉引用：`fileTreeOwner` 作为 owner 唯一铸造点、及「三端加载/刷新同源」见
> [Hook 指南](./hook-guidelines.md) 的文件树加载章节；路径身份判定（红线 12）不在此列 ——
> `owner` 是缓存归属键，不承担「是否同一文件」的判定。

## 常见错误

### 1. 继续把跨域数据通过多层 Props 透传

当前架构已经提供领域 Context。新增跨域字段优先评估是否应加入对应 Context。

### 2. 把无关字段塞进同一个 Context

Context 粒度过大将放大重渲染影响。新增字段时优先放入最贴近业务边界的 Context。

### 3. 在 `App.tsx` 重新堆积业务逻辑

根组件仅做装配（`<AppProviders>` + `<AppShell/>`）。领域协调逻辑统一收敛到 `useAppShell` /
`useAppShellData`（`src/app/hooks/`）或领域 Hook，布局/面板编排在 `src/app/shell/` + `src/app/panels/`。

### 4. 忘记持久化状态变更

需要跨重启保留的数据必须经过对应 `save_*` 调用。

### 5. 模块级缓存泄漏

终端缓存销毁时必须同步清理关联状态，避免 stale session。

### 6. 切换项目/单元不需要（也不得）同步前台 tab —— 已删除的全局 `activeTabId`

**背景（2026-10-15 单源化）**：本条曾经是一道「必须成对恢复」的纪律。它已**整体退役** ——
`editorStore` 的**顶层** `activeTabId` 与按 `tabKey` 分槽的 `ProjectTabs.activeTabId` 两个字段
都已被删除。

**为什么删而不是继续同步**：它们是「哪个 tab 在前台」的**第二份表示**。真源是
`editorLayout[tabKey]`（`groups[activeGroupId].activeTabId`），分屏 / 拖拽重排后两份必然分叉
（拖文件落错 pane、Cmd+W 关错 tab）。让每个「切项目 / 切单元」的写点各自记得刷新缓存
= 约定，而不是构造；字段一删，这个缺陷在**编译期**就不再可表示。

**现在的写法**：

- 前台 = **布局派生**：`selectActiveTabId(state, tabKey)`（React）/ `activeTabIdOf(tabKey)`（命令式），
  均在 `src/shared/store/editorTabSelectors.ts` 的同一定义上。
- 切项目 / 切单元**只写** `projectStore.activeProjectId` 与 `workspaceStore` 的激活态 —— 
  **没有**「同步 editorStore.activeTabId」这一步了（该动作随字段消失而不存在）。
- 需要某项目的当前单元键时，仍走唯一派生点 `activeWorkspaceKeyOf(projectId)` /
  `useActiveWorkspaceKey(projectId)` —— 这个契约不变（切的是键派生，不是前台位）。

```tsx
// src/features/project/hooks/useProjectSelection.ts（真实实现，节选）—— 无需再碰 editorStore
useProjectStore.setState({ activeProjectId: projectId, activeProject: targetProject });
```

**禁止回潮**：`ProjectTabs.activeTabId` / `Tab.order` 不得重新出现在类型定义里（护栏
`check_terminal_foreground_arbitration` 的 A5 判据钉住）。前台/顺序只能从 `editorLayout` 派生，
唯一派生点是 `editorTabSelectors.ts`。

### 7. 向 `FileTabData` 新增字段后忘记同步 `mergeTabData`

**问题**：`editorStore.ts` 中的 `mergeTabData` 函数为 `'file'` / `'diff'` 维护字段表。新增 `FileTabData` 字段（如 `isUntitled`、`virtualUri`、`externalArchive`）后，如果不同步登记，`updateTab` 会静默剥离新字段（历史症状：`isUntitled` 丢失后 `saveAs` 失效；`externalArchive` 丢失后 Locate 失效）。

**正确模式**：字段表是唯一登记点（`Record<Exclude<keyof X, 'kind'>, MergeRule>`），漏登记字段是 **tsc 编译错误**，无需再手改 `isFilePartial` 与返回对象：

```ts
const FILE_DATA_FIELDS: Record<Exclude<keyof FileTabData, 'kind'>, MergeRule> = {
  // keep：undefined 读作「这次不更新」
  filePath: 'keep',
  fileName: 'keep',
  content: 'keep',
  isDirty: 'keep',
  savedContent: 'keep',
  contentRevision: 'keep',
  // clear：显式 undefined 也是写入（清除）
  externallyModified: 'clear',
  initialPreviewMode: 'clear',
  isUntitled: 'clear',
  untitledName: 'clear',
  readOnly: 'clear',
  origin: 'clear',
  virtualUri: 'clear',
  externalArchive: 'clear',
};
```

> 2026-12-22 实例：`virtualUri` / `origin` / `externalArchive` 必须按上述规则登记（`clear` 语义，未携带时由 `mergeByFields` 保留 `d.*`）；回归见 `editorStore.test.ts` 与 `openExternalFile.test.ts`。

### 8. Save As 请求使用 `tabKey` 而非 `projectId`

**问题**：Editor store 的 tabs 按 `tabKey`（= checkout 身份的 `WorkspaceKey`，主仓为 `projectId\0`）索引，而非裸 `projectId`。`SaveAsRequest` 传 `projectId` 后在 `SaveFileDialog` 中用 `store.updateTab(request.projectId, ...)` 会导致 lookup 失败。

**正确模式**：`SaveAsRequest` 包含 `tabKey` 字段：

```ts
interface SaveAsRequest {
  tabId: string;
  tabKey: string;   // 必须传 tabKey，而非 projectId
  projectId: string;
  content: string;
  defaultDirectory: string;
  defaultFilename: string;
}
```

### 9. 自定义 zustand action 与内置 `getState` / `setState` 同名

**问题**：在 store 内自定义 `getState(projectId)` / `setState(projectId, patch)` 会与 zustand 内置的 `useStore.getState()` / `useStore.setState()` 同名。调用方必须写 `useStore.getState().getState(projectId)` 这种绕口令式代码，极易混淆；且若在 selector 中调用自定义 `getState`（内部 `set()` 幂等创建默认态），会在 React 渲染期间触发 setState，违反纯函数原则。

**正确模式**：自定义 action 用语义化命名（`getPanelState` / `setPanelState`），selector 只做无副作用读取：

```ts
// 正确：命名不冲突 + selector 无副作用
const panelState = useProjectBrowserStore((s) => (id ? (s.states[id] ?? null) : null));
const setPanelState = useProjectBrowserStore((s) => s.setPanelState);
```

```ts
// 错误：与 zustand 内置 API 同名，selector 内调用带 set 副作用的 action
const state = useStore((s) => s.getState(projectId));
```

**涉及文件**：`src/shared/store/browserStore.ts`（2026-08-06 修复）。

### 10. 新增 tab 关闭入口直调 `closeEditorTab` 绕过未保存确认

**问题**：关闭 tab 的入口有多条（X 按钮、菜单 `CLOSE_TAB_EVENT`、键盘快捷键）。若新增入口直调 `closeEditorTab` 而不经确认编排，dirty 文件 tab 会被静默关闭、内容丢失。历史事故（2026-09-04，任务 `09-04-cmdw-unsaved-confirm`）：`closeActiveTabCommand`（菜单 Cmd+W）与 `useTabManagement.handleCloseTab`（Ctrl+W 默认绑定）均绕过确认——untitled 新建文件输入内容后 Cmd+W 直接丢失，无任何提示。

**正确模式**：一律经 `closeTabWithConfirmation`（`src/features/editor/store/closeTab.ts`），编排契约见「场景：Tab 关闭入口统一走未保存确认编排」。新增关闭入口时自问：这条路径 dirty 时会弹确认框吗？

**涉及文件**：`src/app/hooks/closeActiveTabCommand.ts`、`src/features/editor/hooks/useTabManagement.ts`、`src/features/editor/hooks/usePaneActions.ts`、`src/app/AppModals.tsx`。

### 11. Tauri 事件 `unlisten` 未走 `safeUnlisten` 包装

**问题**：tauri 注入脚本的监听注销读 `listeners[eventId].handlerId` 时，该条目可能尚未由 `listen_js_script` 的 eval 填充（注册竞态），或已被前一次注销删除（双重注销）——同步抛 `undefined is not an object` → unhandledrejection → 用户 toast，且 `plugin:event|unlisten` 被跳过 → Rust 侧监听泄漏。触发条件：快速连续重订阅（deps 含 `activeProjectId`/`projectId` 的 effect 在项目切换时连跑）或同一 unlisten 被两处调用（如 terminalFactory closed 事件自注销 + cache 销毁再调）。历史事故（2026-09-04）：选择项目时 toast 报错，根因 `useFileTreeSync` 项目切换重订阅 + 多处裸 `unlisten()`。

**正确模式**：所有 `listen()` 产物的注销一律经 `safeUnlisten`（`src/shared/utils/safeUnlisten.ts`，单次放行 + 竞态重试 + 重试耗尽上报）：

```ts
// 正确：effect 清理经 safeUnlisten
const unlistenPromise = listen(EVENT, handler);
return () => {
  unlistenPromise.then((unlisten) => safeUnlisten(unlisten)());
};
```

```ts
// 错误：裸调用 unlisten（注册竞态/双重注销直接抛错）
return () => {
  unlistenPromise.then((unlisten) => unlisten());
};
```

新增 `listen` 调用点时自问：这个 unlisten 会不会在注册后极短时间内被调用？会不会被多处调用？——任一成立则必须 `safeUnlisten`。

### 12. 把「可派生的期望视图」做成一次性槽

**问题**：调试停点跟随曾用全局单槽 `editorStore.pendingNavigateTarget`（一次性消费、命中即清槽）承载「编辑器应展示当前停点」。槽清掉之后动作才在 `requestAnimationFrame` 里执行，若此时视图被重建／尚未测量，跳转静默丢失且**无补偿**；同时异步链（源码内容读取）也会写这个槽，旧停点迟到即覆盖新停点。表现为「有时不跳到断点，点一下栈帧才行」（issue #13，2026-09-16）。

**判定准则**：这个状态**能不能从既有 store 状态推出来**？
- 能（如「编辑器应展示当前停点」= f(`location`, `locationSeq`)）→ 必须**派生 + 幂等重放**（`viewEpoch` 变化即重放，丢失自愈），不要槽、不要清槽时序；
- 不能（如「用户点了定义跳转」）→ 才是**用户意图**，走**目标状态模型**（`NavigateGoal` + `useNavigateGoal`：seq 取代、requestMeasure 就绪屏障、幂等兑现、随 tab 移除清理——2026-09-17 起已替代旧一次性单槽，完整契约见 [导航目标状态模型](./navigation-goal.md)）。

**交叉引用**：代际守卫的完整契约、`locationSeq` 为何不可派生、跨 feature 落地许可（`isCurrent` 注入）见「场景：停点跟随（异步链代际守卫 + 跟随改为派生状态）」；交错用例的假绿防线见 `unit-test/frontend-testing.md` §9。

### 13. 同一份数据放两个坐标系（组件态 + 按 owner 分槽的 store）

**问题**：文件树展开态曾是组件 `useState<Set<dirPath>>`，而目录缓存按 `owner`（项目 + 工作树根）
分槽。切项目 / 切 worktree 时 store 丢弃缓存、组件态跨项目存活，于是新树里出现「chevron 已展开、
子项空白、无 spinner 无红灯」，用户必须再点一次。`store.reset()` 也无法兜底 —— 唯一调用者
`clearFileView` 在生产里没有调用点（死路径）。

**判定准则**：这份状态**是否与某份已按 key 分槽的数据描述同一事实**？
- 是（展开态 ↔ 目录内容，两者的 key 都是 `(owner, dirPath)`）→ 必须放**同一个 store、同一个槽、
  同一个 `reset`**，让「生命周期不同步」在结构上不可表示；
- 否 → 才留在组件态。

**推论**：跨项目存活的组件态只能装「与数据无关的纯 UI 偏好」（如是否显示某列）；一旦它的键需要
和 store 的键对齐，就说明它本来就属于 store。完整契约见「场景：文件树展开态与目录缓存同槽」。

### 14. 一个动作名承载两种意图（确保态 vs 翻转态）

**问题**：文件树的 `onExpandDir` 同时被「用户点击行」（语义是翻转）与「定位到文件 / tab 联动 /
新建文件」（语义是**确保展开**）使用。后者重复触发时会把已展开的祖先收起 —— 表现为「点定位按钮
反而把目录折叠了」。

**判定准则**：写状态前先问「调用方要的是**确保处于某态**还是**切换到另一态**？」
- 确保（幂等，目标态 = 参数态）→ 独立命名（`expandDir` / `ensure*` / `activate`），对已是目标态
  的输入必须 no-op；
- 翻转（目标态 = 当前态取反）→ 独立命名（`toggleDir` / `toggle*`），且只允许绑定到**用户显式动作**。

**禁止**：让命令式翻转函数兼任幂等确保 —— 二者的错误行为正好互补（前者收起不该收的，
后者永不响应重复点击）。文件树侧的落地形态是 `store.expandDir`（确保）与 `store.toggleDir`
（翻转），仅后者可在行点击里调用。

---

## 场景：Agent 配置单源化 2026-10-23

> 与上面 Project/File 那次同源：**为「响应快」另存的第二份副本，最终都会与真相漂移。**

### 1. Scope / Trigger

- Trigger：给 agent 配置加字段、改「设置页 ↔ 终端」的数据流、看到 `agentOverrides` / `agentCommandOverrides`。
- Scope：`src/shared/store/agentStore.ts`、`src/features/agent/api/agentApi.ts`、
  `src/features/settings/components/`、`src/features/terminal/components/`。

### 2. 唯一的真相与唯一的缓存

```
后端 AgentManager（唯一真相：出厂定义 + ~/.neeko/config.json 的 agentOverrides 合并结果）
      ↓ list_agents
前端 agentStore（唯一缓存，只读）
      ↓
设置页 / 终端 / Skill 页 / 项目设置
```

`agentStore.agents` 是 `AgentConfig[] | null`：`null` = 未加载，`[]` = 后端确实没有。
`byId` **同步**（终端在 PTY 回调里调它，不能 await），未命中返回 `undefined` ——
调用方据此**不启动** agent，而不是猜一个命令。

### 3. 写路径只有两个出口

```ts
// src/features/agent/api/agentApi.ts
saveAgent(agent)      // invoke('add_agent') → agentStore.refresh()
resetAgent(agentId)   // invoke('remove_agent') → agentStore.refresh()
```

顺序不可交换：先刷新会读到旧值（界面短暂回退），落盘失败也刷新会掩盖失败。
刷新点放在 API 层而不是调用方 —— 调用方有 5 个，让每个都记得刷新就是重演
「同步点分散」的原始错误。

### 4. 被删除的两份副本（不得复活）

| 已删 | 曾是 | 症状 |
| --- | --- | --- |
| `config.agentCommandOverrides` | 终端读的唯一来源 | 设置页保存只更新另外两份 ⇒ 终端跑旧命令 |
| 双击命令行行内编辑 | 只写前端 config | 完全不落盘，重启即丢 |
| `getEffectiveAgentCommand` / `saveAgentOverride` / `startEditAgent` | 维护副本与后端的同步 | 副本没了，它们失去意义 |

`config.agentOverrides` **保留但降级为键集合**：后端没有「某内置 agent 是否被覆盖」
字段，Reset 按钮需要它。**不要从它的 value 里读任何配置字段。**

### 5. 三条不变量（`agentStore`）

| 不变量 | 解决的问题 |
| --- | --- |
| **幂等加载** `ensure()` | 任意消费方都可调、只请求一次 ⇒ **不需要副本** |
| **generation 守卫** | 乱序响应不覆盖新快照（同 git status 方案） |
| **失败不清空** | 瞬时 IPC 故障不丢全部 agent |

另有 `resolveAgent(id)`：缓存为空时**先等一次加载再取**。终端在 PTY 就绪回调里用它，
而不是直接查快照 —— 启动期会话恢复可能早于 preload 完成，直查会把「还没加载」
误判成「不存在」，用户得到空终端。

### 5b. `chat` 是出厂事实，`chat_enabled` 是用户偏好（2026-10-23）

| 字段 | 谁拥有 | 内置 agent 可否覆盖 | 语义 |
| --- | --- | --- | --- |
| `AgentConfig.chat` | 出厂定义（`builtin/providers.rs`） | **否** | 协议 + 参数（`ChatLaunch`） |
| `AgentConfig.chat_enabled` | 用户 | 是 | `Some(false)` = 关掉；`None` = 跟随出厂 |

**判据只有一处**：`isChatEnabled(agent)`（`shared/types/agent.ts`），镜像后端
`AgentConfig::is_chat_agent()`：

```ts
Boolean(agent.chat) && agent.chat_enabled !== false
```

禁止再写 `Boolean(agent.chat)` —— 那会把用户主动关闭的 agent 当成可用，于是列表里
那一项看起来完全正常，选中后 `adapter_for` 才报错。

消费点（全部必须走 `isChatEnabled`）：`agentCapabilities()`、`isTranslatableAgent()`、
`useChatAgents()`、`CapabilityBadges` 的 `Pick<…>` 必须包含 `chat_enabled`
（漏了读不到该字段 ⇒ 关掉的 chat 仍显示为可用）。

#### 三态禁止压成 boolean

表单态 `chatEnabled: 'default' | 'on' | 'off'`。压成 `boolean` 会让 `undefined`
（跟随默认）在第一次保存后变成 `true`，此后出厂默认的任何变化**永远追不上**
（反向的「旧快照回滚出厂升级」）。

#### `useChatAgents` 必须订阅 `agentStore`

```ts
// ✅
const all = useAgentStore((s) => s.agents);
const chatAgents = useMemo(() => (all ?? []).filter(isChatEnabled), [all]);

// ❌ 空依赖 effect + 独立 useState：保存后列表不刷新
useEffect(() => { void listChatAgents().then(setChatAgents); }, []);
```

旧写法只在挂载时拉一次快照，`saveAgent()` 的 refresh 打不到它 —— 用户关掉某 agent 的
chat 后下拉仍是旧的，选中才报错。

#### 内置 agent 的表单提交必须带回出厂 `chat`

表单态里的 argv 是**投影**（`formatChatLaunch` 会把 `command` 填进 `program`）。
用投影值提交会把 `{program: None}` 改写成 `{program: Some(command)}` ——
「沿用 command」变成「显式指定」，出厂升级不再跟随，**而界面上看不出来**。

```ts
chat: initial?.is_builtin ? (initial.chat ?? null) : builtChat,
```

护栏：`AgentForm.builtinChat.test.tsx` 的
`carries the factory chat through unchanged (program stays None)`（已做变异验证）。

### 6. 护栏（机器门禁，不靠 review）

**`check_agent_config_single_source`**（`tools/guards/checks/`，29 条护栏之一）三条判据：

| 判据 | 违规后果 |
| --- | --- |
| `src/` 无 `agentCommandOverrides` / `agentOverrides` 标识符 | 副本复活 ⇒ 多份真相 |
| 只有 `features/agent/api/agentApi.ts` 可 `invoke('add_agent'/'remove_agent')` | 绕过 `saveAgent` ⇒ 缓存不刷新、界面停留旧值 |
| 终端文件必须用 `resolveAgent`，不得 `getState().byId(...)` | 「尚未加载」被当成「不存在」⇒ 空终端 |

护栏自测 11 条（`tools/guards/tests/test_check_agent_config_single_source.py`），
三条判据**都做过真实仓库变异验证**（改回旧写法 → guard 变红）。

单元测试侧的对应覆盖：

| 测试 | 断言 |
| --- | --- |
| `shared/store/__tests__/agentStore.test.ts` | 初值 `null`（不是 `[]`）；**陈旧响应被丢弃**；`ensure` 并发只请求一次；失败保留上次快照 |
| `features/agent/api/__tests__/agentApi.save.test.ts` | 落盘**后**才刷新；失败不刷新；内置 `is_builtin` 保留 |

**为什么判据必须落在源码上**：这类漂移的运行时表现是「某个值没更新」，而各份副本
各自的单元测试永远会通过。实测两处事故（见上表）行为测试一次都没抓到。

### 6. 依赖方向（`shared/` 不得依赖 `features/`）

`agentStore` 需要 `list_agents`，而 `agentApi` 需要 `agentStore` 做写后刷新 —— 直接互相
import 会成环（`import/no-cycle`）。解法是**注入**：`agentApi` 在模块加载时调
`useAgentStore.getState().setLoader(listAgents)`，依赖方向单向（features → shared）。

`shared/` 也不能直接 `invoke`（`no-restricted-imports` 禁止绕过 API 层）。

---

## 场景：live-sessions 注册表快照 vs 视图派生 2026-10-31

会话的**状态与标题**由后端 `live_sessions::Registry` 唯一持有。前端只有一份**只读快照**，
其余全部是渲染期派生 —— 三层职责不能混：

| 层 | 位置 | 允许做什么 | 禁止 |
| --- | --- | --- | --- |
| 快照 | `shared/store/liveSessionsStore.ts` | `apply(snapshot)` / 版本与 hydrate 时刻 | 派生、排序、按单元过滤、改标题 |
| 派生 | `shared/selectors/liveSessionSelectors.ts` + `features/editor/utils/tabTitle.ts` | `sessionsByUnit` / `dominantState` / `isSameSession` / `tabSession` / `sessionTab` / `resolveTabTitle` | 写 store、发 IPC、缓存结果到模块级变量 |
| 订阅 | `shared/hooks/useSessionsByUnit.ts` / `useNowTick.ts` | 把快照折成「一次 O(n) 分组」「一个时钟」 | 按行重扫全表、每行各起一个定时器 |
| 渲染 | `SessionStatusIcon` / `SessionList` / `TabItem` | 按入参渲染 | 自己推断状态 |

**顺序由后端快照唯一决定**（前端不重排）：单元内先按**运行优先组**（`running` / `awaitingApproval`，
即后端 `SessionState::is_busy` / 前端 `isBusySession` 口径）整体在前，组内再按 `updatedAt`
倒序，最后按 `sessionId` 稳定兜底；`startedAt` 不参与排序。判据
`registry::tests::snapshot_orders_by_unit_then_busy_group_then_recently_run`。

**`updatedAt` 口径 = 最近一次行级运行状态变化时刻**（不是「最近被查看 / 被编辑」）：只在行级
`state` 经执行信号迁移时刷新（含 tabs 模式行聚合 `state` 变化与 PTY 终态）。`Viewed`（点击 /
切 active tab）、改名、`report` 标题升级、native id 改绑、`has_user_input` 置位、安静撤诉一律
**不刷新** `updatedAt` —— 点击查看一条空闲会话既不会把它顶进运行组，也不会改变行尾相对时间
（判据 `registry::tests::viewing_and_renaming_tabs_do_not_refresh_updated_at_only_running_does`、
`single_session_non_run_writes_and_quiet_revoke_do_not_refresh_updated_at`）。

种类图标的「接回上一次」（`selectLatestSessionForUnit`）取 `updatedAt` **最大值**（最近跑过
任务的那条），**刻意不与侧栏首行绑定**：列表首行可能是更久前起跑、至今仍在 `running` 的会话
（判据 `liveSessionSelectors.test.ts::与侧栏运行优先解耦`）。团队成员行去重（`prefersSession`）
在活性相同时取 `updatedAt` 最大者（判据
`liveSessionSelectors.test.ts::两条都活着 ⇒ 取最近运行活动的那条`）。

**为什么快照层不做单元分组**：一次快照要同时服务三种视图（侧栏按单元、tab 标题、连接页），
各视图的分组口径不同（侧栏要「每单元全部会话」，tab 要「这条 tab 的会话」）。把分组塞进
store 会让「另一种分组」要么复制一份、要么原地改 store —— 两条路都造第二份真相。
`apply` 只做一件事：**版本更旧的回包丢弃**（乱序 / 延迟回包不得打断正在展示的新快照，
`liveSessionsStore.test.ts`）。

**为什么标题不写回 tab store**：`tab.title` 是创建期 / 用户改名的兜底值，注册表是后到且
更强的事实。写回会让「用户改名后 tab 显示旧值」「同一事实两份表示」同时回来。因此
`resolveTabTitle(tab, session)` 在**渲染期**取会话标题、兜底 `tab.title`，纯函数、不修改入参
（`tabTitle.test.ts::纯函数：同一输入两次结果相同，且不修改入参`）。

**`TerminalTabData.status` 已删除**：视图不再持有状态副本。它唯一的历史作用是「图标数据源」，
但全仓没有读者、唯一写入点在已挂载的终端组件里 —— 留着就是「看起来在同步、实际冻结」的诱饵。
图标只许读 `dominantState(byUnit.get(workspaceKey) ?? NO_SESSIONS)`（`awaitingApproval > running >
failed > ready > stopped`），**无会话返回 `null` 且不渲染状态点**（不是灰点：灰点会被读成
「已知且空闲」）。

**分组只有一个实现**：`sessionsByUnit`（纯函数，O(n) 一次分组）+ `useSessionsByUnit`（订阅 store
并 memo 住那份 Map）。侧栏每个项目行 / worktree 行 / 会话子列表都用它 —— 曾经的
`sessionsOfUnit(list, key)` 让每个项目行各扫一遍全表（N 单元 × M 会话），且与后端
`UnitScope` 形成两套「这个会话属于哪个单元」的判据（后端那套已删除，见
`agent-chat-transports.md` §0.2）。

**同一会话的判据只有 `isSameSession`**：`kind` + `sessionId` 必须同时相等。`tabSession` /
`sessionTab` / 会话行高亮全部走它；只比裸 `sessionId` 是第二套判据（chat 与 terminal 的 id
空间互不相干，串线的表现只是「点错 tab / 高亮错行」，极难定位）。

**相对时间必须有节拍**：`formatRelativeTime(iso, now)` 是 `now` 的函数，而快照不变时组件不会
重渲染 —— 没有 `useNowTick` 的话，一个空闲会话会永远停在「刚刚」。一个列表挂**一个**定时器
（10s，小于最小标签粒度），把 `now` 传给每一行。

**映射只有一张表**：`SessionStatusIcon` 的 `STATUS_VISUAL` 常量表是状态→视觉的唯一实现；
`running` 额外带呼吸动画（第二个通道），其余状态不带（`SessionStatusIcon.test.tsx` 穷举六态 +
空态）。

**画不画由投影决定，画成什么由这张表决定**：侧栏会话行省略 `ready` / `stopped`（省窄行空间）
与 `unverified`（几乎落在每个未装 hooks 的会话上；灰虚环在窄行里是常驻噪声，且易与 `stopped`
的空心方混读成「已结束」），tab 前导点同样省略 `unverified`（`SessionList.test.tsx` 的
`HIDDEN_SIDEBAR_STATES` 覆盖三档）。状态点**不携带悬停提示**：`title` 字段已随侧栏
`unverified` 点一起删除，「装 hooks 可改善」那段文案不再随任何状态点出现（2026-12 反馈）。

**标题来源（`TitleSource`）不进 UI**：它只决定「谁能覆盖谁」（后端 `title::should_upgrade`），
界面只表达结果。展示它等于把内部优先级暴露成用户概念，且会诱导前端复刻升级规则。

**选中态只出现在最具体的一层**（`row-current`，`styles/base/tailwind.css` 的 `@utility`）：
会话行用强调色 12% 淡底（单通道 —— 左侧 2px 色条已按 2026-11-02 反馈去掉：它和行内的
agent 图标挤在同一段左内边距上，读起来像错位的装饰块）；父级（单元行）在
**它里面有会话被选中时不再填充**，只保留文字语气，否则才用中性 `--bg-selected`。
判据来源是一份共享的 refs：`useActiveSessionRefs`（`shared/hooks/`）订阅 `activeProjectId`
+ `useActiveWorkspaceKey` + 稳定的 `tabs` / `editorLayout` 切片，只让 `selectActiveSessionRefs`
派生**当前单元**的中心前台与各 dock 宿主前台（`workspaceKey + kind + sessionId`）；
`useUnitsWithActiveSession`（父行）与 `UnitSessionList`（子行 `activeSession`）都消费这一份，
父行侧再经 `unitsWithListedActiveSession` 与 live 快照求交（未列出 / 未输入的会话不让父行
失去选中态）。父行只在子列表**实际展开**时让出填充，折叠时仍保留中性选中底（`SessionList` 的
`effectiveVisibleCount` 保证当前会话不会被分页藏起来）。图标方块**不再叠第二层底色** ——
同一个选中被强调两次，是「别扭」的第二个来源。

**「当前」只有一个派生点（R8，2026-11-05）**：`editorLayout[tabKey].activeTabId` 是**按单元
分槽**的局部状态（切回来要恢复上次前台 tab，是正确的恢复语义），不是全局「当前」。早期
`selectActiveSessionRefs` 遍历 `Object.keys(tabs)` 的全部单元，且 `UnitSessionList` 自己读本单元
的 `activeTabId` ⇒ 切项目 / 切 worktree 后旧单元仍亮着，多个项目各有一行 `row-current`。
修复形态：`selectActiveSessionRefs(state, workspaceKey)` 收窄为**单 tab 空间**（`null` ⇒ `[]`），
候选顺序固定为「中心前台 → `DOCK_SLOTS` 各宿主前台」；key 只由
`useActiveWorkspaceKey(activeProjectId)` 注入；两处消费共用 `useActiveSessionRefs`。
**禁止**在每个组件里各写一遍 `workspaceKey === activeKey`（第二份判据），也禁止为此新建
全局「当前会话」store（影子状态，红线 17）。停靠到 dock 宿主的会话同样进 refs，所以父子
两层同源；若中心前台与 dock 前台是两条不同会话，`UnitSessionList` 按 **refs 顺序**取第一条
（中心优先），不让后端快照顺序决定「哪一行亮」。

**侧栏只列「用户已经用过」的会话**：`has_user_input` 是共同前提。它由后端在**用户发出
第一条输入**时翻转（chat 的首次 `agent_stream`——含 `agent_chat_open` 静默会话被用起来的
那一步，见 `.trellis/spec/backend/agent-chat-transports.md`「六个写入原语」/ 终端用户提交 /
CLI 的 hook 上报），**打开 tab 不翻转** —— 一创建 tab 就冒出会话正是要消灭的形态。

**侧栏列出 = 跑完一轮 + 拿到真标题**（`isListedSession`，chat 与 terminal 同一条规则）：

```
hasUserInput && isNamedSession &&
  (titleSource ∈ {native, user} || hasFinishedFirstTurn)
```

`hasFinishedFirstTurn` = `turnCount > 0 || state ∈ {failed, stopped}`（`Signal::TurnFinished`
累计 `turnCount`；终止态吸收迟到信号所以要单列）。**不能按 `state === 'ready'` 判**：
新建会话与「刚敲完第一条消息、流还没起」都是 `Ready`。

- **agent 终端**：首条输入被后端判负（`report_terminal_input` 对 `agent_id = Some` 恒传空串，
  TUI 面板字节不是会话事实），所以「一输入就冒出一条空标题行」正是 `isNamedSession` 挡掉的。
  标题只能等 CLI hook `turn_completed` 带 `topic` 上报（`Native`）或 conversation 缓存回落 ——
  也就是用户说的「任务结束、收到 hook 结束回调」。纯 shell 没有 hook，首行输入即 `Prompt`
  标题，其「一轮结束」是 PTY 静默推断的 `TurnFinished`。
- **chat**：首条 prompt 是 `Prompt` 标题，但要等 `TurnEnd` 才显示。
- `Native` / `User` 直接放行：前者只在任务有实质进展的 hook 事件里写入（恢复的历史行也是它），
  后者是用户主动改名。

这是对第 35 轮「可见性与命名彻底解耦」的**主动修订**：旧规则让无标题会话以「图标 + 时间
+ 状态」占位行常驻，实测就是用户反复反馈的空行；现在取舍为「拿不到标题宁可不显示」。
无 hook 且始终没标题的会话不会进侧栏 —— 这是预期行为，不是回归。

单元角标与子列表同源（`sessionsByUnit` 是唯一分组入口，过滤在那里做），不会一个有一个没有。

**删掉 / 改名一个单元时的收口清单（2026-11-23）**：该单元的 tab 空间与会话条目必须一起处理，两条
手势的语义不同（删除 = 拆，改名 = 搬），但都不允许分头写顺序：

**删除** —— 唯一实现 `features/live-sessions/utils/sessionRowActions.ts` 的 `deleteUnitSessions`
（经 `features/live-sessions` 门面导出）：

1. `closeAllEditorTabs(workspace.key)` —— 关 tab + 销毁 PTY 缓存 + 清 `editorStore.tabs[key]`；
2. `invoke('delete_unit_sessions', { workspace })` —— 后端归属门 → 逐条结束进程 + 摘条目 +
   删持久化行（返回真正删掉的条数）。

本地侧栏（`useWorktreeListActions.performRemove`）与 WSL/SSH 侧栏
（`useConnectionWorktreeActions.remove`）都在 `git worktree remove` **之前** await 它；拆除失败
（含单元里还有团队成员会话的 `Conflict`）即中止：不删树、不作废槽位、不动激活态。

**改名** —— 会话**不拆**（agent 还在跑），而是搬到新地址；唯一实现是 `moveUnitSessions`：

1. `renameWorktree(...)` **先**把树移到新路径（反向会在即将不存在的旧路径上归一）；
2. `invoke('move_unit', { workspace, newPath })` —— 后端归一 + 把条目改指新地址（含持久化行），
   **同时**把团队的 `workspace_worktree` 一并改指（组合根 `app::unit_rename` 编排两半），
   返回**后端铸造**的 canonical 身份串；
3. `moveWorkspaceTabs(oldKey, next.key)` —— `rekeyTerminalsForSession`（三后端 × cache / 重建回调 /
   wrapper 共 9 张表按前缀改键）+ `editorStore.moveTabSpace`（`tabs` / `editorLayout` 换键，
   每条 tab 的 `scope.session` 改指新地址，旧键的 `navigateGoal` 清掉）。

两步都得做：只搬 tab ⇒ 视图重建时按新 key 查不到终端缓存 ⇒ **新建 PTY**（旧进程泄漏、会话被复制
一份）；只搬缓存 ⇒ tab 不可达。迁移失败时 `moveUnitSessions` 按删除口径 best-effort 收尾再上抛，
**绝不留旧 key 的孤儿**（旧 key 的条目与 tab 都再也挂不上任何行）。激活态只在成功后写后端
canonical（前端派生串不得当身份，红线 8/12）。

**失败也不得跳过的收尾**：`renameWorktree` 成功之后树**已经改名**，所以迁移失败的 catch 里仍要
槽位作废（`invalidateStatus(oldKey)`）+ 激活态回落主仓（`clearActiveWorkspace`，**不猜** canonical）+
刷新列表 —— 只有 `renameWorktree` **本身**失败才是「什么都不动」（树没动，会话与 tab 全部原样）。

**为什么顺序不能反过来**：删除时先删条目会让 tab 的关闭路径再去关一批已不存在的进程；改名时先搬
会话，归一算出来的 «新地址» 还不能代表一棵已存在的树（`git worktree move` 尚未发生）。

### 左侧列表只列「中心工作区」的会话（2026-12-13，2026-12-16 改为持久字段）

`isListedSession` 回答「这条会话本身值不值得列」（用过、有真名字），**不回答「它现在在哪个
surface 上展示」**。右侧 dock 里的 Agent Chat / Terminal 是主会话的辅助工作面，不进左侧列表。

#### 判据是会话自身的一列，不是布局派生

2026-12-13 的版本把它做成 `editorLayout` 的派生值（`selectDockedOnlySessionRefs`：`docked` 有、
`center` 没有）。**布局是纯内存的**（`editorStore` 不持久化；`uiStateStore` 只存面板可见性 /
尺寸 / 落位），而后端启动时会把 `agent_sessions.db` 里所有可恢复行回填成 `Stopped` 条目 ——
重启后一个 tab 都没有 ⇒ dock-only 集合恒为空 ⇒ 曾经的 dock 会话全部以「没有 tab 的恢复条目」
进入左侧列表。**「重启恢复」不是「关掉 tab」**，两者当时被当成了同一种情况。

现在判据是 `SessionView.dockedOnly`（`SessionEntry.docked_only` → `ResumeCursor.docked_only`，
写穿 `agent_sessions.db` 的 `docked_only` 列）。唯一读者是
`liveSessionSelectors.isDockedOnlySession`；唯一**写者**是布局观察者：

```text
editorLayout（唯一知道 tab 归属的一侧）
  → editorTabSelectors.selectSessionSurfaceEntries   纯函数：只产出「有 tab 承载」的会话
  → features/live-sessions/utils/sessionSurfaceSync  preRender owner，载荷变化才发
  → invoke('sync_live_session_surfaces', { entries })
  → Registry::apply_surface_entries                  内存置位 + 写穿；相等即 no-op（不 bump）
  → SessionView.dockedOnly → 快照 → 左侧判据
```

**写回规则（整条链承重的一条）**：载荷只含**当前被某个 tab 承载**的会话；没有 tab 的会话
**保持上次的值**。由此长出四个行为，缺一条都是缺陷：

| 场景 | 在载荷里 | `dockedOnly` | 进左侧列表 | 理由 |
| --- | --- | --- | --- | --- |
| 只在 `docked.left` / `docked.right` | ✅ `true` | 1 | ❌ | 辅助面板：右侧能看，左侧不重复列 |
| `groups.left` / `groups.right` / `pinnedTabIds`（含同时开 dock） | ✅ `false` | 0 | ✅ | 中心工作区就是左侧列表表达的东西；两边都有时**中心优先** |
| 中心 tab 关闭（没有 tab） | ❌ | 保持 0 | ✅ | 那一行是「点回来」的恢复入口 |
| dock tab 关闭（没有 tab） | ❌ | 保持 1 | ❌ | 辅助会话随面板结束（Terminal 进程已在关 tab 时回收） |
| 应用启动（一个 tab 都没有） | ❌ | 库里的值 | 按上次事实 | **空载荷绝不能发「全部 false」**，那会把标记擦掉 |

消费点（全部读同一个字段，缺一条就是双口径）：

| 消费点 | 作用 |
| --- | --- |
| `sessionsByUnit` | 单元子列表与单元计数 |
| `selectLatestSessionForUnit` | 种类图标的「接回上一次」 |
| `unitsWithListedActiveSession` | 父单元让出选中底 |

订阅面：`useSessionsByUnit` / `useUnitsWithActiveSession` **只订阅 live 快照**（字段在快照里）。
布局不再参与左侧派生 —— 写回者是 `sessionSurfaceSync`（`GLOBAL_OWNERS` 的 `preRender` 条目），
它订阅 `editorStore` + `liveSessionsStore` 并用 `selectSessionSurfaceKey` 去抖。

**禁止**在本域重新长出「布局求差」的第二份判据：那正是重启后失效的那一版。

#### 写回者的三条硬约束

1. **启动不写**：没有 tab ⇒ 空载荷 ⇒ 不发 IPC。发「全部 false」等于每次启动擦标记。
2. **相等即 no-op**：后端同值不写盘、不 bump（`Registry::apply_surface_entries`）—— 否则
   `写回 → 快照 → 再写回` 会成自激环。
3. **不做后端标记的本地副本**（红线 17）：去抖只看「自己上一份载荷」，写失败清掉它让下一次
   变化重发；「条目注册了没有」问快照（后端读接口），不自己记账。

`docked_only` **不进** `ResumeCursor::is_restorable`：行照样回填（恢复链条、conversation 面板、
团队语义都靠它存在），只是左侧不列。

**关闭语义按 surface 分流**（`editorStore.closeTab` 在移除前读一次 surface，经
`TabCleanupContext` 交给 handler）：

- 中心 / pinned tab 关闭 = **收起视图**：会话留着，左侧那一行仍是恢复入口（Terminal 走
  `close_and_notify → Stopped` 的既有契约；Agent Chat 不 cancel，点击走 live-session 激活 / 重建链）。
- dock tab 关闭 = **辅助面板关掉**：Agent Chat 调 `delete_live_session`（结束进程 + 摘条目 +
  删持久化行）。不结束的话，tab 一消失它就变成「没有 dock tab 承载」的普通会话，下一帧出现在
  左侧列表里 —— 与用户意图相反。
- 整片 tab 空间拆除（`clearProjectTabs`）按**中心**上报 = 保留会话，由调用方按「先关 tab，再删
  条目」的顺序结束进程。

**从左侧行恢复必须落在中心**：`recreateSessionTab` 给 `openAgentChatTab` 传
`targetGroup = 当前激活中心组`。chat 的新建策略默认进右侧 dock（`docksNewTabs`），落到 dock 会让
刚点的那一行立刻从左侧消失（dock-only 隐藏），与「保留恢复入口」相悖。

### 成员会话不归单元，团队行是**团队派生**的（2026-11-17）

`isListedSession` 回答的是「有没有真标题 / 用户用没用过」，**不是**「归谁管」。接上团队域之后
侧栏多了一条与它正交的判据：`isTeamMemberSession(session)` = `SessionView.attribution.kind ===
'teamMember'`（归属在**起进程那一刻**写入，与标题无关 —— 一个已有标题的成员会话仍然是成员会话）。

| 消费者 | 成员会话 | 理由 |
| --- | --- | --- |
| `sessionsByUnit`（单元的子列表） | **跳过** | 成员会话挂在**团队容器**下（见下），不归单元。两处都出现才是回归 |
| `selectLatestSessionForUnit`（点种类图标「接回上一次」） | **跳过** | 点是用户的动作；接回一个成员的 PTY 等于让用户接管了他管不着的会话（生命周期只由团队域结束） |
| `unitsWithListedActiveSession`（父行让出选中底） | **不计入** | 团队行已升到项目层，单元里没有它的子项；计入会让单元亮着而里面没有任何高亮 |
| `foregroundTeamId(refs, sessions)` | **就是它的输入** | 前台会话的归属 → 团队 id，侧栏**团队行**据此标「当前」 |

**团队行不能用会话派生**：以「队长会话」为身份的方案在队长进程死了 / 重启之后**刚好没有行**，
而那正是最需要入口的时刻。它由 `team_list` 的一行派生（`teamsOfProject` 按 `projectId` 分组 ——
**不按单元**，理由见下节），队长的 PTY 只是它
的一个**动作**：活 ⇒ 接管（`openExistingTerminalTab`，不新建进程）；不活 ⇒ 把团队面板切到该队，
由花名册的五态判据（`utils/memberTerminal.ts`）给出可行动作。侧栏**不重算**那五档 —— 它缺
`resumable` / `sealed` 两列，重算必然造出第二套判据，而错分的症状是「以为在恢复，其实起了个
没有团队 MCP 的裸 CLI」。

两侧数据**互不镜像**（红线 17）：队名 / 状态 / 任务计数只来自 `team_list`；队长会话活没活只来自
live 快照的 `state` + 归属；「谁是队长」只来自 `TeamSummary.leadMemberId`（`team_member.role`
的投影）——`SessionAttribution` 里刻意**没有** `role`。

#### 团队是**跨单元容器**，不是地点（2026-11-20）

上一版把团队行放在单元内部（与会话并列）。那在「成员各自一棵树」之后必然坏：归属由
`SessionAttribution`（`{kind:'teamMember', teamId, memberId}`）回答，**与它跑在哪棵树无关**；
挂在某棵单元下会漏掉别的树里的成员，挂在每棵下则重复。所以团队升到**项目层**：

```
▾ 项目
    ▾ local / ▾ wt/…          ← 地点（单元）：我的会话
    ▾ [Users] refactor · 2/5   ← 容器（团队）：成员及其会话
```

七条判据：

1. **两种二级行的语义不同，形状相同**：单元 = 「在这棵树里开终端」；团队 = 「那个队长/成员在
   干什么」。团队行因此是 `SessionRow kind="team"` 的薄适配器 —— 同一份行高 / 内距 / 图标位 /
   展开状态机，只有行首图标（`Users`，与 Team dock 同源）与右侧计数不同。**不**用 `⟦team⟧`
   文字标记，也**不**在行里放状态文字（`open` / `Closing` 在 260px 列宽里要吃掉 40–60px，而它
   回答的问题只在点进去看时才成立）；状态徽标仍在面板头与团队列表页。
2. **成员名只来自花名册**（`TeamSnapshot.members`），会话只带 `memberId`。从 `w1@tm_1` 里拆名字
   是第二套身份解析（红线 12 同族），会与改名漂移。所以折叠态不列成员，展开才按队读一次花名册。
3. **花名册按队缓存**（`store/teamRosterStore`），**不复用 `teamStore.snapshot`** —— 那一位是
   「面板当前打开的那个队」，侧栏展开 A 队不能把面板切走。缓存的是后端读接口的响应，
   失效走既有团队脉冲（仍是唯一 `listen`）。
4. **「第二级的当前行」只有一个派生点**：`utils/teamRowSelection::currentTeamIdOf` =
   `foregroundTeamId(refs, sessions)` ∪ `workspaceStore.activeTeam`（带 `projectId`，且必须仍在
   本项目清单里）。团队行用它要 id，单元行用它的布尔（`useTeamRowSelected`）决定让出高亮 ——
   **两个消费者各算半个判据就是双亮 / 「当前」消失的全部成因**（2026-11 连坐两轮）。
5. **`activeTeam` 只记用户动作**（点过哪一行），不参与判定；带项目分量使「A 项目的队选中而
   B 项目的单元行全体让出」在状态里不可表达。它由 `setActiveWorkspace` / `clearActiveWorkspace`
   清空（「用户选了某个单元」的全部入口）。
6. **团队占用的工作树：冗余才隐藏**。判据是团队 `(projectId, workspaceWorktree)` 与该单元的
   **身份**（`WorkspaceSession.of(...).key`，不是路径前缀）相等；但那一行只要有**用户自己的**
   会话、或它正是**当前单元**，就必须留着 —— 隐藏它等于删掉那棵树唯一的入口（开终端 / 我的
   会话 / 删除 / 重命名），也会让第二级没有任何一行是「当前」。
7. **花名册复用 `team_snapshot`** 是已声明的取舍（成员 + ≤200 任务卡片，红线 4 的单次上限内）。
   若实测有压力，换 `team_roster`（**删**这条路径，不并行两条）。


**团队清单只有一个 store**（`features/agent-team/store/teamListStore.ts`）：侧栏常驻而面板不常驻，
各拉一份就是同一资源两套轮询 + 两份「上次成功的结果」。请求口径是**全部项目**
（`fetchTeamList(null)`），按项目裁剪在消费侧 —— 用激活项目顶替会把别的项目的团队凭空藏起来。

**tab 是另一条判据**：`resolveTabTitle(tab, session)` 要求 `session.hasUserInput && isNamedSession`
—— 直接用 `hasUserInput` 而不是 `isListedSession`，否则 chat 在首轮运行期间（侧栏还没列它）
tab 会一直停在 `Agent Chat` 占位名上。tab 标题不能是空串，无名时回落创建期标题。tab 的
占位标题是 **agent 名**（绑 agent 的 tab：`agent.name`）或 `Terminal N`（空白终端：
`shared/utils/terminalTabTitle.ts`，两个建 tab 入口共用）。一旦会话有真标题，tab 标题在渲染期
换成它 —— 不写回 `tab.title`，否则用户改名后 tab 会显示旧值。

会话子列表**不画左侧竖线**，层级只靠缩进（`ml-7` 让会话图标对齐单元标签）——
窄侧栏里那条线是持续噪声。

**终端 I/O 不是标题源（第 35 轮）**：`createUserInputActivityReporter` 在每次提交时发
`report_live_session_activity(sessionId, line)`（支持 bracketed paste，过滤协议应答 / 转义键）；
OSC `onTitleChange` 直接丢弃。**行文本的去向由后端按 `agent_id` 分流**（第 37 轮）：
纯 shell 没有 hook / conversation 通道，首条输入成为 `Prompt` 标题；agent 终端一律不命名
（`/model` 面板的过滤词就在这条通道里）。其余标题来源：用户改名、CLI hook `topic`、
conversation 缓存的 provider title、chat 注册的真实 prompt —— 都在后端写注册表，IPC 不接受
前端声明 `source`。见 `.trellis/spec/frontend/api-layer.md` 同名场景。

**跨栈常量**：`SESSIONS_EVENT` 前端值必须与 `src-tauri/src/live_sessions/events.rs` 的声明
**逐字相等**（`shared/__tests__/sessionsEventConstant.test.ts` 读后端源码取声明值比较，
不是断言子串出现过），且不得与 `AGENT_CHAT_EVENT` 撞名 ——
值相等挡不住「两端一起抄错」。

**hook 未生效：侧栏不再提示（2026-11-03 定案）**：会话标题的权威来源是 CLI hook 上报，
hook 未安装 / 过期 / 未受信时那一路**静默失效**。此前侧栏底部有 `CliHookHint`
（「会话标题未跟随 CLI」+ 重新安装）与它背后的 `useCliHookHealth` / `hookRowsNeedingAttention`；
用户判定那条常驻提示条本身就是噪声，已**整体删除**（组件 / hook / 判据函数 / 测试一并移除，
不留无人消费的抽象）。可见性回到**设置页**：`settings/components/CliHooksSection` 的
安装状态列 + 「重新安装」仍用 `shared/utils/agentHookSources.ts` 的同一套判据
（`installableHookRows` / `readSourceOverrides` / `isHookSourceEnabled`）。
要恢复侧栏提示时，从 git 历史取回两段：`hookRowsNeedingAttention`（三道过滤：自供源 /
本机没装该 CLI / 用户主动关掉）+ 那个 hook 里的 fail-soft 探针（探测失败降级为不提示）。
不要重写一份。

**单元会话列表的展开与分页**：新会话出现（`childCount` 增长）时该单元**自动展开** ——
基线取 0，所以面板重挂载时「本来就有会话」也算一次出现；条数不变则尊重用户的手动折叠
（否则每次快照刷新都会把它重新弹开）。分页按 **10 条一页**：`SessionList` 只渲染
`visibleCount` 条，「显示更多」每次再加一页（不是一次全放开）；条数增长时回到第一页 ——
新会话在后端快照里排在非运行组的最前（运行优先组仍在它上面，组内 `updatedAt` 倒序，创建时
`updated_at` 为 now）—— 不重置分页的话，若前面已有不少会话，用户可能要翻页才能看到刚出现的它。

---

## 场景：tab 制造端口与 tab data 字段表 2026-11-02

### 1. Scope / Trigger

新增或修改任何「创建 editor tab」的入口（侧栏会话行、Action Menu、项目引导页、
Histor 恢复、终端 taskCommand）时触发。**禁止手造 `Tab`**：`id` 铸造、`scope` 构造、
占位标题、配额与「创建即激活」都有唯一入口。

## 场景：工作项 store 的异步纪律（2026-11-02）

### 1. Scope / Trigger

- Trigger：Tasks 面板的 Local 工作项是「乐观写入 + 可撤销删除 + 可切换项目」的列表，
  这三件事各自会在**异步返回时**与本地状态打架。
- Scope：`src/features/work-items/store/workItemsStore.ts`、`hooks/useWorkItems.ts`、
  `hooks/useStagePlan.ts`。后端契约见 [../backend/work-items-domain.md](../backend/work-items-domain.md)。

### 2. Signatures

```ts
// 终端 tab（features/terminal/api/taskTerminal.ts）
createTerminalTabIn(workspace: WorkspaceSession, opts: TaskTerminalOptions): boolean;
createTaskTerminal(projectId: ProjectId, opts: { taskCommand: string } & TaskTerminalOptions): boolean;

// agent-chat tab（features/agent-chat/api/openChatTab.ts）
openAgentChatTab(workspace: WorkspaceSession, opts?: OpenChatTabOptions): string;

// 配额上限（唯一数字，shared 里，因为 editorStore 也要用）
// src/shared/utils/terminalTabTitle.ts
export const MAX_TERMINAL_TABS = 10;

// store（feature 域状态，跨域直导走 @/features/work-items/store/workItemsStore）
interface WorkItemsState {
  itemsByProject: Record<string, WorkItem[] | undefined>;  // undefined = 还没加载过
  plan: StagePlan | null;
  loading: Record<string, boolean>;
  errors: Record<string, string | null>;
  load / loadPlan / create / update
  transition(id, to, projectId): Promise<void>
  deleteWithUndo(id, projectId): Promise<void>
  undoDelete(projectId): boolean
  reset(): void
}

// hooks
useWorkItems(projectId: string | null): { items; loading; error; actions }   // actions 引用稳定
useStagePlan(): { plan; loading }
```

### 3. Contracts

- **配额**：`editorStore.addTab` 是硬门；端口用同一个常量产出 `false` 给调用方决定是否提示。
  数字只允许出现在 `shared/utils/terminalTabTitle.ts` —— 放在 features 里 store 取不到
  （防火墙禁止 store → features），历史上的字面量副本就是这样长出来的。
- **键从 tab 自身推导**：`addTab` 用 `tabSpaceKeyOf(tab.scope)` 落键，端口用
  `workspace.key` 激活。**不要**把 `projectId` 当 tab 空间键传（活跃单元是 linked worktree 时
  会激活到另一个空间，表现是「切了 tab 但视图不动」）。
- **占位标题**：agent 名 → agentId → `Terminal N`；真标题由 `resolveTabTitle` 在渲染期覆盖，
  不写回 store。
- **端口只决定身份**：调用方传「哪个单元 / 接谁 / 跑什么」，不传 `kind`、不传 `id`。
  `openAgentChatTab` 的 `data` 补丁里 `kind` 会被端口覆盖。

### 4. tab data 合并（`editorStore.mergeTabData`）

字段表是**唯一登记点**，类型是 `Record<Exclude<keyof X, 'kind'>, MergeRule>`：
加字段不登记 = **编译错误**（此前是静默 no-op：`updateTab` 看起来成功、读回来还是旧值）。

| 规则 | 语义 | 使用者 |
| --- | --- | --- |
| `keep` | `undefined` 读作「这次不更新」 | `file` 必填内容字段；`diff` 全部字段；`terminal`（挂载键 / 恢复标记）；`agent-chat` 的**持久来源** `conversationId` / `sourceSessionId` |
| `clear` | 显式 `undefined` 也是写入（清除） | `file` 可选元数据（`origin` / `virtualUri` / `externalArchive` / `readOnly` 等）；`agent-chat`（切 agent 丢模型、`resume*` 恢复标记一次性消费） |

### 5. Tests Required

- 端口：`agent-chat/api/__tests__/openChatTab.test.ts`（id 唯一 / scope / 标题 / data 透传 /
  `kind` 不可覆盖）；`terminal/api/__tests__/taskTerminal.test.ts`（配额）。
- 合并语义两侧都要钉住：`editorStore.test.ts` 的「agent-chat 字段落盘（clear）」与
  「terminal 字段（keep）」两组。
- 端到端：`live-sessions/components/__tests__/UnitSessionList.test.tsx`（点击会话行 ⇒
  接回 / 续写 / 重建）。

1. **乐观流转用「本地快照」回滚，不重拉列表**。`transition` 先改 stage + 把 `updatedAt`
   提到现在（卡片立刻换列并置顶），失败时把**保存下来的原始项按原索引插回**。
   重拉列表在失败路径上是错的：一次拖拽失败会顺带丢掉期间的所有本地变更，而且慢一个往返。
2. **删除的撤销是「延迟提交」，不是「重新创建」**。`deleteWithUndo` 立刻移出列表，
   5000ms 后才真正 `deleteWorkItem`；窗口内 `undoDelete` 取消定时器并**按原索引放回**。
   重新 `create` 会得到新 id / 新 `createdAt`（偷偷改数据，且后端没有 restore 命令）。
3. **同一项目的 `load` 去重**：`inFlight: Map<projectId, Promise>` 复用而非并发发两次 IPC。
   `loadPlan` 同理（全局一份 plan）。
4. **`reset()` 递增 generation，迟到响应据此丢弃**。切项目后旧的列表响应写进新槽位 =
   同一项目看见另一个项目的任务（与 `file/store` 的 owner 同一纪律）。
5. **错误位只给「没有调用方可以 catch」的失败**：`load` 与 5 秒后的延迟提交写
   `errors[projectId]`；`create/update/transition` 一律 `throw` 给 UI。
   两者都做 = 一次失败报两遍，且常驻横幅会把一次拖拽失败说成"这个项目坏了"。
   `deleteWithUndo` **不在** throw 名单里：它自己不发 IPC（见第 2 条），失败发生在 5 秒后的
   `commitDelete` 里，那时已经没有调用方能 catch。它的 Promise 只会因「没有绑定项目」这类
   **编程错误**而 reject（同 `useWorkItems` 的 `noProject()`）。
6. **`loading` 把"还没问过"也算加载中**：`loading[x] || (itemsByProject[x] === undefined &&
   errors[x] == null)`。只信 `loading[x]` 会让首帧同时满足「空 + 不加载 + 无错误」→ 空态闪一下
   （同 `useTeamList` 的三态纪律）。失败过的空槽位不算，否则错误态永远转圈。
7. **两个计时器会漂移**：`shared/hooks/useToast` 是 3s 且无动作按钮，撤销窗口是 5s。
   所以「还能不能撤销」只以 `undoDelete()` 的返回值为准（`false` = 窗口已过），
   不看 toast/UndoBar 是否还在屏幕上。
   **但 `UndoBar` 自己的计时器必须按被删项重起**：宿主只渲染一个条子（`title` 变、组件不卸载），
   若 effect 不把 `title` 放在依赖里，第二条会继承第一条的起点 —— 它在 t=5s 收起，而 store 里第二条
   的窗口到 t=6s 才关，中间那一秒删除仍可撤销、界面上已经没有入口（同 `useToast` 换消息时
   `clearTimeout` 再排钟）。
8. **延迟提交失败 → 行自己回来**。列表必须容错「突然多一行」，不要当新建卡片做入场动画
   或自动滚动（那是新建的语义）。

### 4. Validation & Error Matrix

| 场景 | 期望 | 风险 |
| --- | --- | --- |
| `load` 失败 | 保留旧列表 + 写 `errors` | 清空列表 = 一次网络抖动变成"数据没了" |
| 同项目并发 `load` | 共用同一个 Promise | 两次写槽位，后到的可能是旧数据 |
| `transition` 失败 | 回滚到原项原索引并 `throw` | 只回滚 stage 不回滚位置 → 卡片乱序 |
| 窗口内 `undoDelete` | 恢复原索引、`deleteWorkItem` **一次都不调用** | 先删后建 = 数据被悄悄改写 |
| 窗口外 `undoDelete` | 返回 `false`，不改状态 | 返回 `true` 会让 UI 谎报撤销成功 |
| 连点同一行删除 | 不提交两次（同 key 覆盖） | 两次 IPC + 第二次 404 |
| `plan === null` | 不画阶段轨（全灰/占位） | 回退写死五列 = 自定义轨永远不生效 |
| 列表顺序 | 渲染期不重排，信 `updatedAt DESC` | 组件内排序与 store 的乐观置顶打架 |

### 5. Good/Base/Bad Cases

- Good：点 stage rail → 卡片立刻换列 → IPC 失败 → 卡片回原位 + toast 报错。
- Base：删除 → 卡片消失 → 5s 后静默落库（用户不操作也就生效了）。
- Bad：删除后「撤销」通过再 `create` 一条实现（新 id、新时间、可能重复）；或 `transition`
  失败后 `load()` 全量重拉。

### 6. Tests Required

store 层（`store/__tests__/workItemsStore.test.ts`，mock **api 层**而非 `invoke`）：
乐观置顶 / 失败回滚原索引 / 并发 load 只发一次 / 删除窗口内撤销零提交 / 窗口外返回 false /
延迟提交失败回位并写错误位 / `reset` 清全部定时器 / **`reset` 后迟到的响应被丢弃**（列表 /
阶段轨 / 在飞的删除失败 —— 三条各持一个 `mine !== generation` 分支，它们是同一条纪律的三条腿）/
**窗口内刷新后再次删除只提交一次**（后端在窗口内仍有那一行，刷新会让它复活）。

组件层：`components/__tests__/UndoBar.test.tsx` —— 5 秒到点收起 + **换一条被删项时计时器重起**
（宿主只渲染一个条子，继承上一条的起点会让第二条的入口早于它的窗口消失）。

hooks 层：`projectId = null` 不发请求且 `items` 引用稳定 / 首帧加载中 / `actions` 跨渲染同引用。

### 7. Wrong vs Correct

#### Wrong
```ts
catch (err) {
  await get().load(projectId);   // 回滚 = 全量重拉（丢本地变更 + 慢一个往返）
  throw err;
}
```
#### Correct
```ts
catch (err) {
  set((s) => patchProject(s, projectId, (list) => insertAt(list, original, index)));
  throw err;                     // 由 UI 决定提示形态
}
```

## 场景：团队 store 的单一数据面（2026-11-11）

### 1. Scope / Trigger

- Trigger：同一支队伍同时出现在**两个观察位**（右侧 dock 的 Team 面板、中心区的看板 / 任务
  详情 tab）。两处各自持有一份快照就会立刻分叉（面板里成员是 Idle、tab 里还是 Running）。
- Scope：`src/features/agent-team/`（`store/teamStore.ts`、`hooks/useTeam*.ts`）、
  `app/dock/wrappers/TeamPanelWrapper.tsx`、`shared/types/tab.ts` 的 `TeamBoardTabData` /
  `TeamTaskTabData`。后端契约见 [../backend/team-domain.md](../backend/team-domain.md) §8。

### 2. Signatures

```ts
// 唯一数据面：快照 + 当前打开的队伍
interface TeamStoreState {
  snapshot: TeamSnapshot | null;      // 唯一真相：由一次 team_snapshot 覆盖
  openTeam: (teamId: string) => Promise<void>;
  refresh: () => Promise<void>;
  reset(): void;
}

// 中心 tab 的两个入口（只搬「打开哪支队、哪个视图」，不搬数据）
interface TeamBoardTabData { kind: 'team-board'; teamId: string; teamName: string; view: 'board' | 'flow' }
interface TeamTaskTabData  { kind: 'team-task';  teamId: string; taskId: string; label: string }
```

### 3. Contracts

1. **快照是唯一真相，事件只是触发器**。`AGENT_TEAM_EVENT`（`shared/events.ts`，红线 5：与
   `agent::team::events` 逐字同名）的载荷只有 `{ rev }`：收到后**重取一次快照**，不在前端
   重建状态机。前端因此不需要补播 / 乱序处理 —— 那是后端的账。
2. **tab 只持有地址，不持有快照**。`TeamBoardTabData` / `TeamTaskTabData` 里没有成员、没有
   任务列表：tab 挂载时若 store 不在该队上，`openTeam` 把 store 拉过去（同一事实两个观察位）。
   详情是**点开才拉**的载荷（红线 4），关 tab 即弃。
3. **团队终端的接回走 `attachSessionId`**。后端建好 PTY 并登记进 live-sessions，前端只渲染：
   `openExistingTerminalTab` 写入 `tab.data.attachSessionId`，由 `TerminalViewBase` 改走
   `attachLiveSession`（探活 + 关分离态），`terminalCache` 依 `attached` **不拥有**该进程。
   不要用「让 tab 自己持一个后端 session id」的老接管写法：那会在关 tab 时误杀团队会话
   （红线 17 的那类第二真相源）。

## 场景：Run/Debug 启动前的保存门（2026-11-24）

### 1. Scope / Trigger

- Trigger：编辑器 tab 有脏缓冲区时点 Run/Debug，构建与运行读取的是磁盘内容 —— 未保存的编辑
  会被静默跳过，表现成「还在跑旧代码」。
- Scope：`src/features/editor/store/saveDirtyFiles.ts`、`shared/contexts/RunPreflightContext.tsx`、
  `features/runner/hooks/useRunActions.ts`、`features/runner/components/{DebugRunButton,DebugPanel}.tsx`、
  `shared/store/taskStore.ts`。

### 2. Contracts

1. **保存判定唯一实现在 editor 域**：`saveDirtyFilesForWorkspace(session)` 从
   `editorStore.tabs[session.key]` 取快照，只处理该 Workspace 的 dirty file tab；命名、可写、
   非 untitled / readOnly / binary / oversized。写入使用 tab 自身携带的 `WorkspaceSession` 与
   `filePath`，不从「当前激活视图」重拼地址。
2. **失败即阻断，不得继续运行旧代码**：untitled / read-only / 写盘失败 / 写盘期间缓冲被再次编辑
   （`buffer-changed`）都返回失败；UI 在创建 Task 会话或 DAP 会话**之前** return。写盘期间用户继续
   编辑时不把新内容误标 clean：保留新 buffer 为 dirty 并阻断本次启动。
3. **同 Workspace 串行/合并**：模块级 in-flight Promise 按 `WorkspaceSession#key` 合并同一批保存，
   完成后删除；不得把它当 dirty 状态镜像（dirty 事实仍只读 `editorStore`）。
4. **跨入口只注入一个动作**：`RunPreflightContext` 由 `useAppShellData` 把
   `fileView.saveDirtyFiles` 注入 `AppProviders`；gutter（`FileEditor → useRunActions`）、TitleBar
   Debug、DebugPanel Rerun 都消费同一个动作。runner 的语言模块与 debug store 不 import editor。
5. **动作绑定发起时的 Workspace**：`TestActionContext.workspace` 在点击时捕获；`runCwdOf` 用它
   派生 cwd，`TaskStore.runTask` 接受 `options.workspace` 并据此定位项目与运行根，避免保存/DAP
   等待期间切换到另一个 worktree 后把任务或构建重定向到新单元。保存完成后再核对 active Workspace，
   已变化则 fail closed。
6. **不代管手动保存**：Ctrl/Cmd+S、Save As、关闭确认仍是原路径；本门只自动保存在 Run/Debug
   启动时需要落盘的 dirty 命名文件。

## 场景：Debug 多会话的四个单源点（2026-11-24）

### 1. Scope / Trigger

- Trigger：Debug 从「一个项目一个会话」改为「同项目多会话并存」，前端所有随调试上下文变化的
  状态必须落到 `sessionId` keyed record。迁移过程中出现了**同一事实多个派生点**的连锁回归
  （title bar 的 Stop 失效、控制指令跨项目泄漏、并发启动盖错输出归属、Run/Debug 会话名不一致）。
- Scope：`features/runner/store/debug/**`、`features/runner/languages/**`、
  `features/runner/components/{DebugPanel,DebugSessionBadge}.tsx`、
  `features/task/components/TaskConsolePanel.tsx`、`shared/utils/sessionLabel.ts`、
  `shared/store/taskStore.ts`。

### 2. Signatures

```ts
// ① 会话状态：唯一形状（禁止 root 单槽别名）
interface DebugSessionRecord {
  info: DapSessionInfo;
  createdSeq: number;          // 前端确定性排序；Rust HashMap 顺序不可信
  originSource: string | null; // 发起调试的文件（无帧回退目标，见 ④）
  frames: StackFrameDto[];
  variables: VariableDto[];
  selectedFrameId: number | null;
  location: StopLocation | null;
  locationSeq: number;         // 位置事件键（与 location 成对写，唯一入口 withStopLocation）
  generation: StopGeneration | null;
  consoleLines: ConsoleLine[];
  error: string | null;
  lastLaunch: DebugLaunchIntent | null;
  // + childrenByRef / expandedRefs / loadingRefs / varErrors
}

// ② 无参动作的目标解析（唯一实现）
function activeTargetId(state, explicit?: string): string | null;

// ③ 会话名：形态 + 退化规则唯一实现（语言无关）
function mainSessionLabel(verb: 'Run' | 'Debug', scope?: string | null): string;
function pathSegment(path: string | null | undefined): string | undefined;

// ④ 显示层投影（不改会话名本身）
function shortSessionLabel(label: string): string;  // 徽标 / Console tab
function fullSessionLabel(label: string): string;   // 下拉 / 悬停 title

// ⑤ 会话建立前的输出：显式项目，无全局单槽
pushConsoleFor(projectId: ProjectId, kind: ConsoleLine['kind'], text: string): void;
```

### 3. Contracts

1. **`sessionsById` 是唯一会话状态面**。`session` / `frames` / `variables` / `location` /
   `consoleLines` / `lastLaunch` / `isLaunching` / `error` 等 root 单槽**必须删除**，不是保留
   兼容层 —— 留着就会出现"读的人用新面、写的人用旧面"。投影一律走
   `sessionSelectors.ts`（`sessionsForProject` / `selectedSessionIdForProject` /
   `selectedSessionForProject`）。
2. **`selectedSessionIdByProject` 是 UI 选择，不是后端资源镜像**。它是 per-project 的表，
   因此**任何"当前是谁"的解析都必须先确定项目**；缺项目时返回 `null`（不动作），
   不得回退到"表里第一个真值"（那是跨项目泄漏）。
3. **无参动作共用 `activeTargetId`**：`stop` / `control` / `clearError` / `resetSession` 的
   缺参目标 = 当前激活项目的选中 session。四个动作各写一套回退 = 四套语义漂移。
4. **输出归属只有两种合法形态**：有 session → `pushSessionConsole(sessionId, …)`；
   无 session（启动前）→ `pushConsoleFor(projectId, …)`。**禁止**第三种（全局可变的
   "当前项目"单槽）—— 两个项目并发启动时后者的 claim 会把前者的行盖到自己的 bucket 上。
5. **会话名由语言模块产出，投影由 shared 层做**。语言模块只负责"作用域怎么算"与用例连接符；
   形态（`<verb> main: <scope>`）与退化规则（`.` / `main` / 空 ⇒ 不前缀）在
   `languages/sessionName.ts` 只有一份。Run 与 Debug 只差动词。
6. **Run 与 Debug 的作用域输入必须同源**。Rust 的 Debug 用
   `resolveCargoManifestDirForFile`（该文件所属 crate）、Run 的命令用
   `resolveCargoManifestDir`（项目根，语义需要）—— **会话名不能用命令的那份**，
   否则 workspace member 的同一用例在两个面板显示不同 crate。
7. **`originSource` 是无帧会话的回退目标**。main 会话以 `stopOnEntry: false` 启动，
   运行中永远没有帧；切换会话时若 `frames.length === 0` 就用 `originSource` 合成一个
   **位置载体**（`SYNTHETIC_FRAME_ID = -1`）复用同一条 tab 生命周期。
   合成帧只回答"打开哪个文件"，**不得**写 `location` / `navigateGoal`（否则会伪造停点）。
8. **同名终态只留最新（结构强制）**：不变式是「同项目同名（`configName` 非空相等或
   `submissionKey` 相等）的终态至多一条」。写入漏斗是唯一入口：`withSessionRecord`（建记录/
   进入终态）与 `patchSessionRecord`（patch 入终态时同样执行）在内部调
   `pruneSameNameTerminalSessions`，新建、事件占位合并、状态事件直建（`eventsSlice`）全部
   经漏斗，新增写入点漏调在结构上被消除（仅 console 行追加不经漏斗，它们 spread 不改变
   身份字段，不变式按构造保持）。live 同名会话不剪（并发调试互不干扰），空 `configName` 且
   无提交键的占位记录不参与去重。异名终态记录仍保留供查看/手动删除；`deleteSession(sessionId)`
   只删除终态记录（live no-op），删除当前选中项后把 `selectedSessionIdByProject[projectId]`
   置 `null`，由 selector 回退到剩余最新会话。重复执行时同名 live 会话靠排队等待处理
   （见第 11 条），不是拒绝、也不是覆盖。
9. **启动忙判定单一来源** `isProjectLaunchBusy(state, projectId) = launchingProjects ||
   buildProgressByProject`。`start` / `startWithConfig` / `rerun` / `startJavaDebug` /
   `runNativeDebug` 全部复用它（构建期同样互斥，避免重复点击产生重复构建与会话）。
   无头构建期间 `buildProgressByProject[projectId]` 驱动面板不确定进度条；构建成功后
   `startWithConfig({ reset: false })` 保留 pending 构建日志，`completeLaunch` 将其并入会话 console。
10. **Console 清理只清当前可见范围** `clearConsole(projectId, sessionId?)`：清
    `projectDiagnostics[projectId]`、`pendingLaunchLinesByProject[projectId]` 与目标（缺省=选中）
    会话的 `consoleLines`；**不动** `projectErrors`、其他项目与其他会话。
11. **重复提交排队（一次运行只跑一次，排队不丢弃）**：
    - 提交身份 `debugSubmissionKey(target, ctx)`（`project|test|lang|file|name` / `project|main|lang|file|line`）
      随 `debugTarget` → 语言 `planDebug` → `startWithConfig` → `registerSession` 落到
      `DebugSessionRecord.submissionKey`；
    - 三道闸门：`debugTarget` 项目级 in-flight 集合（同步占位覆盖 preflight→构建→启动）+
      `waitForNoLiveSubmission`（`hasLiveSubmission` 同提交身份 /
      `hasLiveSessionForConfig` 同 `configName`（覆盖 TitleBar 等无 key 入口）命中 live 时
      **订阅式**等待其进入终态——监听 store 变更即时复核，无轮询）；启动忙（launching/building）
      仍直接放弃本次点击，同名 live 会话则排队等它结束再继续启动，**不触碰现有会话/console/
      构建**（不覆盖上一轮，本次提交不丢弃）。未被阻塞时各入口保持同步直达 `beginLaunch`
      （等待只在命中 live 时进 await）。**等待必须可终结**：缺省 10 分钟超时拒绝 + 可传
      `AbortSignal` 取消；超时/取消由入口翻译为各自失败出口（`failDebugSession` / 项目 console
      + 通知），不得静默挂起也不能把快速拒绝换回无界等待。Java 入口按 `submissionKey` 与
      会话名（= 发给后端的 `testName`，同一 label 函数生成）双维度判定，兼容无提交键的旧记录。
    - `rerun` 先停旧 live 会话，再经 `debug_retry(requestId)` 由后端按 request 快照重建
      build/artifact/session（立即重跑，不必等自然结束）；前端不再持有重放闭包或 recipe。
      Java（JDTLS）同样走 `debug_retry`，warming/unavailable 的交互式修复入口仍在 Java 语言链上。
      旧同名终态记录在新会话注册时剪除（见第 8 条），异名终态记录保留。
    - 会话建立前到达的终态事件（`session_status` terminated / `debug_event` terminated）记入
      `earlyTerminalSessionIds` 墓碑；`registerSession` 消费墓碑落成 `terminated`，避免快速退出
      的测试进程 UI 永远 Running（事件早于 invoke 响应到达时不再被丢弃）。
    - `registerSession` 遇到「旧记录终态、新 info 为 live」的同 id 视为 sessionId 复用
      （后端重启 / HMR），重建空 record 而不是合并旧 `consoleLines`。
12. **Console Clear 按钮不占独立行**：按钮放在 Debug 面板标题栏（console 页签且有输出时显示），
    `DebugConsolePane` 不再自带工具条行。
13. **编辑器 run gutter 运行态**：`isRunTargetRunning(projectId, filePath, target)`
    （runner `runTargetRunning.ts`，经门面导出）是唯一判定——Debug live `submissionKey`
    命中或 testResults 该用例 `running`，精度到单个用例：Run 入口 `beginRun(projectId, filePath,
    caseName)` 记入 `runningCases` 名单（含 `/` 层级前缀链，单跑子测试同样点亮父用例行），
    `statusForCase` 只对名单内（或名单为空时的文件级兜底）
    给 running 占位——单跑 TestA 时兄弟用例不转圈、不禁点。run 贡献 payload 为
    `{ target, running }`：`running` 时图标转圈（`cm-run-marker--running` + `aria-disabled`）且
    `onClick` 吞噬点击，不开菜单、不直跑。刷新信号 `runningSignatureForFile` = 本文件（按
    `debugSubmissionKeyFile` 解析的文件段过滤）live 提交键集合 + 本文件结果版本：会话启停/结果
    推进才变化，别的文件会话与
    console 行洪流不触发本文件 gutter 重建。

### 4. Validation & Error Matrix

| 条件 | 行为 |
|---|---|
| 无激活项目 | `activeTargetId` → `null`；动作 no-op（不猜目标） |
| 激活项目无选择 | `activeTargetId` → 该项目最新 record（`selectedSessionIdForProject` 的回退） |
| 其他项目有选择、本项目无 | 仍取本项目最新；**绝不**用其他项目的选择 |
| 显式 `sessionId` 不存在 | 回退到项目选择（`targetId` 契约） |
| 会话无帧且无 `originSource` | 不打开任何 tab（`revealFrameOf` → `null`），不改编辑器 |
| 会话有帧 | 用选中帧（或帧 0）；`originSource` 不参与 |
| 会话名无 `Run `/`Debug ` 前缀 | `stripSessionVerb` 原样返回；短名投影照常工作 |

### 5. Good/Base/Bad Cases

- **Good**：title bar 的 Stop → `stop()` → `activeTargetId` → 当前项目选中 session → 只停那一条。
- **Base**：Debug 面板的 Stop → `stop(selectedSessionId)` → 显式 id 优先，行为不变。
- **Bad（已修，勿回退）**：
  ```ts
  // ✗ 缺参时 projectId 恒 null ⇒ 恒不动作（Stop 点了没反应）
  const projectId = sessionId ? sessionsById[sessionId]?.info.projectId : null;
  const id = sessionId ?? (projectId ? selectedSessionIdForProject(get(), projectId) : null);

  // ✗ 任意项目的第一个选择 ⇒ 跨项目泄漏
  const id = sessionId ?? Object.values(selectedSessionIdByProject).find(Boolean) ?? null;

  // ✗ 全局单槽反查归属 ⇒ 并发启动串台
  pushConsole(kind, text) { const pid = get().pendingConsoleProjectId; if (pid) … }
  ```

### 6. Tests Required

| 断言点 | 用例 |
|---|---|
| 无参 `stop()` 停当前项目选中 session | `store/debug/__tests__/sessionSlice.test.ts`「无参动作的目标解析」 |
| 无参 `control()` 不发往其他项目 | 同上（`expect(dapControl).not.toHaveBeenCalled()`） |
| 无参 `clearError()` 不再 no-op | 同上 |
| 并发启动不串台（两个 bucket 各自完整） | `__tests__/debugStore.test.ts`「should_not_cross_attributes_between_concurrent_projects」 |
| 切换会话打开发起源 tab 且不伪造停点 | `__tests__/stopReveal.integration.test.ts`「切到无帧的 main 会话」 |
| 有帧时优先停点帧 | `__tests__/debugStore.test.ts`「有帧时优先用停点帧」 |
| Run/Debug 会话名只差动词 | `languages/__tests__/sessionNames.test.ts` |
| Rust Run 用文件所属 crate | 同上「workspace member 的 Run label 用该文件所属 crate」 |
| 短名投影（含 `$` 嵌套类 / TS 文件段） | `shared/utils/__tests__/sessionLabel.test.ts` |
| Console tab 短名 + 全名 title | `features/task/__tests__/TaskConsolePanel.tabs.test.tsx` |
| 同名终态只留最新（注册时剪除）与 `deleteSession` 仅终态 | `store/debug/__tests__/sessionSliceHistory.test.ts`「session history dedupe and deletion」 |
| 构建期忙判定 / 进度态 / `reset:false` 保留构建日志 | `exec/__tests__/nativeDebug.test.ts`「构建进度与互斥」 |
| `clearConsole` 只清当前项目与选中会话 | `store/debug/__tests__/consoleSlice.test.ts`「consoleSlice clearConsole」 |
| 下拉列表终态会话删除按钮（不触发选中） | `components/__tests__/DebugSessionBadge.test.tsx`「history deletion」 |
| Console Clear 按钮与空态 / 启动进度条 | `components/__tests__/DebugPanel.test.tsx`「Console 清理与启动进度」 |
| 调试双击单飞 / 串行重跑仍独立构建 | `hooks/__tests__/useRunActions.test.ts`「ignores a duplicate Debug click…」/「should_build_independently_on_repeated_clicks_without_reuse」 |
| 同 configName / submissionKey 重复提交排队等待、结束后自动启动并剪旧同名终态 | `store/debug/__tests__/sessionSliceHistory.test.ts`「waits for the live … session to end」/ `exec/__tests__/nativeDebug.test.ts`「waits for the live same-target session to end before building」 |
| 等待器：即时返回 / 终态解除 / 超时拒绝 / AbortError / stopSilent 剪枝 / 事件终态剪枝 | `store/debug/__tests__/sessionSliceHistory.test.ts`「waitForNoLiveSubmission」/ `eventsSlice.test.ts`「prunes the earlier same-name terminal…」 |
| Run 精度到用例（runningCases）：兄弟用例不转圈、单跑目标转圈与落库恢复 | `store/__tests__/testResults.test.ts`「beginRun_with_a_case_name…」/ `editor/gutter/__tests__/registry.test.ts`「should_spin_only_the_running_case_marker…」 |
| gutter 执行按钮运行态：转圈 + 禁点，Debug/Run 双源判定 | `editor/gutter/__tests__/contribution.test.ts`「runContribution」/ `registry.test.ts`「should_spin_and_block_the_run_marker…」/ `runner/__tests__/runTargetRunning.test.ts` |
| 早期终态事件墓碑（register 前到达的 terminated 仍落终态） | `store/debug/__tests__/eventsSlice.test.ts`「early terminal tombstones」 |
| sessionId 复用（终态→live）重建 record 不继承旧输出 | `store/debug/__tests__/sessionSlice.test.ts`「resets stale terminal record…」 |

**变异验证**：上述每条都先验证过"撤销修复即红"。特别地，`stop()` 与 `clearError()` 的回归
在修复前**没有任何用例覆盖** —— 现有 `DebugRunButton` 测试把 `stop` mock 成 `vi.fn()`，
只断言"被调用"、不断言"停对了谁"。**教训**：mock 掉动作本身时，"动作做对了什么"必须另有断言。

### 7. Wrong vs Correct

#### Wrong（多派生点）

```ts
// sessionSlice.ts —— 三个动作三套回退
stop: async (sessionId) => {
  const projectId = sessionId ? get().sessionsById[sessionId]?.info.projectId : null;
  const id = sessionId ?? (projectId ? selectedSessionIdForProject(get(), projectId) : null);
  …
},
control: async (action, sessionId) => {
  const id = sessionId ?? Object.values(get().selectedSessionIdByProject).find(Boolean) ?? null;
  …
},
clearError: (sessionId) => { if (sessionId) … },   // 无参 = 静默 no-op
```

#### Correct（一个派生点 + 显式项目）

```ts
// sessionLaunch.ts —— 唯一实现
export function activeTargetId(state, explicit?: string): string | null {
  const activeProjectId = useProjectStore.getState().activeProject?.id ?? null;
  return targetId(state, activeProjectId, explicit);   // 无项目 ⇒ null ⇒ 不动作
}

// sessionSlice.ts —— 四个动作共用
stop: async (sessionId) => { const id = activeTargetId(get(), sessionId); if (!id) return; … },
control: async (action, sessionId) => { const id = activeTargetId(get(), sessionId); … },
clearError: (sessionId) => { const id = activeTargetId(get(), sessionId); if (id) … },
resetSession: (sessionId) => { const id = activeTargetId(get(), sessionId); … },
```

**判据（可迁移）**：一个「当前是谁」的问题，如果在 N 个动作里出现 N 种回退写法，
那不是 N 个 bug，是**一个事实缺一个所有者**。修法是给它一个唯一解析函数，而不是逐处修回退。

---

## 场景：底部固定面板单槽占用 + 按项目记忆 2026-11-25

> **存储形态已在 2026-12-14 变更**（结论不变）：`ownerByProject` 并入单容器
> `uiStateStore.byProject[id].bottomPanel`（持久化），并新增 `bottomPanelLocked` 否决位；
> `bottomPanelStore.ts` 已降为无状态 facade。读本场景时把 `ownerByProject` 当成
> `byProject[*].bottomPanel`，另见「窗口视图状态按项目分槽 + 用户否决位 2026-12-14」。

### 1. Scope / Trigger

- Trigger：改 `src/app/panels/`（固定面板 registry / PanelHost）、Task Console / Debug / Problems
  三个底部面板的显隐、状态栏 `ConsoleItem` / `DebugItem` / `ProblemsItem`，或看到「底部面板叠着」
  「切项目后空面板还开着」。
- Scope：`src/shared/store/bottomPanelStore.ts`（唯一表示）、`src/app/panels/`（渲染闸门）、
  三个面板组件、三个状态栏 item。

### 2. 唯一的表示

```
bottomPanelStore.ownerByProject: Record<ProjectId, BottomPanelId>
BottomPanelId = 'task-console' | 'debug' | 'problems'
```

（2026-12-14 后：`uiStateStore.byProject[projectId].bottomPanel`，同一形状、同一语义。）

**单值映射就是互斥的全部实现**：「两个底部面板同时可见」在这个表示下不可表达。
不要退回「三个布尔 + 打开 A 时顺手关 B」—— 补偿式互斥只覆盖被显式连线的边
（历史上 console↔debug 连了，problems 一条都没接），新增面板必然漏。

**键是项目身份**：切项目 = 换键读取，上一个项目的占用不会被继承。数据侧早已按项目分槽
（`consoleSessions[].projectId` / `diagnosticsByProject[projectPath]` / `sessionsById[].info.projectId`），
可见性必须同构，否则出现「数据空、面板开」。

### 3. 三条动作语义（不得混用）

| 动作 | 语义 | 允许的调用方 |
| --- | --- | --- |
| `openPanel(projectId, id)` | **确保态**（幂等，目标态 = 参数态） | 命令式流程：跑任务 / git 控制台 / LSP 日志 / Debug 启动 / DAP 输出到达 / 启动失败 / `View Problem` |
| `togglePanel(projectId, id)` | **翻转态** | 只有用户显式动作：状态栏 item、面板关闭按钮 |
| `closePanel(projectId, id)` | **带 id 守卫**的清空（占用者不是 `id` 时 no-op） | 关闭按钮、「该项目已无会话」的联动 |

`closePanel` 的 `id` 守卫不可省：否则「先开 A 再关 B」会误清 A —— 这是补偿式互斥的经典翻车形态。
判据出处见本文「14. 一个动作名承载两种意图（确保态 vs 翻转态）」。

### 4. 渲染闸门只有一处

`src/app/panels/PanelHost.tsx`：bottom placement 只渲染 `owner === id` 的那一项。

- 三个面板组件**不再持有可见性**：没有 `if (!open) return null`，没有 `panelOpen` 订阅。
  挂载即可见。
- 未占用的面板**根本不 mount** —— 比「渲染后早退」更强：懒加载、事件订阅、轮询都不发生
  （`TaskConsolePanel` 的 LSP 日志轮询因此只在该面板真正可见时跑）。
- 新增固定面板 = 在 `registry.ts` 加一条 + 扩 `BottomPanelId` 联合；`tsc` 会强制两处一致。

### 5. 项目身份的换算

- console / debug 的写入方作用域内本来就有 `ProjectId`，直接传。
- problems 的诊断按 `projectPath` 定址，但**可见性是项目级**：`viewProblemAt(ctx)` 经
  `selectProjectIdByPath(projectState, ctx.projectPath)` 反查（`projectStore` 的 selector，
  不是自造路径归一，也不是在别处存一份 path→id 映射）。解析不出项目时 **no-op** —— 不猜一个
  项目去占用它的槽位。

### 6. 后台项目的事件

DAP 输出到达这类**可能属于非当前项目**的事件，用 `record.info.projectId` 写它**自己**的槽位，
不写「当前激活项目」的。这与 `state-management.md`「按项目解析目标」同源：不知道发给谁时
不能拿别人的选择补自己的空缺。

### 7. Validation & Error Matrix

| 场景 | 输入 | 预期 |
| --- | --- | --- |
| 打开另一个面板 | `openPanel(p,'debug')` 后 `openPanel(p,'problems')` | 占用者 = `problems`（不是两个都开） |
| 关别人的面板 | 占用者是 `problems`，`closePanel(p,'task-console')` | no-op，占用者仍是 `problems` |
| 切到从未开过面板的项目 | `activeProject` 换成 B | 底部为空（不继承 A 的占用） |
| 切回原项目 | 换回 A | 恢复 A 离开时的占用 |
| 无激活项目 | `activeProjectId === null` | 底部为空 |
| 关闭 console 最后一个 tab | 该项目已无 console 会话 | 清该项目槽位；仍有会话则保持展开 |

### 8. Tests Required

| 层 | 文件 | 覆盖 |
| --- | --- | --- |
| store 契约 | `src/app/panels/__tests__/bottomPanelExclusivity.test.ts` | 幂等 / 互斥 / id 守卫 / toggle / 项目隔离 / null 项目 |
| 渲染闸门 | `src/app/panels/__tests__/PanelHost.test.tsx` | 同时只挂载一个面板、切项目不继承、切回恢复 |
| 互斥矩阵 | `src/app/panels/__tests__/bottomPanelExclusivity.test.ts` | 三种两两组合 + 轮转（每轮恰好一个可见） |
| 自动打开 | `taskStore.console.test.ts` / `useRunActions.test.ts` / `debugStore.test.ts` / `debugConsole.test.ts` / `nativeDebug.test.ts` / `useGitActions.test.ts` | 命令式流程落到**该项目**槽位；关 tab 的按项目联动 |
| 入口 | `ProblemsItem.test.tsx` / `ProblemsPanel.test.tsx` | 高亮只反映本项目占用；关闭按钮带 id 守卫 |

### 9. Wrong vs Correct

#### Wrong（已删除，不得复活）

```ts
// 三个独立布尔 + 注册 closer 补偿
taskStore.consolePanelOpen: boolean
debugStore.panelOpen: boolean
lspStore.problemsPanelOpen: boolean
registerTaskConsoleCloser(...) / registerDebugPanelCloser(...)
withExclusiveDebugPanel(中间件)
```

#### Correct

```ts
// 命令式流程（确保态）
useBottomPanelStore.getState().openPanel(projectId, 'task-console');

// 用户点击（翻转态）
onClick={() => togglePanel(activeProjectId, 'task-console')}

// 关闭按钮（带 id 守卫）
onClick={() => closePanel(activeProject.id, 'problems')}

// 渲染闸门（唯一）
const owner = useBottomPanelStore((s) => selectBottomPanelOwner(s, activeProjectId));
```

### 10. 测试判别力：互斥用例必须同时断言「接管者出现」与「原占用者消失」

`PanelHost` 的互斥用例最初只断言 `queryByTestId('task-console-panel')` 消失 —— 而 mock
registry 里**没有** `problems` 项，于是「owner = problems 时什么都不渲染」这个退化实现
照样全绿（实测变异验证：删掉过滤 → 红；只让 problems 不渲染 → **旧断言仍绿**）。

**判据（可迁移）**：验证「A 让位给 B」时，**两半都要断言** —— B 出现 + A 消失。
只断言「A 消失」的用例等价于断言「A 消失了」，与「谁接管」无关；任何「接管者自己坏掉」
的实现都能通过。这与 `unit-test/frontend-testing.md` §11「夹具要放进分歧点」同源：
断言面选错，缺陷实现也能绿。

变异验证记录（2026-11-25）：

| 变异 | 预期 | 实测 |
| --- | --- | --- |
| `PanelHost` 去掉槽位过滤（回到原始缺陷：全部平铺） | 红 | 3 条红 |
| `PanelHost` 让 `problems` 永不渲染（旧断言骗得过的退化） | 红 | 1 条红（**补断言前为绿**） |
| `closePanel` 去掉 `id` 守卫 | 红 | 1 条红 |

## 场景：team 执行记录的快照刷新（2026-11-26）

### 1. Scope / Trigger

- Trigger：Tasks 详情里的「执行」区现在有两档记录（`single` 指向终端 tab、`team` 指向团队）。
  `team` 那一档的状态**只能**向执行域问——前端手里那份 `snapshot` 是缓存。
- Scope：`src/features/work-items/hooks/useTeamRunSnapshots.ts`、`hooks/useRunTeamWorkItem.ts`、
  `components/WorkItemRunsSection.tsx`、`app/dock/wrappers/TasksPanelWrapper.tsx`。后端契约见
  `../backend/work-items-domain.md` §5.5 与 `../backend/team-domain.md` §10。

### 2. Signatures

```ts
// hooks/useTeamRunSnapshots.ts
useTeamRunSnapshots(teamRunIds: readonly string[]): {
  byRunId: Record<string, TeamRunRefreshResult>;   // runId → { run, target }
  refresh: () => void;
  refreshing: boolean;
};

// hooks/useRunTeamWorkItem.ts
startableLeadIds(rows: LaunchableAgent[] | null): string[];              // 纯函数
defaultTeamLeadId(projectId: string | null, startableIds: readonly string[]): string | null;
useRunTeamWorkItem(projectId, showToast): { dispatch, dispatching, startableIds, defaultLeadId, leadsLoading, leadsError };
```

### 3. Contracts

1. **快照是缓存，判定在团队板**。前端不复制 `TeamTaskState` 的终结判据；`done` 只可能来自
   后端的 `task_counts` 投影（空板 = `running`，不是完成）。
2. **不轮询**：只在「打开详情」与「手动 ↻」两个瞬间刷。把 `refresh` 挂进依赖驱动每帧重跑，
   就等于把 design §4.6 的「不自动轮询」改掉了。
3. **数组依赖要折成字符串**：`teamRunIds` 每次渲染都是新数组，直接进 `useCallback` 依赖会让
   effect 每帧重跑；用 `ids.join(',')` 当依赖，再在 effect 内切回来。
4. **代际守卫**：详情岛随选中项反复挂载/卸载，而一次刷新是 N 个 `invoke`。没有守卫时，切到
   另一个工作项后落地的旧响应会把**上一个工作项**的团队地址写进这一排记录 —— 点 [Open team]
   会打开另一个队。
5. **单条失败不抹掉旧值**：`Promise.allSettled` 逐条落地，失败的 run 保留上一次成功的快照。
   错误不再造第二条通道（run 自己的 `snapshot` 与 ↻ 已经够了）。
6. **显示的是刷新后的那份**：`displayRuns = runs.map(r => byRunId[r.id]?.run ?? r)`。不写回
   store、不重拉列表 —— 后端已经写回去了，下一次 `reload()` 自然一致。
7. **团队地址来自团队自己的行**：`teamTarget.projectId` / `workspaceWorktree` 由后端带回，
   打开面板时经 `WorkspaceSession.of(...)` 铸单元 key（红线 12）。用当前激活项目替代会让面板与
   终端落到另一棵树下面。
8. **队长候选只有一个来源**：`team_launchable_agents(role=lead)`（后端准入表投影）。前端第二
   次筛选（`enabled && command`）就是第二套判据，后端一变它就开始放行必然被拒的选项。

### 4. Validation & Error Matrix

| 场景 | 期望 | 风险 |
| --- | --- | --- |
| 团队已删 | run → `unknown` + [Open team] 置灰（title 说明） | 画成 `failed` 会让「用户关掉」看起来像「跑挂了」 |
| 没有可当队长的 CLI | `Dispatch to team` 置灰 + **可见一行理由** + 零 IPC | 隐藏入口会让用户以为功能不存在 |
| 部分成功（后端给 `warning`） | 原样 toast（`error`）+ 仍然重读记录 | 只报成功 = 谎报；只报失败 = 用户永远不去那个真实存在的团队 |
| 连点 | 同步闩（`useRef`）拦住第二次，零重复 IPC | `setState` 是异步的，只靠 state 会开两个团队 |
| 选中的 CLI 不可启动 | toast + 零 IPC | 把必然被拒的请求发出去只是多一条错误 |
| 刷新单条失败 | 保留旧快照，不阻塞其它条 | 整排一起变成错误会让一次抖动看起来像「全部团队没了」 |

### 5. Tests Required

- `hooks/__tests__/useRunTeamWorkItem.test.ts`：候选只收 `refusal === null` / 缺省收敛 /
  指令文本与 `renderWorkItemInstruction` **逐字相同** / 无项目与不可启动时零 IPC / 连点只发一次。
- `components/__tests__/WorkItemRunsSection.test.tsx`：队长下拉候选、点一下派活 + 重读、
  部分成功 toast、无队长时置灰 + 理由、`Open team` 用刷新带回的地址、团队已删置灰、
  未注入回调时置灰。
- `app/dock/wrappers/__tests__/TasksPanelWrapper.wiring.test.tsx`：`activateUnit(团队自己的
  项目+工作树) → openTeam → activateView(panel:team)` 的顺序。

## 场景：Run with agent 的两种启动形态（2026-11-27）

### 1. Scope / Trigger

- Trigger：真实反馈「run with agent 根本打不开对应的 agent」—— 点了以后只有一个**空白终端**。
  根因不是终端坏了：`buildAgentPromptCommand` 在没有 `interactive_prompt_args` 时回落到
  `prompt_args`（headless），于是 `pi` / `claude` 被拼成 `pi -p '<指令>'` / `claude --bare -p '<指令>'`。
  那是一次性/print 形态：**不显示 TUI**、跑完才输出、工具审批无人应答。
- Scope：`src/shared/utils/agentPromptCommand.ts`（`planAgentSessionLaunch`）、
  `src/features/work-items/hooks/useRunSingleWorkItem.ts`、`src/features/terminal/api/taskTerminal.ts`、
  `components/TerminalViewBase.tsx`（`initialPrompt` 的一次性消费）。

### 2. Signatures

```ts
// 纯函数：形态选择（数据驱动，不按 CLI 名分支）
type AgentSessionLaunch =
  | { kind: 'prefill'; taskCommand: string }     // CLI 自带交互式 prefill（opencode --prompt）
  | { kind: 'typed'; initialPrompt: string };    // 先开 TUI，再投递第一条消息
planAgentSessionLaunch(agent, prompt): AgentSessionLaunch

// 终端端口（二选一，`taskCommand` 赢）
createTaskTerminal(projectId, { agentId, taskCommand? , initialPrompt? }): string | null

// tab data（一次性；`clear` 合并规则）
TerminalTabData.initialPrompt?: string
```

### 3. Contracts

1. **判据只看数据**：`(agent.interactive_prompt_args ?? []).length > 0` ⇒ `prefill`，否则 `typed`。
   不按 agent 名分支（红线 15 的同族纪律：换 CLI 是加一行配置，不是加一个 `if`）。
2. **headless 参数不是「开会话」的形态**。`prompt_args` 只配「跑完即退」的一次性动作
   （编辑器 AI 动作走的就是它，那边刻意不进 TUI —— 别去"统一"它）。
3. **投递协议是两笔**：正文用 bracketed paste 包住（`ESC[200~ … ESC[201~`，多行原样落进输入框，
   不会在第一个换行处提交）→ 150ms → 单独一笔 `\r`。与团队投递
   （`backend/team-domain.md` §2.2 的 `PtyWritePlan`）同一条协议、同一个理由。
4. **一次性消费**：`TerminalViewBase` 投递成功回调 `onInitialPromptConsumed`，宿主用
   `updateTab(..., { initialPrompt: undefined })` 清掉（`editorStore` 的 `clear` 规则）。
   不清的表现是「切走再切回，agent 又收到同一条指令、再干一遍」。
5. **投递失败不清标记**：`pasteIntoAgent` 任一笔 emit 失败即返回 `false`，标记留在 tab 上 ——
   下一次挂载重试一次，比静默丢掉一条指令好。
6. **`taskCommand` 与 `initialPrompt` 互斥**：有 `taskCommand` 时 PTY 直接跑命令、没有可打字的
   TUI，端口把 `initialPrompt` 丢掉（不是"两个都发"）。
7. **投递正文必须等 TUI 就绪，不能用固定延时**：启动命令 `pi\r` 发出 ≠ TUI 可接收输入
   （`pi` 启动要加载插件，输出持续数秒；此前写完命令 150ms 就投递，bracketed paste 落进
   shell，用户看到裸 `^[[200~…` 且消息丢失）。就绪的判据是**启动命令之后出现过新 PTY 输出，
   且随后静默满 `AGENT_READY_QUIET_MS`（500ms）**；`AGENT_READY_TIMEOUT_MS`（20s）兜底，
   超时仍投递一次，绝不让指令永久悬挂。探针由 `TerminalViewBase` 的 `writeChunk`
   （输出唯一入口）维护（零长度 chunk 不算输出）。实现与判据：
   `terminal/utils/agentAutoLaunch.ts` 的 `waitForAgentReady` +
   `utils/__tests__/agentAutoLaunch.test.ts`（持续输出不判就绪、静默窗口、超时）。
8. **「提交已运行 CLI 的输入」也必须两笔**：`insertToTerminalTarget(..., { submit: true })`
   （编辑器选中 AI 动作的终端目标）复用 `pasteIntoAgent` —— bracketed 正文 → 150ms → 单独 `\r`。
   禁止一次写 `text + '\r'`：正文含换行时 TUI 会在第一个换行处提交，多行问题只剩第一行；
   也禁止把 `\r` 塞进 bracketed 包裹（包裹内回车只是粘贴正文，不会提交）。
   判据：`features/terminal/components/__tests__/terminalRouting.test.ts` 的
   `submit: true → bracketed 正文一笔，150ms 后回车单独一笔`。
   **所有「发消息给已运行 agent」的入口都走它**：选区 AI 的 `cli-terminal` 目标、
   诊断 AI 动作、diff 评审（`useEditorAgentActions.sendToAgent`）。历史上那三处各写
   一次 `` `${message}\r` ``，多行 diff 正文会被 TUI 在第一个换行处提前提交。
9. **新开终端必须选启动形态**：编辑器 AI 的 `new-cli` 与诊断路径复用
   `planAgentSessionLaunch`（`editor/selection-ai/agentTerminalLaunch.ts`），不直接
   `buildAgentPromptCommand` —— 后者对 headless CLI（`pi -p` / `claude --bare -p`）会拼出
   「跑完即退、无法继续对话」的命令。`prefill` → `taskCommand`；`typed` → `initialPrompt`
   （终端域挂载后投递）。判据：`agentTerminalLaunch.test.ts` 的 headless 用例断言
   `initialPrompt: 'fix it'` 且**没有** `taskCommand`。

### 4. Validation & Error Matrix

| 场景 | 期望 | 风险 |
| --- | --- | --- |
| CLI 有交互式 prefill（opencode） | 一条命令 `opencode --prompt '…'`，无首条消息投递 | — |
| CLI 只有 headless（pi / claude） | `pi` 先起来（TUI），再把指令粘贴 + 回车 | 拿 `-p` 当会话 = 空白终端（本次事故） |
| `taskCommand` 与 `initialPrompt` 同时给 | 只用 `taskCommand`，不重复投递 | 重复投递 = 对话里两条一样的指令 |
| 没有 `tabAgentId` | 一个字节都不写 | 写进去会变成 shell 的输入 |
| 投递中 PTY 退出 | emit 失败 → 保留标记，下次挂载重试 | 静默清标记 = 指令永久丢失 |
| tab 重挂载（切走再切回） | 已清标记 ⇒ 不重发 | 未清 ⇒ agent 再干一遍 |

### 5. Tests Required

- `shared/utils/__tests__/agentPromptCommand.test.ts`：`planAgentSessionLaunch` 的两分支 +
  空数组算「没有交互式形态」+ 多行原样保留。
- `features/work-items/hooks/__tests__/useRunSingleWorkItem.test.ts`：headless CLI 必须走
  `initialPrompt`（**断言 `taskCommand` 为 `undefined`** —— 这条是本次事故的反例）。
- `features/terminal/api/__tests__/taskTerminal.test.ts`：`initialPrompt` 落进 tab data；
  两个都给时 `taskCommand` 赢。
- `features/terminal/components/__tests__/TerminalViewBase.initialPrompt.test.tsx`：
  `pi\r` → bracketed paste 正文 → 单独 `\r` → 回调一次；有 `taskCommand` / 无 `tabAgentId` 时零写入。

## 场景：编辑器 AI 动作投递到 Agent Chat（2026-12-07）

### 1. Scope / Trigger

- Trigger：编辑器选区面板要让用户把 AI 动作发到「已打开的 Chat」「新建 Chat（指定 Agent+模型）」。
  既有投递 `insertAgentInput` 经 **composer 注册表**，只对**已挂载**的 composer 有效；而
  `PaneContent` 只渲染每组激活 tab ⇒ 后台 tab 的 composer 根本不在注册表里，投递返回 false。
  新建 tab 更不存在「挂载后再投递」的入口。
- Scope：`src/shared/types/tab.ts`（`AgentChatTabData.pendingPrompt`）、
  `src/features/agent-chat/api/deliverChatPrompt.ts`、
  `src/features/agent-chat/hooks/usePendingPromptConsumer.ts`、
  `src/features/editor/selection-ai/dispatchSelectionAi.ts`。

### 2. Signatures

```ts
// tab data（一次性；`AGENT_CHAT_DATA_FIELDS` 的 `clear` 规则）
AgentChatTabData.pendingPrompt?: { text: string; autoSend: boolean; nonce: string }

deliverChatPrompt(session, tabId, { text, autoSend }): boolean   // mergeTabData + activateTab
mintPendingPrompt(text, autoSend): AgentChatPendingPrompt        // nonce 的唯一铸造点
```

### 3. Contracts

1. **投递写在 tab data 上，不写注册表**：注册表只回答「现在有没有人接住」，而 Chat 的输入框
   随激活状态挂载/卸载 —— 用它做投递会把「tab 存在但未激活」误判为失败。`pendingPrompt` 是
   持久在 tab 上的一次性指令，激活后由消费方取走。
2. **单一消费点**：`usePendingPromptConsumer` 在 `AgentChatTabView` 挂载期间消费；条件同时满足才动手
   —— pending 存在、composer 编辑器已登记（`getComposerEditor`）、模型已落定（无 `modelId` /
   已选中目标 / 目录非 loading）、store 里的 `nonce` 仍匹配。
3. **nonce 幂等**：消费前按 nonce 校验、消费后清空；StrictMode 双挂载与快速激活切换都不会重复发送。
4. **`autoSend: false` 只预填**；`streaming` 中即使 `autoSend` 也只预填（不丢弃、不排队）。
5. **模型目录用「落定 agent」询问**：`useAgentModels(selectedAgent.id)`，不是 tab data 里可能为空的
   `agentId` —— 用意图值会把新建 tab 判成 `unsupported`，模型落定条件失真（quality §14）。
   多个消费者（聊天、翻译、选区面板）共享同一目录：请求级缓存在 `useAgentModels`
   （`fetchAgentModels`，同一 agent 只发一次 IPC，失败不缓存；`invalidateAgentModels`
   是唯一失效口，`reload()` 先失效再重取）。**不要**让上层把 catalog 逐层下传。
   单测共享模块缓存 → 每个用例前 `invalidateAgentModels()`。
6. **未指定 Agent 的 new-chat 不透传 `modelId`**：否则会把上一个 agent 的模型 id 写进新会话。

### 4. Validation & Error Matrix

| 场景 | 期望 | 风险 |
| --- | --- | --- |
| 目标 tab 未激活 | 投递成功，激活后消费 | 用注册表投递 ⇒ 静默 false |
| Chat 正在输出 + autoSend | 只预填 | 丢弃 = 用户消息消失 |
| 模型目录 loading → available | 等到落定再消费 | 抢跑 = 用默认模型发送 |
| 模型目录 error | 视为已落定，用 agent 默认模型发送 | 永远不消费 = 面板看似无效 |
| StrictMode 双挂载 | nonce 只消费一次 | 重复发送两条一样的消息 |

### 5. Tests Required

- `features/agent-chat/api/__tests__/deliverChatPrompt.test.ts`：写入 + 激活；目标不存在 / 非 chat 返回 false。
- `features/agent-chat/hooks/__tests__/usePendingPromptConsumer.test.ts`：插入、autoSend 提交、
  streaming 只预填、nonce 幂等、模型未落定不消费、目录 agent 用落定值。
- `features/editor/selection-ai/__tests__/dispatchSelectionAi.test.ts`：四种目标各自调对端口；
  new-chat 的 `agentId` 为空时不透传 `modelId`。
- `shared/store/__tests__/editorStore.test.ts`：`pendingPrompt` 写入可读回、显式 `undefined` 清除
  （变异验证：删 `clear` 规则 ⇒ 红）。

## 场景：终端 tab 空间的单快照分类（2026-12-07）

### 1. Scope / Trigger

- Trigger：编辑器选区 AI 的目标候选需要「全部 tab 的视觉序 + Agent CLI 终端 + agent-chat」三份视图。
  初版分别调 `agentCliTabs`、`foregroundAgentChatTabs`、`selectOrderedTabs` → 三次 store 读、
  两次排序，且「前台置顶」混进了应当纯视觉序的候选列表。

### 2. Signatures

```ts
// src/features/terminal/components/terminalRouting.ts（经 `@/features/terminal` 门面）
categorizeSessionTabs(session): {
  ordered: ForegroundTarget[];   // 全部 tab，纯视觉序（布局 tabIds）
  agentCli: ForegroundTarget[];  // 同序 filter
  agentChat: ForegroundTarget[]; // 同序 filter
}
```

### 3. Contracts

1. **一次 store 读取、一次排序**：`sessionTabSpace` 是唯一快照；三类视图都是它的派生，
   调用方不再自读 store、不自带 `sort`。
2. **两种顺序语义不可混用**：候选列表用**纯视觉序**（下拉里不能因「当前激活」跳序）；
   「消息该落到哪个」用 `foregroundAgentCliTab`（**激活优先**，内部 `pickFirst`）。
3. **谓词单源**：`isAgentCliTab`（terminal + `agentId !== null`）与 `isAgentChatTab`
   只在本文件定义，其他入口从 `categorizeSessionTabs` 派生。
4. **`isFallback` 只此一处计算**（`foregroundTargetOf`）；派发器不得自己比较 activeTabId。

### 4. Tests Required

- `terminalRouting.test.ts`：候选按纯视觉序 + `foregroundAgentCliTab` 激活优先；跨 session 隔离；
  `categorizeSessionTabs` 三类视图同序。

---

## 场景：连接 = 环境的派生视图（单一存在性）2026-12-07

### 1. Scope / Trigger

- Trigger：SSH / WSL 项目「添加成功但侧栏不显示、重启即丢」。根因是**同一事实两份表示**：
  项目存在性在 `project_manager`，而侧栏渲染还要求 `connectionStore.remoteEntries` 命中。
  第二个同族缺陷：凭据有三份表示（`environment.auth` / `entry.saved_auth` / `remoteAuthStore`），
  其中后两者在重启后为空 ⇒ 点 SSH 分组头的「+」永远报 `Credentials are required`。
- Scope：`src/features/project/utils/groupProjects.ts`、`src/shared/hooks/useConnectionProjects.ts`、
  `src/shared/utils/connectionIdentity.ts`、`src/shared/utils/remoteProject.ts`、
  `src/features/connection/hooks/useRemoteAuthRequest.ts`、`src/features/project/api/projectApi.ts`
  （后端侧见 `add_connection_project` / `set_remote_project_auth`）。

### 2. Signatures

```ts
// 连接身份的唯一实现（分组键 = 连接身份；禁止各消费点自拼）
function remoteConnectionKey(env: { host: string; port: number; username: string }): string;
function connectionKeyOf(environment: ProjectEnvironment): string | null; // Local → null
function remoteEnvironmentForConnection(projects: Project[], key: string): RemoteEnvironment | null;
function projectsOfConnection(projects: Project[], key: string): Project[];

// 分组：**单输入**（不再接收 remoteEntries）
function groupProjects(projects: Project[]): {
  localProjects: Project[];
  wslGroups: { distro: string; projects: Project[] }[];
  remoteGroups: { key: string; host: string; port: number; username: string; projects: Project[] }[];
};

// 创建 / 写回凭据：存在性与凭据都只经命令，前端只送「环境 + 路径 + 元数据」
function addConnectionProject(input: ConnectionProjectInput): Promise<Project>;
function setRemoteProjectAuth(projectId, auth: AuthMethod, remember: boolean): Promise<Project>;

// 凭据判据：**单输入**（没有第二份 map 可传）
function remoteAuthOf(project: Project | null): AuthMethod | null;      // 'Unset' → null
function needsRemoteAuthOf(project: Project | null): boolean;           // 远程 ∧ 'Unset'
function remoteTargetOf(project: Project | null): { host; port; username } | null;
```

### 3. Contracts

1. **存在性唯一**：非 Local 项目的唯一创建入口是后端 `add_connection_project` →
   `ProjectManager::add_project_with_env`（`Local` 保留路径存在性 + 本地 git 探测，其他环境两者都跳过，
   `git_info = null`）。前端**不得**就地构造项目对象。
2. **渲染单输入**：侧栏分组是 `projects` 的纯函数；分组键 = 环境身份
   （`host:port:username` / `distro`），裸 host 别名匹配会把同 host 不同端口串成一组。
3. **添加是事务**：`add_connection_project` → 追加 `projectStore.projects` → `saveSession()`；
   任一步失败都不写 UI 状态（禁止「界面成功、后端没有」的半态）。
4. **删除走投影入口**：`dropProjectsFromStore(ids)`（`projectStore`）是删项目的唯一投影写入口，
   它同时清 `activeProjectId` / `activeProject`。删除「服务器 / 发行版分组」= 删除其下全部项目，
   必须经 `confirmRemoval`（`confirmStore.confirmAction`）二次确认，确认框要说出项目数（D2）。
5. **凭据一份表示**：唯一载体是 `ProjectEnvironment::Remote.auth`。
   `AuthMethod::Unset`（TS 侧是字符串字面量 `'Unset'`，Rust 外部标记枚举的 unit variant）
   **是合法状态**：表示「尚未输入 / 重启后未记住」。判据不读任何 store 副本。
   三层语义：`'Unset'`（无可用凭据）· 真实凭据（运行期可用）· `Project.remember_credentials`
   （**只**决定落盘时是否把真实凭据降级为 `'Unset'`，D1 默认不记住）。
6. **`connectionStore` 已删除**：`remoteEntries` / `wslEntries` / `remoteAuthStore` /
   `pendingAuthEntry` 全部不再存在。「输入凭据」的编排只有一处
   （`useRemoteAuthRequest`），它按 `activeProject` 派生待鉴权目标，
   成功后经 `set_remote_project_auth` 写回后端 → 换掉投影 → 落盘。

### 4. Validation & Error Matrix

| 条件 | 期望 |
| --- | --- |
| 非 Local 环境 + 本机不存在的路径 | 创建成功，`git_info = null` |
| Local 环境 + 路径不存在 | `Err`，且不留半截项目 |
| 相对路径 / 含 `..` / host 空 / username 空 / port 0 | `InvalidInput`（命令边界拦下） |
| 创建命令失败 | store 不变、不落盘、错误上抛给对话框 |
| 同 host 不同 port / username | 两个独立分组（不串组） |
| 重启后（`auth == 'Unset'`） | 项目仍可见；凭据页出现；`set_remote_project_auth` 可补齐 |
| `remember_credentials = false` | 落盘时 `environment.auth` 降级为 `'Unset'`（凭据不写盘） |
| `remember_credentials = true` | 真实凭据原样落盘（免密重连） |
| 对 Local / WSL 项目写凭据 | 后端 `bail!`（编程错误，不静默忽略） |
| `set_remote_project_auth` 传 `Unset` | 命令边界 `InvalidInput`（拒绝把「无凭据」存成凭据） |
| 删除分组时用户取消确认 | 一个项目都不删（AC7） |

### 5. Wrong vs Correct

```ts
// Wrong：补写 entries 并让渲染依赖它（把双轨固化成两个持久化字段）
const entry = remoteEntries.find((e) => e.host === env.host);
if (!entry) return;            // ⇒ 远程项目加完不显示
setEntries(upsertEntryById(entries, entry));
await saveSession(undefined, newEntries);

// Wrong：凭据另存一份运行期 map，判据读它（重启后为空 ⇒ 凭据页永不出现 / 永远出现）
const auth = remoteAuthStore.get(connectionKey) ?? null;
if (!auth) setError('Credentials are required');

// Correct：后端建立存在性 → 投影 → 落盘；渲染只看 projects
const project = await addConnectionProject(input);
useProjectStore.setState((s) => ({ projects: [...s.projects, project] }));
await saveSession();

// Correct：凭据就在环境里，写回只经命令
const auth = remoteAuthOf(activeProject);          // 'Unset' → null
const updated = await setRemoteProjectAuth(id, nextAuth, remember);
useProjectStore.setState((s) => ({ projects: replace(s.projects, updated), activeProject: updated }));
await saveSession();
```

### 6. Tests Required

- `groupProjects.test.ts`：无 entries 也能分组、同 host 不同 port/username 分两组、空列表。
- `useConnectionProjects.test.ts`：`handleEntryAdd` 调 `add_connection_project`（含
  `rememberCredentials`）、store 追加、失败不落半态。
- `useRemoteProjects.test.ts` / `useWslProjects.test.ts`：创建链、删除连带清理、分组删除的二次确认
  （取消 ⇒ 零删除）。
- `useRemoteAuthRequest.test.ts`：判据来自 `environment.auth`（重启后可判）、取消只关对话框、
  成功后命令 + 投影 + 落盘、命令失败不落半态。
- `RemoteDialog.auth.test.tsx`：**B2 回归** —— 重启后（无任何内存凭据表）向已有服务器添加项目，
  路径补全仍带 `environment.auth`；`'Unset'` 时不发请求。
- `useRemoteProjectSession.test.ts`：凭据只取自 `environment.auth`；`needsRemoteAuthOf` 单参数。
- Rust `project::manager::tests`：非 Local 可创建、Local 仍拒绝不存在路径、
  `set_remote_project_auth` 只对 Remote 生效；
  `session::manager::tests`：`Remote` 环境 save → load 往返，且 `remember_credentials=false` 时
  **落盘字节里不含凭据**；`common::executor::ssh_auth::tests`：`Unset` 在建连前就报错。

### 8. 「记住凭据」是连接级策略，落在项目上

`remember_credentials` 存在 `Project` 上（因为项目是唯一真相），但 UI 上「Save credentials」是
**按服务器勾的**。两者之间必须有且只有一个换算点：`connectionRemembersCredentials(projects, key)`
（`shared/utils/connectionIdentity.ts`）。

向已有服务器追加项目时**必须**读它已有项目的策略：

```ts
// Wrong：undefined ⇒ 后端 unwrap_or(false) ⇒ 静默降级成 Unset
rememberCredentials: selectedServer ? undefined : saveCredentials

// Correct：沿用该连接既有策略（取该连接下任一项目的声明）
rememberCredentials: selectedServer
  ? connectionRemembersCredentials(projects, remoteConnectionKey(selectedServer))
  : saveCredentials
```

事故形态：一个本来记住凭据的服务器，只要用分组头的「+」加一个项目，新项目的凭据就在落盘时
被降级成 `Unset` —— 下次重启要重输，且**没有任何提示**（因为运行期凭据仍在内存里，当场可用）。
回归：`RemoteDialog.auth.test.tsx` 的「沿用记住策略」两条（记着 / 没记着各一条）。

## Agent Chat 会话 owner 与 prompt 队列（2026-12）

### Agent 选择优先级与项目记忆（2026-12）

新聊天 tab 的 Agent 解析顺序：tab 显式 `agentId` → 项目首选（`project.selected_agents[0]`，
且必须在可聊天列表内）→ 全局可聊天列表首项。`useChatAgentSelection` 在首次解析出默认值时
写回 tab data（后续项目首选变化不改变已有 tab）；用户在聊天里切换 Agent 时同步写回
`project.selected_agents`（本地 store + `set_project_agents`），后续新建聊天沿用，不再每次回到
全局首项（tomgs-go 曾因此默认预开 opencode 空会话）。

### 会话身份只有一个写入口

静默开会话、普通发送、历史恢复三条异步链都会产生「当前 session id」。各自直写
`sessionIdRef` 时，先发后到的结果会覆盖新会话（切 agent 后仍走旧会话、恢复被静默会话顶掉）。

契约（`useAgentSessionLifecycle`）：

- `generationRef` + `SessionToken{generation, agentId}`：每次「产生会话身份」的操作取代号；
  跨 `await` 提交前必须仍是当前代号。
- `bindSession(sid, token?)` 是**唯一**写入点：写 `sessionIdRef` + tab data + 调
  `flushPendingEvents(sid)`。过期结果不写，且**取消后端会话**（只丢 id = 泄漏子进程）。
- `prepareExternalSession(agentId)`：换代 + `discardSession()` + prime agent baseline，
  抑制这一次 agent 变化的静默开会话，返回 token。
- `abortExternalSession(token)`：仅当前 token 可清绑定；`isCurrent(token)` 供恢复流程每个
  `await` 后复检。

### 恢复是两阶段提交

`useChatRestore` 不直接写 session 身份。流程：分页历史 → 原生 resume → `bindSession` →
**全部成功后才**提交 messages / model / 清 tab 上的恢复目标。任一步失败：`abortExternalSession`
清理半初始化会话，保留 target 与 `restoreError`，用户可 Retry。`restoring` 单飞；
恢复中 composer 以 RestoreBanner 替代（草稿在 tab data，不丢）。

模型恢复先按历史会话保存的完整 model identity 精确匹配；OpenCode identity 为
`providerID/modelID`。旧裸 model ID 只在模型目录中唯一命中时回落匹配；缺失或不可用时选当前
目录首个可用模型，否则让 agent 原生默认值接管。恢复后的流式执行错误不能丢掉已发送 prompt：
把原 prompt/files/skills 保留为 `failed` 队列项，Retry 使用用户此刻选中的模型。

### 视图卸载 ≠ 会话结束

`AgentChatTabView` 切 tab 会卸载。卸载时取消会话会让「切走再回来」丢失原生上下文。
会话生死由关 tab（`agentChatTabCleanup`）与应用退出决定；视图卸载只停监听。
重挂载时 `useLiveSessionActivity` 读后端 live 快照（`SessionView.state`），
running/awaitingApproval → `setStreaming(true)`。

**已知限制**：视图不可见期间到达的流式事件没有监听者，重挂载后无法回放那段输出；
不为此新增全局事件缓冲层。

### 打开历史会话是幂等的（2026-12）

`resumeConversationId` / `resumeNativeSessionId` 是**一次性恢复目标**，绑定成功后必须清空
（否则重挂载会再恢复一次）。因此「这条历史会话已经开着」不能只看它们，否则恢复完成后再点
一次侧栏就又建一页、同一原生会话被 resume 多次。

两个**持久来源**字段（均为 `keep`，永不清理）：

| 字段 | 写入点 | 用途 |
| --- | --- | --- |
| `AgentChatTabData.conversationId` | 历史会话 → Agent Chat 的入口（`openAgentChatTab` 的 data 补丁） | 恢复完成后仍能认出来源：点击去重 + 删除保护 |
| `AgentChatTabData.sourceSessionId` | 侧栏会话行 `recreateSessionTab`（chat 已结束 ⇒ 新空 tab） | 空 tab 在首轮消息前没有 `sessionId`，靠它让下一次点击回到同一页 |

契约：

-「Open in Agent Chat」先在**当前 tab 空间**找可复用的 tab，命中就 `activateTab`，不新建；
  找不到才创建（创建时同时写 `conversationId` 与 `resume*`）。复用条件两条：
  ① `resumeConversationId` 命中（恢复中 / 待重试）；② 持久 `conversationId` 命中**且**
  该 tab 的 `sessionId` 仍在 live 快照里（`kind:'chat'` + `isLiveSession`）。
  只看持久字段会把重启前残留的旧 tab 当成「还开着」—— 它既没有历史也不能续写，
  那种情况必须新建并重新走恢复目标。
- chat 会话已结束 → `planSessionActivation` 优先匹配 `sourceSessionId`（仅本行），
  再 `recreate`；`sourceSessionId` **不参与**续写身份（空 tab 的新会话仍由后端铸造 id）。
- **前提：chat 行必须带 `nativeSessionId`**（后端契约见
  `backend/agent-chat-transports.md`「chat 会话同样必须在登记时携带原生 id」）。没有它，
  `chatRestoreIdentity` 返回 `null`，前端只能开白纸 —— 旧版落库的 chat 行无法回填，
  这是能力边界（新会话开始即带 id）。
- 左栏会话行**重建 = 回到那次对话**（2026-12）：`recreateSessionTab` 对已结束 / 未知
  状态的 chat 写 `conversationId + resumeConversationId + resumeNativeSessionId`
  （`conversationIdOf(agentId, nativeSessionId)`），由 `useChatRestore` 自动拉历史 + resume；
  进程仍活着（`ready` / `isBusySession`）则写 `sessionId` 接回同一会话，不另开、不 resume。
  没有 `nativeSessionId` 时才退回空 tab。
- **旧空 tab 要原地升级，不是再建一条**：修复前留下的重建 tab 只有 `sourceSessionId`
  （有的还绑着一条无关的 silent 会话 id）。`planSessionActivation` 对它返回 `restore`，
  `useActivateSession` 把恢复目标补写进**同一条** tab 再激活（不新建、不丢草稿）。
  只有「已绑定来源」——有 `resume*` / 持久 `conversationId` / `sessionId === 来源 id`——
  才直接 `activate`。
- **选中态看 `sourceSessionId`**：`selectActiveSessionRefs` 对带来源标记的 chat tab 额外产出
  一条 ref（排在 `sessionId` 之前，两者相等时去重）。少了它，恢复期间（尚无 `sessionId`）
  与恢复完成后（`sessionId` 是新的 Neeko id）侧栏被点的那一行都不会亮。
- **高亮取「最近主动激活」的 tab**：中心与 dock 可同时展示两条会话（默认布局就是终端在中心、
  Agent Chat 停靠右栏）。固定「中心优先」会让刚点在右栏的 chat 永不点亮。
  `editorStore.lastTabActivation`（`activateTab` / `setActiveGroup` 写入，不持久化）让
  `selectActiveSessionRefs` 把被点的那条排到最前；缺省（旧快照）仍是中心优先。
- **焦点跟随激活**：`lastTabActivation` 也是「光标跟过去」的唯一信号 ——
  terminal 在被激活时 `term.focus()`（已挂载的分屏 / pinned 终端不会走 attach 的首次聚焦），
  Agent Chat 在被激活时 `composer.focus('end')`。pinned 面板常驻挂载，**只在它是激活目标时**
  聚焦，不得因为「一直在屏幕上」抢走另一侧的输入焦点。
- **History 行也是幂等的**：整行点击（只读查看器）按
  `conversationViewerTabRefs` 在当前空间复用同一条 tab；每次点击都新建会让
  「点 A → 点 B → 再点 A」得到三份 A（用户说的「不能切换」）。行内
  「Open in Agent Chat」/ Resume 也必须先把 `activeId` 指向该行，否则入口点了没有选中态。
- **索引未命中要补扫一次**：左栏入口的会话可能从未被 History 扫描过，
  `getConversationMessages` 会报 not found in cache。`useChatRestore.restoreConversation`
  在历史读取失败时先 `scanConversations(agentId, projectId)` 再重试一次；第二次仍失败
  才上报原错误（不 resume、不 bind、target 保留）。
- `conversationInUse` 的四条匹配（`resumeConversationId` / `resumeNativeSessionId` /
  `conversationId` / `sessionId`）必须同源：删除保护与关闭 tab 用同一判据。

回归：`ConversationsPanelWrapper.wiring.test.tsx`（连点两次仍只有一条 tab）、
`sessionActivationPlan.test.ts`（重建 tab 再点只激活 / 别的行不认领）、
`sessionTabFactory.test.ts`（重建写入来源标记）、`conversationInUse.test.ts`（持久来源参与判定）。

### prompt 队列（per-tab，tab data 是事实源）

队列住在 `AgentChatTabData.queuedPrompts`（不是 hook `useState`）：切 tab 不丢、
关 tab 一并带走、应用重启不重放。

- 队列项是**发送时快照**：text / files / skills / agentId / modelId / workspaceKey。
  消费时不得从当前 composer 或当前模型选择器重读。
- `beginNext()` 同步「取走并移除」第一条 `queued`；发送失败以 `failed` 插回队首。
- 唯一结算入口 `useTurnStream.onTurnSettled`：`completed` → FIFO 下一条；
  `stopped|error|disconnected` → `pauseAll()`（保留可见，用户显式 Continue）。
- 能力位 `multi_turn !== true` 时**不建自动队列**：运行中提交返回 `false`（草稿保留），
  并在队列留一条可见 `failed` 副本，不静默丢。
- 后端续写 `Conflict` → `discardSession()` + 当前项 failed + 队列暂停。
- agent / workspace 变化 → `pauseAll()`，不自动转投新上下文。

---

## 场景：窗口视图状态按项目分槽 + 用户否决位 2026-12-14

> 本场景**取代并扩展**「底部固定面板单槽占用 + 按项目记忆 2026-11-25」里的存储形态：
> 单槽互斥的结论不变，但 `ownerByProject` 已并入单容器 `uiStateStore`，并新增否决位。

### 1. Scope / Trigger

- Trigger：改右侧 dock 的前台视图 / 展开态、底部固定面板显隐、项目切换后的视图恢复；
  症状「A 项目开了 Files，切到 B 也显示 Files」「关掉的面板切回来又开着」。
- Scope：`src/shared/ui-scope/`（领域层）、`src/shared/store/uiStateStore.ts` +
  `ui-slices/`、`dockStore.ts` / `bottomPanelStore.ts`（无状态 facade）、
  `src/app/bootstrap/projectUiScopePrune.ts`、`src/features/browser/hooks/useBrowserPanelSession.ts`。

### 2. 三种语义，一份快照

| 语义 | 内容 | 作用域 |
| --- | --- | --- |
| 偏好 | `placements` / `viewSizes` / `leftSlotSize` | 全局（持久化） |
| 上下文 | `byProject[id].zones`（`expanded` + `activeView`）、`bottomPanel` | 按 `projectId`（持久化） |
| 意图 | `byProject[id].bottomPanelLocked` | 按 `projectId`（持久化） |

```ts
// src/shared/store/uiStateStore.ts —— 单 container + persist，键沿用 'neeko-dock-layout'
{ placements, viewSizes, leftSlotSize, initialContext, byProject, leftZoneExpandedBeforeLibrary }
byProject[projectId] = { zones: {left,right}, bottomPanel, bottomPanelLocked }
```

**为什么要收拢**：分三个 store 就有三个 prune 入口、三份 schema，任何跨维度不变量都靠
「记得两边都调」。但**不能**收成一个 god 对象 —— 所以用 slice 拆分（`layoutSlice` /
`zoneSlice` / `bottomSlice` / `scopeSlice`），一个快照、一个 sanitize、一个 prune，
而每个 slice 只有一个改变理由。

### 3. 缺键 = 默认，不是继承（症状 1 的根治判据）

```ts
selectContext(state, id) = state.byProject[id] ?? state.initialContext ?? emptyContext()
```

**兜底链只有两级**。禁止任何第三级「回退当前值」—— 那正是「切到 B 看到 A 的视图」的形态。

`initialContext` 是**偏好类**字段（「项目首次进入长什么样」）：平时等于 `emptyContext()`；
v6→v7 迁移把它设成 v6 的全局 zones，于是老用户升级后不丢布局。选它而不是「迁移时逐项目展开」，
因为 `persist.migrate` 在 rehydrate 同步阶段跑，那时 `projects` 还是空数组 —— 无法枚举项目，
塞哨兵假 id 又会违反 `Record<ProjectId, …>` 的身份契约。

### 4. 一定能改动的两处作用域判定

| slice | 项目身份来源 | 理由 |
| --- | --- | --- |
| `zoneSlice`（`activateView` / `toggleView` / `setSlotExpanded` / `moveView`） | store 内部读 `activeProjectId` | 全部调用点都作用于当前 UI（`useActivateSession` 在 `activateUnit` **结算后**才调）。改成显式入参是给 26 个调用点加噪音服务 0 个真实场景。 |
| `bottomSlice`（`openPanel` / `closePanel` / `togglePanel` / `beginFlow`） | 显式 `projectId` 入参 | `taskStore` 的会话属于各自项目：后台项目跑完的 git / task 会话必须写**它自己**的槽。 |

**不变量**：`zoneSlice` 只写当前项目的 zones。将来需要跨项目写 zone 必须显式改签名，
**不允许** `projectId?: ProjectId` 这类静默降级（误用会编译通过）。
无当前项目时 `zoneSlice` 的动作一律 no-op（不编造哨兵项目）；`moveView` 例外 ——
`placements` 是跨项目偏好，无项目时仍只写 `placements`。

### 5. 否决位：`openPanel`（回放）vs `beginFlow`（新起点）

```
openPanel  : ensure —— locked 时 no-op（系统在回放已经存在的数据）
beginFlow  : 新起点 —— 清 locked 并打开（用户刚发起一件会产生输出的事）
togglePanel: 用户翻转 —— 写 locked（关→true / 开→false）
closePanel : 用户关闭 —— 写 locked = true（保留 id 守卫）
```

**分界线不是「哪个调用点比较重要」，而是「这一次是数据的回放，还是用户刚刚动作」**。
判错的两个失败形态：回放用 `beginFlow` ⇒「关掉的面板自己回来」；新起点用 `openPanel` ⇒
「重跑看不到输出」。

实例（2026-12-14 缺陷本体）：`features/runner/store/debug/eventsSlice.ts` 每条 DAP
`stdout/stderr` 都 `openPanel(owner, 'console')` ⇒ 用户关掉 debug 面板后，只要会话还活着
吐一行输出，槽位就被重新占用；切走再切回时看到「又开了」。

> **搜索陷阱**：只 grep `useBottomPanelStore.getState().openPanel(` 会漏掉 debug store 内部的
> **切片自调用** `get().openPanel(...)`（同一 store 的兄弟切片）。改造这类 action 时必须连
> 自调用一起清点，否则会「改了一处、留了五处」。

### 6. prune 必须在组合根，且判据是集合差

`src/app/bootstrap/projectUiScopePrune.ts`（装进 `GLOBAL_OWNERS` 的 `preRender` 清单）：

```
orphans = Object.keys(byProject) ∖ projects[].id
```

两条不许破坏：

1. **不能挂在某个删除动作上**（`dropProjectsFromStore` 等）—— 项目消失至少有三条路径。
2. **`projects` 为空 ⇒ no-op**。rehydrate 是同步的、`projects` 是异步加载的：水合那一刻
   「键不在 projects 里」会把用户**所有**现场清空。这也是 sanitize 刻意不做 prune 的理由。

### 7. 被删除的机制

- `features/browser/utils/projectSwitchDock.ts`（`decideProjectSwitchDock`）：zone 前台按项目
  记忆后，「切项目该不该激活浏览器」这个**决策问题消失**，只剩「按本项目 zone 前台跟随」。
- `sanitize` 里「左槽强制 `expanded: true`」的全局特判：每项目独立上下文后由 `emptyContext()`
  表达（现状行为不变）。

### 8. Tests Required

| 断言 | 位置 |
| --- | --- |
| 缺键 ⇒ `initialContext`，绝不取别的项目的 zones（**变异验证必红**） | `shared/ui-scope/__tests__/scope.test.ts` |
| v6 → v7 广播进 `initialContext`；`placements` / `viewSizes` 逐字保留 | `shared/store/__tests__/uiStateStore.test.ts` |
| `beginFlow → closePanel → openPanel` 不重开；再 `beginFlow` 才开 | 同上（A2 / A3） |
| DAP 输出到达时已 locked ⇒ 槽位不被占用；从未打开过 ⇒ 输出仍开（两半都要） | `runner/store/debug/__tests__/eventsSlice.test.ts` |
| `projects` 未水合时 prune 不动任何条目（**变异验证必红**） | `app/bootstrap/__tests__/projectUiScopePrune.test.ts` |

### 9. Wrong vs Correct

```ts
// Wrong —— 消费侧自造兜底（第二份判据，切项目串台从这里回来）
const zones = useUiStateStore((s) => s.byProject[activeProjectId] ?? s.zones);

// Correct —— 唯一投影（含 initialContext 兜底链）
const zones = useUiStateStore((s) => selectContext(s, activeProjectId).zones);

// Wrong —— 数据回放用新起点语义
if (output.category === 'stdout') get().beginFlow(owner, 'console');

// Correct
if (output.category === 'stdout') get().openPanel(owner, 'console');
```

---

## 场景：编辑器视图现场跨 unmount 保真 2026-12-15

> 任务 `12-15-editor-view-state-retention`。症状：同项目开 Agent tab + file tab，从 Agent tab 切回
> file tab 编辑器回到顶部、光标丢失；项目 A ↔ B 互切同样丢。
> 机制位置：`shared/utils/editorViewState.ts`（快照缓存）、`useEditorViewSnapshot` +
> `useEditorViewRestore`、`useScrollPortSnapshot`（预览容器）。

### 1. 三条不变量

`scrollTop === 0` 不是滚动事实 —— 隐藏（`display:none`）/ 未测量 / 已 detach 的元素没有布局盒，
读到的 0 是**没有布局**。缺一条就复现症状：

| # | 不变量 | 违反后果 |
| --- | --- | --- |
| I1 | **有布局盒才是事实**：`hasLayoutBox(viewport, content)`（两者皆 > 0）才允许写快照 | `FileViewer` 用 `display:none` 保活的隐藏 file tab，在更新/卸载时把 0 写进快照，覆盖真实位置 |
| I2 | **恢复完成前不写**：刚挂载的 `scrollTop=0` / `selection=(0,0)` 是初值，不是用户状态 | 挂载期 `geometryChanged` 把初值写回缓存冲掉真快照 |
| I3 | **测量完成才恢复**：`targetScrollTop` 在未测量时返回 `null`（挂起），**不得** clamp 成 0 | 恢复成 0，再被 I2 的写入锁死 |

### 2. 判据与状态机（唯一）

```ts
hasLayoutBox(viewport, content)             // shared/utils/editorViewState.ts
targetScrollTop(snapTop, viewport, content) // null = 挂起；否则 clamp 到 [0, content - viewport]

// 每视图一个闩锁：pending ──(有布局盒 + requestMeasure)──▶ done
// 写允许 iff restore === 'done' && hasLayoutBox(...)
```

- 恢复走 `view.requestMeasure({ read, write: () => queueMicrotask(apply) })`（就绪屏障，与
  `useNavigateGoal` 同一手法）—— **不用 rAF 猜帧**。
- 触发点三条：`handleCreateEditor`、`isActive` 由 false → true、`viewEpoch` 变化。
- **`isActive` 只做触发、不做判据**：能否恢复统一由布局盒回答，避免两套判断分叉。
- 用户意图导航目标（`useNavigateGoal`）仍优先于快照恢复。

### 3. 为什么 FileViewer 会卸载（别去"修"成常驻）

`PaneContent` 按 `activeTab.data.kind` 分派：激活 tab 是 agent-chat 时整个 `FileViewer` 卸载；
切项目时 `tabKey` 变，换成另一项目的 tabs。**弹窗/编辑器的"按需挂载"结构是刻意保留的**（R4），
保真靠快照恢复，不靠常驻。

### 4. 预览容器的同族

`MarkdownScrollContainer`（`markdown`/`json`）、`SvgPreview`、`InlineHtmlPreview` 都走
`useScrollPortSnapshot`（`ScrollPort{read, viewport, content, write}` + `active` + `generation`），
判据同上。

### 5. 明确不做

隐藏编辑器仍会写 `useEditorStore.setCursorPosition`（状态栏光标）。那是「状态栏该显示哪个 tab 的光标」
的另一条规则，且 jsdom 无布局会让现有组字测试全灭 —— 本次未动。

### 6. 测试要点

- jsdom `clientHeight / scrollHeight` 恒 0 ⇒ 布局相关用例必须先 `stubLayout(el, {clientHeight, scrollHeight})`
  （`src/testing/layout.ts`）；**不放宽生产守卫**。
- 变异验证（必做）：去掉 `restore !== 'done'` 守卫 / 去掉 `hasLayoutBox` 守卫 / 把 `targetScrollTop`
  换回 `Math.min(snap, max)` —— 三条各自必须变红。
- 锚点：`useEditorViewSnapshot.restore.test.ts`、`useScrollPortSnapshot.test.ts`、
  `FileEditor.compose.test.tsx`（A4 真实接线）。

## 场景：Agent Chat 会话获取单飞与世代 CAS 绑定 2026-12-18

> 任务 `12-18-agent-chat-session-acquisition-race`。症状：右侧栏 Agent Chat（侧边 dock 承载，
> 与选区 AI「新建 Chat」/「已打开 Chat」及 New action 中央 tab 共用同一 `AgentChatTabView`）发送后，
> 界面无 WorkingIndicator / 无回复，但后台实际在跑；后续消息进队列永不再发。
> 根因：静默预开（`agent_chat_open`）与 `pendingPrompt` 触发的 `agent_stream(sessionId=None)`
> 并发创建两条后端会话；晚返回的静默会话覆盖绑定，真实会话事件被 sid 过滤丢弃，live 快照
> 又把 streaming 清空，队列 `busyRef` 永挂。

### 1. 三条不变量

| # | 不变量 | 违反后果 |
| --- | --- | --- |
| I1 | **单一创建者 / 单飞**：会话获取只有 `ensureSession` 一个入口；预开是预取，与首次发送共享同一在途 Promise | 两条后端会话 + 进程泄漏 + 发送与绑定分裂 |
| I2 | **绑定是世化 CAS 提交**：任何异步结果只能凭发起时 `SessionToken` 提交，不匹配则拒绝并 `cancelAgentStream`；成功提交 / 作废 / 外部接管都推进世代 | 迟到结果覆盖已绑定 sid |
| I3 | **运行时状态只认已绑定 sid**：live 快照仅对 `sessionIdRef.current === sessionId` 生效，且只正向恢复（running/awaitingApproval→true；failed/stopped→false；ready/unverified 不写） | 旧/空闲快照清掉真实 running 指示 |

### 2. 落点与签名

```ts
// hooks/useSessionAcquisition.ts —— 会话身份唯一所有者
interface SessionToken { generation: number; agentId: string }
ensureSession(open: (token) => Promise<string>): Promise<string> // 已绑定→sid；同世代在途→同一 Promise；否则创建并提交
bindSession(sid, token): boolean  // 过期→cancel(sid)+false；成功→generation+=1 + 写 ref/tab + flushPendingEvents
discardSession()                  // generation+=1 + 清 ref/tab + cancel 旧会话
prepareExternalSession(agentId)   // generation+=1 + 清旧会话 + 设目标 agent → token
```

- `useAgentSessionLifecycle` 只保留 agent 变化 effect / 恢复目标抑制 / `ensureSession` 包装；
- `useQueueCoordinator` 的发送在 `queueDispatch.ts`：`await ensureSession()` → 捕获 token →
  `startAgentChat({ sessionId: sid })`；成功不重绑、保持 busy 到结算；失败（含 `StaleSessionError`）
  统一 `fail + pauseAll + 系统消息 + 清 busy/streaming`；
- `useLiveSessionActivity` 收 `sessionIdRef` 做绑定守卫，行为按 I3。

### 3. 测试要点（变异验证）

- `useSessionAcquisition.test.ts`：并发单飞只 open 一次、旧 token 拒绝+取消、外部接管后迟到结果不覆盖；
- `useQueueCoordinator.test.ts`：ensure 挂起时不发 `agent_stream`，落定后带同一 sid 续聊；
- `AgentChatTabView.test.tsx`：`pendingPrompt` autoSend / 静默预开未返回时手动发送与延迟 `agent_chat_open` 并发只建一条会话；
- `useLiveSessionActivity.test.ts`：ready/unverified 不清 streaming、绑定 sid 不匹配不写。

## 场景：侧栏会话行覆盖槽 / 高亮状态（2026-12-25）

> 任务 `12-25-claude-session-sidebar-status`。症状：多行会话同时铺 `bg-bg-hover`、`⋯` 常显、
> 切项目不灭（假高亮）。根因是 `SessionListRow` 的 `showActions` 混进了本地焦点态
> （`actionsFocused`，被 Radix 的关闭回焦点亮后卡死）与未复位的 `menuOpen`（Rename 同步卸载
> 菜单，Radix 的 `onClose` 落在已卸载菜单上不再回调）。

| 判据 | 契约 |
| --- | --- |
| `showActions` 只有一个来源 | `useSessionRowOverlay` 只持 `menuOpen`；`showActions === menuOpen`（不镜像焦点 / 资源态） |
| 键盘聚焦靠 CSS | `HoverActionSlot` 的 `focus-within:opacity-100` 与 meta 的 `group-focus-within/session:opacity-0`；聚焦不铺 `bg-bg-hover` |
| Rename 前显式关菜单 | `SessionListRow.startRename()` = `setMenuOpen(false)` + `setDraft(session.title)`（双击与菜单项共用），不依赖卸载后 Radix 回调 |
| 指针关闭不回焦 | `SessionRowMenu` 记录打开方式（trigger `onPointerDown` → pointer，`onKeyDown` → keyboard）；`DropdownMenuContent` 的 `onCloseAutoFocus` 在 pointer 打开时 `preventDefault()`（键盘打开仍回焦，a11y 不退化） |

回归：`SessionList.test.tsx`（Escape / 点外部 / Rename 提交 / Rename 取消后行无 `bg-bg-hover` 且
动作槽非 forceShow）、`SessionRowMenu.test.tsx`（指针关闭不回焦 / 键盘关闭回焦）。

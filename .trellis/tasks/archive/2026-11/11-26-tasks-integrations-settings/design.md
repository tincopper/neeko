# Tasks Integrations Settings 技术设计

## 1. 边界

实现只改前端 Settings feature 与可复用的 GitHub provider preference 公开面，不新增 Rust 命令、不新增数据库表、不改 `GitInfo` IPC 契约。

真实能力来源：

- Local：工作项域已有的 Local provider 能力，设置页只展示其内置状态；阶段定义当前来自 `work_item_stage_plan`，但本任务不新增阶段编辑器。
- GitHub：复用 `useGithubPrs` 的 `gh` 探测语义（安装、登录、错误原因）以及 `providerPreference.ts` 的 localStorage 键。
- 项目上下文：从 `useProjectStore` 的 `activeProject` 读取项目名、路径、`git_info.git_provider`；不把项目远端 URL 拼接或猜测成仓库绑定。

## 2. 组件结构

新增：

```text
src/features/settings/components/IntegrationsPanel.tsx
src/features/settings/components/__tests__/IntegrationsPanel.test.tsx
```

必要时新增一个小型 hook，但优先把状态组合留在 `IntegrationsPanel`：

- `useGithubPrs` 已包含项目参数、gh probe、开关和 PR 拉取；直接使用它会同时启动列表请求，不符合 Settings 只展示连接状态的职责。
- 因此从 `useGithubPrs.ts` 抽取共享的纯 gh 状态探测/或新增 settings 专用 hook，必须复用同一 probe API 与 reason 文案，不能让 Settings 再实现一套 `isGhInstalled` / `isGhAuthenticated` 判定。
- Settings 页面不应调用 `listPrs`；只做安装/登录探测和偏好读写。

推荐公开接口：

```ts
type GithubConnectionState =
  | { status: 'checking'; reason: string }
  | { status: 'ready'; reason: null }
  | { status: 'blocked'; reason: string };

interface IntegrationsPanelProps {
  activeProject: Project | null;
}
```

如果抽出的探测 hook 需要 project id，则 `null` 时直接返回 blocked `No active project`，不调用任何 gh 命令；如果项目存在但不是 GitHub provider，仍可探测本机 gh 状态，但卡片动作应按项目上下文禁用并解释“Current project is not a GitHub repository”。

## 3. 单一事实源

`providerPreference.ts` 当前的 `ViewStorage` 类型和读写函数是内部路径下的实现。为了让 Settings 与 Tasks 正确共享，不复制 key 或 localStorage 逻辑，按以下方式调整：

- 将 `PROVIDER_STORAGE_KEY`、`parseGithubProvider`、`readGithubProviderPreference`、`writeGithubProviderPreference` 作为 work-items provider preference 的公开接口；
- Settings 直接 import 该模块的公开函数（跨 feature 允许导入 feature 的 `utils` 需先检查现有 import firewall；若不允许，则把偏好读写提取到 `src/shared` 的明确公开模块，并同步 Tasks 调用方）；
- 两个页面各自订阅 localStorage 不具备跨组件事件通知。切换动作本身可立即更新本页；Tasks 重新挂载时会读取最新值。若 Settings 与 Tasks 同时挂载，使用标准 `storage` 事件或最小的自定义窗口事件同步，不能维护第二份持久状态。

## 4. 项目上下文与状态展示

GitHub 卡片按以下优先级展示：

1. 无 `activeProject`：`No active project`，开关 disabled，不探测 gh；
2. 有项目但 `git_info?.git_provider !== 'GitHub'`：显示项目名/路径和 `GitHub repository not detected for this project`，开关 disabled；
3. GitHub 项目且 probe checking：显示 `Checking GitHub CLI (gh)…`，开关 disabled；
4. GitHub 项目且 probe blocked：显示探测原因，开关 disabled；
5. GitHub 项目且 ready：显示 `GitHub CLI ready`，开关可操作，动作只改变 Tasks PR 来源偏好。

`git_provider` 使用现有后端返回的事实，不在前端从路径或项目名推断 remote。由于 `GitInfo` 没有 owner/repository，卡片只显示项目名称和路径，不渲染伪造的 `owner/repo` binding。

## 5. Local 卡片

Local 卡片是静态能力说明：

- `Built-in` 状态徽标；
- `Always available` 说明；
- 能力列表 `Board/List`, `Stage transitions`, `Assign`, `Local SQLite storage`；
- 不渲染 Configure stages 按钮，因为当前没有对应编辑接口。可以显示 `Stage configuration is managed by the Tasks provider` 的非交互说明，避免假按钮。

## 6. 样式与可访问性

- 复用 `SettingRow`、`Button`、`Separator`、现有 Settings 字阶和主题 token；Provider 卡片采用普通 `bg-bg-tertiary` / border / rounded 组合，不引入新的视觉系统。
- 状态徽标使用文本而非只靠颜色。
- 连接开关使用有明确 accessible name 的 checkbox/switch；disabled 时原因作为可见文本和 `title`。
- 页面测试通过 `getByRole`、`getByText`、`getByLabelText` 验证，不依赖实现细节查询。

## 7. 错误与回滚

- gh 探测失败按 blocked 展示，并保留原因；不发 PR 列表请求。
- localStorage 读写失败沿用 provider preference 的静默回退语义；页面显示默认关闭，不把偏好存储异常伪装成连接失败。
- 本次变更不迁移数据、不改后端；若页面接线有问题，可只从 NAV_ITEMS 和 SettingsView 移除 Integrations 入口，Tasks 现有行为不受影响。

# Tasks Integrations Settings 页面

## Goal

将父任务中的 Settings → Integrations 原型落成 Neeko 真实设置页，让用户能够理解 Tasks 的数据源状态，并从设置页管理当前 MVP 已支持的 Provider 能力，而不是只在 Tasks 面板看到一个 GitHub 开关。

## Confirmed repository facts

- 设置中心入口是 `src/features/settings/components/SettingsView.tsx`，导航项来自 `components/constants.ts`，内容区使用现有 Settings sidebar + scroll surface。
- Tasks MVP 当前只有两个真实来源：内置 Local Provider 与只读 GitHub PR Provider。
- GitHub 当前可调用的真实能力是 `is_gh_installed_command`、`is_gh_authenticated_command`、`list_prs_command`、`view_pr_command`；前端封装在 `src/features/git/api/gitApi.ts`，Tasks 使用 `useGithubPrs` 探测 CLI 和登录状态。
- GitHub Provider 当前开关是机器级 `localStorage` 偏好 `neeko.work-items.githubProvider`，默认关闭；它不是连接凭据存储。
- `Project` 目前有项目路径、环境和 `git_info.git_provider` 等信息，但 `GitInfo` 不暴露 remote URL / owner / repository，仓库绑定没有独立 Work Items 配置或 IPC。
- 当前设置页存在 Project Tasks（旧 Task Runner）配置，但它不能与 WorkItem / Provider 混用；本页必须使用 Tasks / Work Items 文案，不能把旧 Task Runner 称为 Tasks。
- 父任务设计 §8.1 将 MVP 定义为 Local + GitHub PR；§8.2 明确 GitLab、Linear、Jira 在契约未验证前不应显示为“未连接”卡片。
- 本期不实现真实 OAuth/PAT、第三方凭据存储、GitLab/Linear/Jira Provider、跨项目远端绑定后端或 GitHub 写操作。

## Requirements

### R1. Integrations 导航

在真实 Settings 页面增加 `Integrations` 导航项，点击后显示 Tasks 数据源管理页；返回、搜索、项目导航和现有设置项行为保持不变。

### R2. Local Provider 卡片

显示 Local Tasks 内置 Provider：

- 始终可用，不显示连接按钮；
- 展示 stage/transition、assign 等当前 Local 能力；
- 提供 Configure stages 入口或明确的“当前阶段配置尚未可编辑”状态，不得出现无响应的假按钮；
- 不把 Local WorkItems 与旧 Task Runner 的配置混为一谈。

### R3. GitHub Provider 卡片

使用现有 `gh` 能力探测结果展示 GitHub 状态：

- checking：显示检测中，相关操作不可用；
- blocked：显示具体原因（未安装、未登录或无法确认），不得只依赖 tooltip；
- ready：显示可用状态，并允许用户打开/关闭 Tasks 中的 GitHub PR 来源偏好；
- 当前无凭据管理能力时，不伪造 PAT、OAuth 用户名或“Disconnect”持久化动作；使用“Enabled in Tasks / Open Tasks”这类与现有开关语义一致的动作。

### R4. 当前项目上下文

在 GitHub 卡片中展示当前项目的可用上下文（项目名称、项目路径、Git provider 或“未检测到 GitHub 仓库”）。如果当前没有项目或不是 GitHub 仓库，页面要显示可理解的空态/说明，不发无意义的 PR 请求。

### R5. 与 Tasks 开关单一事实源

设置页与 Tasks 面板必须读写同一份 `neeko.work-items.githubProvider` 偏好；不能在 Settings 内创建第二份 Provider enabled 状态。设置页切换后，返回 Tasks 时应看到相同状态。

### R6. 明确后续能力边界

本期不显示 GitLab、Linear、Jira 的“Not connected / Connect”卡片，也不实现自定义 Provider。页面可用一段简短说明表达后续扩展，但不得提供看似可操作的假入口。

### R7. 可访问与主题一致

页面沿用现有 Settings 组件、主题 token、Button/Input/Separator 等 UI 约定；状态、按钮和说明文字可被测试通过 role/name 查询；错误和不可用状态可见。

## Acceptance Criteria

- [x] Settings 导航出现 `Integrations`，可切换且不会破坏现有导航/返回/搜索行为。
- [x] Integrations 页面包含 Local Provider 卡片，并明确标记 Built-in / Always available。
- [x] Integrations 页面包含 GitHub Provider 卡片，能覆盖 checking、blocked、ready 三态。
- [x] GitHub blocked 原因以可见文本展示；未就绪时不会触发列表请求。
- [x] GitHub 开关与 Tasks 面板共用 `PROVIDER_STORAGE_KEY`，切换后两处状态一致。
- [x] 没有当前项目、非 GitHub 项目或缺少 git 信息时，页面显示诚实说明，不伪造绑定成功。
- [x] 页面不显示 GitLab、Linear、Jira 的连接卡片，不出现无实现的 OAuth/PAT/Disconnect 动作。
- [x] 新增组件和关键状态分支有组件/纯函数测试；现有 Settings 与 Tasks 测试不回归。
- [x] 变更通过 `pnpm check:quick`。

## Out of scope

- 真实 OAuth、PAT 输入、凭据加密与凭据撤销。
- GitHub 仓库绑定写入 SQLite 或新的 Tauri 命令。
- GitHub merge、checkout、comment、assign 等写操作。
- GitLab、Linear、Jira Provider 和自定义 Provider。
- 旧 `features/task` / `TaskConfig` 的代码重命名。

## Scope decision

本次按当前可验证的 MVP 实现：Local + GitHub CLI 状态/偏好管理。第三方 Provider 不展示连接卡片；GitLab、Linear、Jira 和自定义 Provider 留待对应 Provider 契约具备后再加入，避免把不可操作的原型入口带入真实设置页。

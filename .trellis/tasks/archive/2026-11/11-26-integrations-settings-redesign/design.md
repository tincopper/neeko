# Integrations Settings 重设计技术方案

## 1. 目标与交付边界

本任务由三个子任务组成：

1. `integrations-provider-gitlab`：本机 `glab` CLI 能力探测、认证状态、当前 Workspace 下的 GitLab MR/Issue 只读读取。
2. `integrations-provider-linear`：Linear Personal API Key 的 OS keychain 存储、验证/断开、只读工作项读取。
3. `integrations-global-ui`：全局 Integrations 页面重构、原型式 Provider 列表、Local/GitHub/GitLab/Linear 状态与动作接线。

Jira、Bitbucket、自定义 Provider、Provider 写操作不属于本次交付。

## 2. 全局作用域

`IntegrationsPanel` 删除 `activeProject` prop，也不从 `projectStore` 读取项目。页面展示的是机器/账户层连接状态：

- GitHub：本机 `gh` CLI 的安装/登录状态；Tasks 是否启用 GitHub PR 的机器偏好。
- GitLab：本机 `glab` CLI 的安装/登录状态；MR/Issue 读取仍在 Tasks 的当前 Workspace 中执行。
- Linear：本机 keychain 中是否配置有效 API Key；工作项读取为账户级查询，不绑定 Neeko 项目。
- Local：始终可用。

Settings sidebar 的 Projects 区继续服务项目专属设置，但 Integrations 内容不随项目选择变化。测试必须证明 Integrations 不依赖 `activeProject`。

## 3. Provider 状态契约

共享类型放在 `src/shared/types/integrations.ts`：

```ts
type IntegrationState =
  | { kind: 'checking'; message: string }
  | { kind: 'connected'; accountLabel?: string; detail?: string }
  | { kind: 'not_installed'; message: string; installHint?: string }
  | { kind: 'not_configured'; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'error'; message: string };
```

状态文本、颜色和按钮由 UI 统一映射；Provider 不返回 JSX 或主题 token。`connected` 只在真实验证成功后产生。

## 4. GitHub / GitLab CLI 能力

### GitHub

复用现有 `is_gh_installed_command` / `is_gh_authenticated_command` 与 `probeGithubCli`。Integrations 不调用 `list_prs_command`。GitHub 的 Tasks 开关复用 `neeko.work-items.githubProvider`。

### GitLab

新增 Git API/Provider 能力，但保持命令执行统一经过 `core::exec` / executor：

- 全局 probe：`command_exists(ExecTarget::Local, "glab")` 或等价执行 `glab --version`；认证用 `glab auth status`。
- UI 的 `[Check again]` 重新执行 probe；未安装/未登录显示明确命令提示，不伪造 Connect 成功。
- 当前 Workspace 读取：后端使用目标环境中的 `glab mr list`、`glab issue list`，JSON 输出映射为统一 `TaskItem`/DTO；工作目录使用 Workspace 根，不能让 Integrations 页面传项目路径。
- `glab` 认证命令是交互式 CLI，不在 Settings 中伪造 token 输入。UI 提供明确的 `Run glab auth login in a terminal` 说明/动作；若现有终端接线无法复用，该动作先作为可见 disabled reason，Provider 状态仍真实可探测。
- MR/Issue 只读；merge/comment/assign/transition 不注册能力。

## 5. Linear Personal API Key

### 密钥存储

新增后端 `SecretStore` 抽象，默认实现使用 `keyring` crate：

- service：固定 Neeko service identifier；account/key：固定 Linear API key entry。
- 只允许后端 `set/get/delete`；前端永远不读取已存 token。
- `set` 先验证 token，再写 keychain；验证失败不覆盖旧 token。
- `disconnect` 删除 keychain entry；删除失败返回脱敏错误。
- 不写 `config.json`、SQLite 普通字段、localStorage、日志、错误正文或 Tauri 返回值。
- AppState 注入 `Arc<dyn SecretStore>` 或等价可测试端口；测试使用内存 fake，不访问真实 keychain。

### Linear API

新增 Linear API service（Rust reqwest async）：

- GraphQL endpoint 使用固定 HTTPS URL；请求 header 使用 keychain 取出的 token。
- `viewer` 验证返回非敏感账户标识（例如 display name/email 的安全展示形式）；失败映射为 `invalid` 或 `error`，错误消息不得包含 Authorization/token。
- `linear_connect(apiKey)`：输入长度/空值校验 → GraphQL viewer 验证 → 成功写 keychain → 返回 `IntegrationState::connected`。
- `linear_status()`：keychain 无值返回 `not_configured`；有值则验证并返回 connected/invalid。
- `linear_disconnect()`：删除 keychain，返回空状态。
- `linear_list_work_items(query)`：只读账户级 Issue 查询，响应映射为统一 WorkItem/TaskItem；单次返回受分页/数量上限约束，不带项目绑定。
- Provider 写能力不实现。

## 6. Tauri 命令与 API 边界

命令归 `work_items/providers` 或独立 `integrations` 后端模块，命令层只做参数接收、校验、调用 service/manager、错误转换：

```text
integration_gitlab_probe() -> Result<IntegrationState, AppError>
gitlab_list_work_items(workspace, query) -> Result<Vec<ExternalWorkItemDto>, AppError>
linear_status() -> Result<IntegrationState, AppError>
linear_connect(api_key: String) -> Result<IntegrationState, AppError>
linear_disconnect() -> Result<IntegrationState, AppError>
linear_list_work_items(query) -> Result<Vec<ExternalWorkItemDto>, AppError>
```

前端薄封装放 `src/features/work-items/api/providerApi.ts` 或按 Provider 拆分的 API 文件；业务状态 hook 放 `features/work-items/hooks` 或 Settings 的组合 hook。禁止组件直接 `invoke`。

## 7. UI 结构

`IntegrationsPanel` 改为：

```text
Integrations
  subtitle
  Built-in provider group
    Local row/card
  Connected / available providers group
    GitHub row/card
    GitLab row/card
    Linear row/card
```

每个 Provider row：icon、name、capability summary、transport/auth summary、status badge、primary actions、可展开详情区。详情区只显示非敏感账户状态和下一步说明：

- GitHub：`gh CLI`、本机账户状态、Tasks PR 开关、Check again。
- GitLab：`glab CLI`、认证状态、Check again、交互式登录说明。
- Linear：API Key configured/invalid、Connect/Update（输入框）、Disconnect、Check connection；token 输入只在用户主动编辑时存在，保存后清空。
- Local：Built-in、always available、Local capability summary；阶段配置没有真实编辑 API 时无按钮。

页面采用现有主题 token、`Button`、`Separator`、状态 badge 样式，卡片结构参考原型，但不复制原型的硬编码颜色或模拟延时。

## 8. Tasks Provider 接线

- `TaskSource` 扩展为 `local | github | gitlab | linear`。
- `useTaskFeed` 的 provider 合并改为 provider registry/列表组合，不在 UI 写 `if provider === ...`。
- GitLab 列表只有当当前 Workspace Git provider 为 GitLab 且 glab 状态可用时拉取；Integrations 本身不拉列表。
- Linear 列表按账户级 query 拉取，不依赖当前项目。
- 所有外部 DTO 在 Provider mapper 层转换；Board/List/Detail 组件只消费统一 `TaskItem`。
- 单次返回分页/上限，避免 IPC 大载荷。

## 9. 安全、迁移与回滚

- Linear keychain 依赖和平台后端能力由 Linear 子任务独立落地；连接失败时不写入新密钥，旧有效密钥保持可用。
- 不新增明文配置字段或数据库迁移。
- GitLab CLI 认证由用户 CLI 配置管理，Neeko 不接管 token。
- UI 可在 Provider 子任务未完成时用状态 adapter 显示 `Unavailable`，但最终合入前四 Provider 的命令与 API 必须对齐。
- 回滚：先关闭 GitLab/Linear Provider registry 注册和 Integrations actions；keychain 中的 Linear entry 可由 disconnect 命令清除，不影响 Local/GitHub。

## 10. 关键风险

- keyring crate 在 Linux 需要 Secret Service；若运行环境无可用 keychain，Linear 显示明确错误，不回退明文文件。
- `glab` JSON 输出字段可能随 CLI 版本变化；mapper 必须对缺字段使用明确 `unknown`/空值，不用 unwrap 或伪造状态。
- Linear GraphQL schema 查询需要真实响应夹具和字段级 mapper 测试；不允许只用前端 mock 宣称 Provider 已接通。

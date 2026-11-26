# Integrations Settings：全局作用域与 Provider 列表重设计

## Goal

重做 Settings → Integrations，让它成为与当前项目无关的全局集成页面，并在信息结构与视觉上贴近用户提供的设计图和父任务的 `prototype-integrations-settings.html`。用户应能一眼看懂各 Provider 的接入方式、状态和实际可执行操作。

## Confirmed repository facts

- 当前页面 `src/features/settings/components/IntegrationsPanel.tsx` 接收 `activeProject`，按当前项目的 `git_info.git_provider` 决定 GitHub 状态，并展示项目名/路径；这与“Integrations 是全局设置、无当前项目上下文”的新要求冲突。
- Integrations 导航位于全局 Settings sidebar，但 sidebar 也会列出 Project settings；需评估进入 Integrations 时全局 Settings 的项目列表是否应继续显示。集成页面本身不应读取 active project。
- 父任务原型列出 Local、GitHub、GitLab、Linear、Jira；还有 future custom provider。原型中 OAuth、PAT、连接/断开及 repo bindings 的脚本只是前端模拟，没有真实集成实现。
- 当前真实能力：Local Work Items 已实现；GitHub 可复用 `gh` CLI installed/authenticated probe 与 PR 只读读取。GitLab PR provider 在 Rust 调度层明确返回 not supported；没有 `glab` 安装/认证 API。Linear 无客户端、鉴权、凭据持久化或 Work Items Provider 实现。
- `is_gh_installed_command` / `is_gh_authenticated_command` 探测的是 Local 执行目标；GitHub PR 列表则根据项目 Workspace 执行目标读取，因此“全局账户状态”不能被描述成对 Local/WSL/SSH 所有环境都已连接。
- 现有父任务 `design.md` §5.1 曾提出项目绑定映射；§5.2 有 Current project 默认作用域；§8.2 又明确 GitLab/Linear/Jira 卡片暂不显示，避免把不可用能力作为连接承诺。用户本轮已明确推翻 Integrations 页面显示当前项目关联的做法，页面不得列项目/仓库绑定或当前项目。
- Settings 现有可见文案为英文；用户提供的截图是中文，但未明确要求将产品语言切换成中文。

## Requirements

### R1. 全局作用域

- Integrations 不接收、不查询、不显示 `activeProject`、项目名、项目路径、当前仓库或项目绑定。
- Settings 的 Integrations 页面只描述本机/账户层 Provider 设置。
- Settings sidebar 的 Projects 列表继续作为其他项目专属设置的导航；它不为 Integrations 提供当前项目上下文。Integrations 内容区不随项目选择改变。

### R2. 对齐原型的信息层级与卡片结构

- 页面标题/说明 + 分组标题；Provider 按分组呈列。
- 每个 Provider 显示图标/名称、能力摘要、接入方式、明确状态、支持范围和真实动作。
- 使用统一的卡片边界、行分隔、状态 badge、操作区；主题 token 与现有 Neeko 设置风格一致，不照搬原型硬编码颜色。
- 状态至少区分 ready/connected、not installed、not configured、unsupported/coming soon、checking、error；状态不能只靠颜色表达。

### R3. Provider 选项与能力诚实度

Provider 列表包含 Local、GitHub、GitLab、Linear。用户已选择本期对 GitLab 与 Linear 实现真实连接；Jira、Bitbucket 与自定义 Provider 本期不加入。
- GitLab 连接采用 `glab` CLI：探测安装/认证，并在本机 CLI 已认证后供 Work Items Provider 读取 GitLab MR/Issue。
- Linear 使用用户确认的 Personal API Key：Settings 收集 token，后端写入操作系统凭据存储；验证成功后只返回非敏感账户状态，Linear Work Items Provider 使用后端凭据读取工作项。
- 连接/断开、错误和未配置状态必须来自实际探测/API 结果；不得伪造用户名、token、仓库绑定或成功状态。
- 本期不包含 Provider 写操作（评论、合并、状态迁移/分配），除非现有契约可复用且另行确认。

### R4. GitHub 全局状态

- GitHub 卡片展示 gh CLI 的机器级探测状态（checking / installed & authenticated / blocked with reason）；明确说明该探测代表本机 CLI 账户，不宣称每个项目/远端环境都已连接。
- `Enable GitHub PRs in Tasks` 仍是全局偏好，继续复用 `neeko.work-items.githubProvider`。
- Integrations 不请求 PR 列表；项目工作区的 PR 查询仍由 Tasks 依据当前项目执行。

### R5. Local Provider

- Local Tasks 显示 built-in/always available 与真实能力摘要。
- 无阶段编辑 API 时不显示可点击的 Configure stages 假操作。

### R6. 可访问性与一致性

- 延续当前 Settings 的英文文案和 Neeko theme tokens，除非产品决策另行裁定。
- 图标、状态文本和操作有语义化的 accessible name；checking、blocked、unsupported 均有可见说明。

## Acceptance Criteria

- [ ] Integrations 不再接收或渲染 active project / repository context，且状态测试证明其不读取 project store。
- [ ] Settings 左侧 Projects 列表不会让 Integrations 被误认成项目级页面；导航行为有测试覆盖。
- [ ] 页面分组、Provider 行布局、状态徽标、能力说明与参考图/原型的层级一致，并使用应用主题 token。
- [ ] Provider 列表仅包含 Local、GitHub、GitLab、Linear；GitLab 和 Linear 连接及 Tasks 只读数据路径均真实工作。
- [ ] GitHub 状态只描述本机 gh CLI 账户探测，并继续共享 Tasks 的偏好；不触发 PR 列表请求。
- [ ] Local 与 GitHub 的真实动作通过相应行为测试；未支持 Provider 不存在可触发的假动作。
- [ ] Settings 与 Work Items 相关测试、`pnpm check:quick` 通过。

## Out of scope unless explicitly selected

- 修改项目 Git remote 检测或为 GitHub/其他 Provider 推断/持久化仓库绑定。
- Jira、Bitbucket、自定义 Provider，以及 Provider 写操作（评论、合并、分配、状态迁移）。
- 自定义 Provider 插件安装与执行。
- 将整个 Settings 产品文案从英文改成中文。

## Scope decision

用户选择真实连接路线：本期实现 Local、GitHub、GitLab 和 Linear；GitLab 使用 `glab` CLI，Linear 使用 Personal API Key + OS keychain。页面仍为机器/账户级全局设置，不添加当前项目或项目绑定信息。

## Scope decision

Linear 使用 Personal API Key，不使用 OAuth。API Key 不写入 `config.json`、SQLite 普通字段、localStorage、Tauri 返回值或日志；由后端通过操作系统凭据存储管理。Settings 只接收/提交 token，显示脱敏状态和验证错误。

# Integrations Settings 重设计实施计划

## Phase 1：契约与安全边界

- [ ] 固化四个 Provider 的 `IntegrationState`、外部 WorkItem DTO 和 source 类型；确认全局 Settings 不读取 projectStore。
- [ ] 选择并锁定 Rust keyring 依赖版本，定义 SecretStore trait、OS 实现和内存 fake。
- [ ] 为 Linear 命令/API 定义 token 不回传、不写普通配置、不写日志的错误矩阵。
- [ ] 为 GitLab glab probe/list 和 Linear GraphQL list 定义分页/载荷上限。

## Phase 2：子任务实现顺序

1. `integrations-provider-gitlab`
   - glab 安装/认证探测
   - MR/Issue 只读读取与 fixture mapper
   - 统一 executor/多环境接线
2. `integrations-provider-linear`
   - keyring SecretStore
   - connect/status/disconnect 命令
   - viewer 验证与 GraphQL Issue 只读 provider
   - API/secret/network fake 测试
3. `integrations-global-ui`
   - IntegrationsPanel 去 activeProject
   - 原型式 provider list/card/detail 结构
   - Local/GitHub/GitLab/Linear 状态与连接动作
   - Tasks registry/source 接线

## Phase 3：跨任务集成

- [ ] 将 GitLab/Linear source 加入统一 WorkItem/TaskItem 映射，列表组件不写 provider 分支。
- [ ] 确认 Settings 不展示项目绑定；Tasks 只在当前 Workspace 读取 GitLab，Linear 使用账户级读取。
- [ ] 写跨层接线测试：UI action → API wrapper → 命令契约（mock transport/secret，不 mock 被测判据）。
- [ ] 更新父任务设计/实现记录，记录真实 Provider 范围与未实现写操作。
- [ ] 运行 `pnpm check:quick` 收尾。
- [ ] 不主动提交代码。

## 风险与回滚

- keyring 依赖无法在目标平台使用时，Linear 显示明确错误并保持未配置，不回退明文存储。
- glab/Linear API schema 变化时，mapper 返回错误/unknown，不伪造 connected。
- 任一 Provider 子任务失败时，UI 可暂时取消该 Provider registry 注册；Local/GitHub 不受影响。
- 不修改历史已归档 Integrations 实现任务；本任务保留全局重设计与真实连接的独立记录。

## 验证命令

```bash
cargo test -p neeko_lib integrations
pnpm exec vitest run src/features/settings src/features/work-items src/shared/hooks
pnpm check:quick
```

## 落地记录（2026-11-26）

| 子任务 | 状态 | 落地 |
| --- | --- | --- |
| GitLab Provider | ✅ | `common/git/glab.rs`（`glab` 封装 + 错误分类）、`common/git/pr/gitlab.rs`（MR list/view + JSON 映射，写操作返回 read-only）、`dispatch.rs` 工厂接 GitLab、`is_glab_installed_command` / `is_glab_authenticated_command`；前端 `api/glabCli.ts` + `providers/gitlabMr.ts` + `hooks/useGitlabMrs.ts` |
| Linear Provider | ✅ | `integrations/secret_store.rs`（SecretStore 端口 + keychain 适配器 + 内存替身）、`integrations/linear.rs`（GraphQL viewer/issue、错误脱敏、验证后写入）、`integrations/commands.rs`（4 条薄命令）；keyring 3.6.3 按平台声明 |
| 全局 UI | ✅ | `IntegrationsPanel` 去 `activeProject`，改为 Local/GitHub/GitLab/Linear 四行 + 状态徽标 + 可展开详情；`IntegrationProviderRow.tsx` 抽出（300 行红线）；`useIntegrations` 收敛探测/连接 |

**有意识的范围收缩**：Linear 工作项已具备后端只读命令与 mapper，但 Tasks 看板**尚未**把 Linear 作为列表来源接入（`TaskSource` 已登记 `linear` 以免漏档）。GitLab 已完整接入 Tasks 列表。

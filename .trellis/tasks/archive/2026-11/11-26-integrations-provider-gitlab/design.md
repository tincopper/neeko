# GitLab glab Provider 技术设计

## 边界

GitLab 子任务负责 CLI 探测、认证状态和当前 Workspace 下的只读 MR/Issue 查询。凭据由 `glab` 自己管理；Neeko 不读取或保存 GitLab token。Integrations UI 只消费 probe 状态。

## 后端接口

```rust
#[tauri::command]
async fn gitlab_probe() -> Result<IntegrationState, AppError>;
#[tauri::command]
async fn gitlab_list_work_items(
    workspace: WorkspaceRequest,
    query: WorkItemQuery,
) -> Result<Page<ExternalWorkItemDto>, AppError>;
```

- `gitlab_probe` 固定 `ExecTarget::Local`，调用 `core::exec::command_exists` / `run`，区分 missing、not authenticated、ready、error。
- 列表命令从 Workspace 解析执行目标与 repo root；不接受 Settings 的项目绑定字段。
- 命令层薄，解析和 mapper 在 provider service 内；执行 argv 不拼用户 shell 字符串。
- glab 输出使用 JSON 模式，映射缺字段为明确的 unknown/empty，不 unwrap。
- 列表默认有界（例如 50 条 + cursor），不返回无界原始 payload。

## 前端接口

```ts
getGitlabIntegrationStatus(): Promise<IntegrationState>;
listGitlabWorkItems(workspace: WorkspaceSession, query: WorkItemQuery): Promise<WorkItemPage>;
```

probe 只在 Integrations 的显式 mount/refresh 时调用；Tasks 在当前 GitLab Workspace 且 status ready 时调用列表。

## 错误与安全

- 命令不存在：`glab is not installed` + 安装/检查提示。
- 认证失败：`glab is not authenticated` + `glab auth login` 提示。
- CLI JSON 解析失败/网络错误：`error`，保留 stderr 的可读摘要但清除 token 形态。
- 不实现任何 token 输入、disconnect、merge、comment、assign、transition。

## 测试

- Rust fake executor/fixture 覆盖 probe 状态和 JSON mapper。
- Local/WSL/SSH Workspace 执行目标地址测试。
- 前端 API/hook 只 mock API boundary；组件断言状态文案和无列表请求。

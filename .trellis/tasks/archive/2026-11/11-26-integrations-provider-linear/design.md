# Linear Personal API Key Provider 技术设计

## 安全边界

Linear API Key 是机密。唯一持久化位置是 OS keychain；禁止进入 config.json、SQLite 普通列/cache_entries、localStorage、React store、Tauri response、日志、错误字符串和 WorkItem DTO。

```rust
trait SecretStore: Send + Sync {
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), SecretError>;
    fn delete(&self, service: &str, account: &str) -> Result<(), SecretError>;
}
```

生产实现使用锁定版本的 `keyring` crate；测试使用内存 fake。AppState 注入 `Arc<dyn SecretStore>`，命令不直接创建平台 keychain client。

## 命令契约

```rust
#[tauri::command]
async fn linear_status(state: State<'_, AppStateWrapper>) -> Result<IntegrationState, AppError>;
#[tauri::command]
async fn linear_connect(api_key: String, state: State<'_, AppStateWrapper>) -> Result<IntegrationState, AppError>;
#[tauri::command]
async fn linear_disconnect(state: State<'_, AppStateWrapper>) -> Result<IntegrationState, AppError>;
#[tauri::command]
async fn linear_list_work_items(query: WorkItemQuery, state: State<'_, AppStateWrapper>) -> Result<Page<ExternalWorkItemDto>, AppError>;
```

- `linear_connect` 校验 token 非空/长度 → 请求 Linear GraphQL `viewer` → 成功后写 keychain；失败不得覆盖旧 token。
- `linear_status` 无 secret = `not_configured`；有 secret 则验证 viewer，返回 `connected`（只带安全的账户 label）或 `invalid`。
- `linear_disconnect` 删除 keychain entry；错误不伪造成功。
- GraphQL client 使用固定 HTTPS endpoint、超时和响应上限；查询只读 Issue/work item 字段，分页/limit 有界。
- 所有外部错误通过脱敏函数清除 token/Authorization；日志只记录 provider、状态和错误类别。

## 前端契约

```ts
linearStatus(): Promise<IntegrationState>;
linearConnect(apiKey: string): Promise<IntegrationState>;
linearDisconnect(): Promise<IntegrationState>;
listLinearWorkItems(query: WorkItemQuery): Promise<WorkItemPage>;
```

Settings token 输入是组件局部状态；成功/失败后立即清空，React store 只保存非敏感 IntegrationState。页面显示 Configure/Connected/Invalid/Disconnect，不显示 token 原文或伪造账户。

## 测试与回滚

- SecretStore fake：set/get/delete、失败回滚、旧 token 保留。
- GraphQL fake HTTP：viewer success/401/timeout/malformed response、Issue mapper、分页上限。
- IPC contract：token 不出 response，不进入错误/日志字符串。
- keyring 不可用时返回明确 error；绝不回退明文文件。
- 回滚可取消 Linear provider 注册，keychain secret 由 disconnect 清除。

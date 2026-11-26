# Linear Personal API Key Provider

## Goal

实现 Linear 的 Personal API Key 连接生命周期和只读 Work Items Provider。API Key 只进入操作系统凭据存储，不落普通配置、SQLite、localStorage、IPC 返回值或日志。

## Requirements

- Settings 可提交、验证、更新和删除 Linear Personal API Key。
- 后端通过 OS keychain（keyring crate；macOS Keychain / Windows Credential Manager / Linux Secret Service）读写密钥。
- connect 先验证 `viewer`，验证成功后再写入；失败保留旧 token。
- status 只返回 `not_configured` / `connected` / `invalid` / `error` 等非敏感状态，不返回 token。
- disconnect 从 keychain 删除，删除失败可见报错。
- 使用 Linear GraphQL API 读取工作项，映射为统一 WorkItem/TaskItem；只读、有分页/数量上限。
- provider/API/secret store 有 fake 测试，不依赖真实 keychain 或网络。
- GraphQL/网络错误和 token 无效错误不打印 Authorization header 或 token 内容。

## Acceptance criteria

- [x] keyring 依赖和跨平台 SecretStore 实现通过 Rust 类型检查/测试。
- [x] connect/status/disconnect Tauri 命令已注册，命令层保持薄。
- [x] token 不出现在返回值、日志和普通配置文件；失败路径也不覆盖旧有效 token。
- [x] viewer 验证成功/失败、网络错误、空 token 有测试。
- [x] Linear Issue JSON/GraphQL fixture 映射成统一外部工作项，并有分页/上限测试。
- [x] 前端 API wrapper 和 hook/Settings 接线只使用非敏感状态。
- [x] 无 Linear 写操作入口或 capability。

## Dependencies / ordering

- 独立于 GitLab Provider。
- 全局 Integrations UI 需要本任务先提供 status/connect/disconnect API 契约后再接线。
- 父任务 WorkItem 统一视图模型需要增加 Linear source/mapping。

## Out of scope

- OAuth、Jira/Bitbucket、自定义 Provider。
- Linear comment/assign/transition/writeback。

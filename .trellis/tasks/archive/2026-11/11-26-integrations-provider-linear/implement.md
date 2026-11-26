# Linear Personal API Key Provider 实施计划

- [x] 读取安全、持久化、命令和 API wrapper 规范；锁定 keyring 依赖版本与平台构建策略。
- [x] 定义 `SecretStore` trait 与 OS keychain 实现；测试使用内存 fake。
- [x] 实现 `linear_connect/status/disconnect` 薄命令，viewer 验证成功后才写入 keychain。
- [x] 实现 GraphQL client 的超时、状态码、错误脱敏和 viewer/Issue 查询。
- [x] 实现 Linear WorkItem mapper、分页与单次载荷上限，接入 source=linear。
- [x] 前端 API wrapper 与非敏感状态 hook；token 提交后清空输入状态。
- [x] 测试 token 不回传/不落普通配置/不写日志、旧 token 保留、GraphQL mapper 和命令接线。
- [x] 运行 Rust/前端相关测试与 `pnpm check:quick`。

依赖：无；UI 子任务等待 status/connect/disconnect/list API 契约稳定后接入。禁止 OAuth 和写操作。
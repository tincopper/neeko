# GitLab glab Provider 实施计划

- [x] 读取父任务统一 WorkItem/Provider 契约和 executor 规则。
- [x] 新增 glab probe API/命令：installed、authenticated、错误分类。
- [x] 实现 GitLab MR/Issue 只读列表查询、分页/上限和 JSON mapper。
- [x] 支持当前 Workspace 的 Local/WSL/SSH ExecTarget；不让 Settings 传 project context。
- [x] 将 source=gitlab 接入统一 TaskItem/Provider registry。
- [x] 编写 probe、mapper、错误、载荷上限和命令接线测试。
- [x] 运行后端相关测试与 `pnpm check:quick`。

依赖：无；Linear 和 UI 子任务等待本任务的 API/DTO 契约稳定后接入。禁止实现写操作或 token 存储。
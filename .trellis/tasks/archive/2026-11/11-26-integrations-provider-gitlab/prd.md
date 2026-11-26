# GitLab glab Provider

## Goal

通过本机 `glab` CLI 为 Tasks 提供真实的 GitLab MR/Issue 只读能力，并为全局 Integrations 页面提供安装/认证状态；不接管用户 GitLab token。

## Requirements

- 探测本机 `glab` 是否安装、是否认证，状态可见且可重新检查。
- 使用统一 executor/core exec，不直接构造 `std::process::Command`。
- 当前 Workspace 是 GitLab 仓库且 glab 可用时，读取 MR 和 Issue 并映射到统一 WorkItem/TaskItem。
- 支持 Local/WSL/SSH 执行目标，路径/环境来自既有 WorkspaceSession/ExecTarget。
- 只读：不实现 merge/comment/assign/transition。
- JSON/文本解析失败、未认证、命令不存在都返回可见错误；不伪造 connected。
- Provider 读取有数量上限/分页，避免大 IPC 载荷。

## Acceptance criteria

- [x] `glab` installed/authenticated probe 有真实后端命令和前端 API wrapper。
- [x] glab 未安装/未登录/探测失败的状态可区分且有测试。
- [x] MR/Issue 列表真实读取并映射为统一外部工作项；mapper 有固定 JSON fixture 测试。
- [x] GitLab provider 只读，写操作没有入口或能力声明。
- [x] Local/WSL/SSH 执行路径走统一 executor，未直接使用 Command。
- [x] 单次结果有界，错误不会把 token/凭据写入日志或返回值。

## Dependencies / ordering

- 依赖父任务当前 WorkItem 视图模型和 Provider 接线；UI 子任务在此 Provider 的状态/API 契约稳定后接入。
- 不依赖 Linear 子任务；两者可独立实现，最终由全局 UI 组合。

## Out of scope

- GitLab OAuth/PAT 存储；认证由 glab CLI 管理。
- GitLab 写操作与项目绑定持久化。

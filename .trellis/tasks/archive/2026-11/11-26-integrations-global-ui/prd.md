# 全局 Integrations UI 重设计

## Goal

将 Settings → Integrations 改为与项目无关的全局 Provider 列表，视觉和信息层级对齐截图/HTML 原型，并接入 Local、GitHub、GitLab、Linear 的真实状态和连接动作。

## Requirements

- `IntegrationsPanel` 不接收 `activeProject`，不读取 projectStore，不展示项目/仓库绑定。
- Provider 列表包含 Local、GitHub、GitLab、Linear；不显示 Jira、Bitbucket、自定义 Provider。
- Local always available；GitHub 使用 gh probe + 全局 Tasks 偏好；GitLab 使用 glab probe；Linear 使用非敏感 keychain status/connect/disconnect API。
- 页面结构：标题/描述、Built-in Provider、Third-party Providers、统一 Provider row/card、状态 badge、能力摘要、接入方式、操作区、展开详情。
- GitHub/GitLab/Linear 的连接状态、错误和 checking 都来自真实 API；不可用时显示原因，不显示模拟成功。
- Linear token 输入只在主动编辑时显示，提交后清空；组件不持有 token 快照。
- 继承 Settings 的英文文案、主题 token、可访问性和 React memo/callback 规范。
- 关键行为有组件/接线测试。

## Acceptance criteria

- [x] Integrations 不依赖当前项目；切换项目不会改变其内容。
- [x] Provider 分组和卡片布局与参考设计一致，使用主题 token。
- [x] 四个 Provider 均展示真实状态；GitLab/Linear 可触发真实连接流程。
- [x] Linear token 永不出现在 DOM 持久状态、日志、localStorage 或 IPC 返回值。
- [x] Settings sidebar/Integrations 接线和空状态有测试。
- [x] Settings/Work Items 相关测试与 `pnpm check:quick` 通过。

## Dependencies / ordering

- 依赖 `integrations-provider-gitlab` 的 probe/list API 契约。
- 依赖 `integrations-provider-linear` 的 keychain/status/connect/disconnect/list API 契约。
- 可先实现纯布局和 Local/GitHub，但完成验收前必须接入两个 Provider 的真实状态；不以 mock 代替。

## Out of scope

- Provider 写操作、项目绑定、Jira/Bitbucket、自定义 Provider。

# 全局 Integrations UI 实施计划

- [x] 从 SettingsView/SettingsPanel 移除 Integrations 的 activeProject 读取和 prop。
- [x] 按原型重构 Provider list/card/detail 视觉结构，使用主题 token 和统一状态 badge。
- [x] 接入 Local/GitHub 现有状态；接入 GitLab glab probe；接入 Linear keychain status/connect/disconnect。
- [x] 增加 Linear token 输入/清理流程，确保 token 不留在 DOM 状态、localStorage 或错误 UI。
- [x] 接入四个 Provider 的真实状态和动作；所有不支持动作隐藏或 disabled with reason。
- [x] 在 Work Items registry/source 中接入 GitLab/Linear 只读列表，不改列表组件写 provider 分支。
- [x] 增加 Integrations 真实 sidebar 接线、无项目依赖、Provider 状态/动作、token 清理和不请求列表测试。
- [x] 与 GitLab/Linear 子任务完成跨层契约核对，运行 `pnpm check:quick`。

依赖：先等 GitLab probe/list 和 Linear status/connect/disconnect/list API 契约稳定；可先做纯 UI shell，但不能宣称完成。
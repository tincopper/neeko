# Implement（子任务 2）：外部源码导航链打通

前置：子任务 1 已归档（lsp_external_roots 命令、快照 DTO、前端 getExternalRoots 可用）。改 src 前已读 src/AGENTS.md（红线 12/17）；改 src-tauri 前已读 src-tauri/AGENTS.md（红线 1/3/6/8）。

## 顺序清单

1. 红：前端三组测试（预读只读推导、symbolNavStore 外部分流、classify 与 hint）；后端 references 记账测试。先确认红。
2. 绿-后端：两处 Local 硬编码改走 project_exec_target；新增 lsp_find_references 与注册。
3. 绿-前端：lspApi 与 useLspDefinition 改道；externalRootsStore；navigateToLocation 只读统一推导与 origin 写入；Tab origin 类型与徽标渲染；symbolNavStore 确认分流；hint 透传。
4. 相关单测转绿（按文件跑 vitest / 按名跑 cargo test），Java jdt 既有测试回归。
5. Spike 手测：Go 标准库两跳链式并留 uri 形态证据；Java JDK 跳转一例；Rust registry 跳转一例。证据写进子任务总结（必要时落 research/）。
6. spec 回写：lsp-domain.md 契约更新（references 专用命令记账、环境分发、origin 语义）。
7. 收尾：check:quick 一次；trellis-check 复核。

## 风险点

- preload 的 fileContent 对远程项目可能为空（既有兜底 preauth 读路径覆盖），不要为预读远程化扩结构，只换目标解析。
- classify 的语言键：用源 tab 语言（lspLanguageIdRef）；目标语言与源不同（如跨语言 monorepo）时 origin 缺省可接受，不跨语言猜。
- NavLocation 与 tab 身份逻辑不改（红线 12），origin 为纯展示附加字段。

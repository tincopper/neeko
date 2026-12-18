# Implement（子任务 1）：外部根注册表与三栈探针

前置：父任务 design.md 第 1、2、3 节为契约；本目录 prd.md 为验收面。改 src-tauri 前已读 src-tauri/AGENTS.md（红线 1/3/6/9/15 相关）与 .trellis/spec/backend/lsp-domain.md 插件数据节。

## 顺序清单

1. 红：external_roots.rs 纯函数测试（逐行解析、候选转根三态、条目 label、注册表分桶与 force）；rust_lang.rs cargo metadata 解析测试；三栈声明护栏测试（先引用尚不存在的字段与函数，确认红）。
2. 绿：plugin/types.rs 加类型与字段与 builder；三栈 builtins 声明探针；external_roots.rs 注册表与 runner；LspManager 字段与 external_root_snapshot 方法；lsp_external_roots 命令与 invoke 注册；前端 DTO 与 getExternalRoots。
3. 跑相关单测文件确认转绿（cargo test 按名过滤、vitest 按文件），不跑全量。
4. 手测 Local：Go 项目、Rust 项目（两态）、Java 项目各取一次快照（用前端调用或后端日志留证）；远程无真机则在总结明记。
5. 更新 spec：lsp-domain.md 新增「外部根注册表」节（探针字段、缓存键、三栈声明、force 语义、不进 extension-map DTO 的理由）。
6. 收尾：pnpm check:quick 跑一次；子代理 trellis-check 复核 diff 与红线 15（通用模块零语言名）。

## 风险点

- collect_script 的签名与 cwd 参数以实现时现查为准（core/exec.rs:145 附近），勿按本文件猜测调用。
- JavaHome 臂为同步函数（内部已有环境分片缓存），探针在 async 上下文调用时注意不持锁跨 await（红线：跨 await 不持锁）。
- Cargo registry Script 探针：在 Windows Local 上 Script 走统一脚本执行层（平台 shell 由 executor 决定，红线 2 不在业务层拼 sh）。

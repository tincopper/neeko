# Implement（子任务 3）：Quick Open 外部文件检索

前置：子任务 1 已归档；子任务 2 的 Tab origin 与 openExternalReadOnlyFile origin 入参、externalRootsStore 已就绪（未就绪时本子任务补最小透传并在总结注明）。

## 顺序清单

1. 现查定死 walker 复用：读 file/commands.rs 与 common/file/services.rs 的 read_dir_tree 签名和 FileAccessScope::Trusted 的既有调用面，在本子任务总结里记录选了复用还是本域实现及理由。
2. 红：后端纯函数测试（扩展名过滤、上限截断、门控拒绝）；前端合并排序与降级测试、外部确认分流测试。
3. 绿-后端：lsp_list_external_root_files 命令、门控、列举、注册 invoke。
4. 绿-前端：fileIndexLoader 外部加载、quickOpenStore 合并与确认分支、lspApi 薄封装。
5. 相关测试转绿（按文件/按名）；既有 quick-open 测试回归。
6. 手测：Go 标准库文件命中打开、项目文件仍优先、超限根 truncated 可见于后端返回（界面无新增展示要求，属内部语义）。
7. spec 回写：lsp-domain.md 外部根节补列目录门控与 Quick Open 索引范围。
8. 收尾：check:quick 一次；trellis-check 复核。

## 风险点

- 列举 GOROOT 的文件量级（万级以内）与上限 20000 的关系：Go 标准库文件数远小于上限，-module cache 条目逐个列举的总数由依赖规模决定，超限时 truncated 语义只保证不卡死，前端接受部分结果。
- fileIndexLoader 的项目级 promise 缓存须按 projectId 分桶，切换项目不串扰（沿用该文件既有 workspace 缓存模式，现查后照抄结构）。
- 远程列举慢的风险：首期不做，失败或超时即降级为空列表（前端静默），真机 SSH 验证后如需再优化另立任务。

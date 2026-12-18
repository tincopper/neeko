# Implement（子任务 4）：External Libraries 文件树节点

前置：子任务 1 已归档；子任务 3 已归档（泛化在其命令上做）；子任务 2 的 origin 字段就绪则复用。

## 顺序清单

1. 先现查文件树三件套（FileNode 类型落点、树 store 与展开机制、行渲染与上下文菜单组件），把落点记进实施总结开头；确认侧车映射方案不冲突。
2. 红：store 分组纯逻辑测试、subpath 越界与单层列举测试、Archive 首层条目测试、外部行交互组件测试。
3. 绿-后端：泛化列目录命令参数（subpath/max_depth 向后兼容，Quick Open 既有调用不变）；Archive 首层条目分支。
4. 绿-前端：根注入 External Libraries 节点、分组渲染、懒展开与失败重试、只读打开与操作抑制。
5. 相关测试转绿；既有文件树与 Quick Open 测试回归。
6. 手测：Go 项目逐层展开到 print.go 打开；Rust 缺 rust-src 项目见不可用行；远程一例或明记未验。
7. spec 回写：frontend 目录结构或 lsp-domain 外部根节补 External Libraries 消费面；父 prd 验收回填在父任务集成验收时做。
8. 收尾：check:quick 一次；trellis-check 复核。

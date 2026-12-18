# Implement（父任务）：顺序与集成验收

父任务不直接写代码。顺序：子任务 1 先行，完成后子任务 2 与 3 可并行；三者完成后父任务做集成验收并回写父 prd 验收状态。

## 步骤 0：原型评审门（task.py start 之前）

- 打开 `prototype/external-source-navigation.html` 逐场景确认（链式跳转、Quick Open、Find Usages、rust-src 提示、环境切换与注册表抽屉），记录用户反馈；原型与 design 冲突时先改工件再改原型。
- 反馈落盘：把确认结论补进父 prd「原型」节或子任务 design（徽标文案、排序、抽屉是否保留为产品面等）。

## 子任务 1：12-17-external-roots-registry（先行，阻塞 2、3）

- 红：先写探针纯函数与解析器测试（逐行解析、cargo metadata 解析选在 rust_lang.rs、注册表分桶缓存、插件声明护栏测试），确认红。
- 绿：plugin/types.rs 新增两探针字段与 builder；builtins 三栈声明；lsp/external_roots.rs 注册表服务（内存缓存、collect 执行、test -d 存在性、missing_hint 不可用条目）；命令 lsp_external_roots（薄命令层）并注册进 invoke handler；前端 lspApi 类型与 getExternalRoots 薄封装。
- 重构与回归：全量 check:quick 仅收尾跑一次；单测文件级跑相关测试看红转绿。
- 手测：Local Go 项目取根快照（GOROOT 与 Module Cache 命中）、Rust 项目（sysroot library 存在/缺失两态）、Java（JDK src.zip 命中）；WSL 或 SSH 项目至少一例验环境分发（无真机则在子任务总结中明记未验环境）。

## 子任务 2：12-17-external-navigation-chain（依赖子任务 1）

- 红：useLspNavigation 预读外部文件应标只读的测试、references 项目外打开的测试、后端 preload/didOpen 目标环境断言测试。
- 绿：删 Local 硬编码两处；只读单一推导；lsp_find_references 专用命令加前端切换；origin 字段与徽标；rust-src hint 通知拼装；spike 验证 gopls/RA 回跳 uri 形态（留日志证据到子任务 research 或总结）。
- 回归：Java JDK 跳转不回退（既有 jdt 测试全绿）；implementation 既有行为不变。

## 子任务 3：12-17-quick-open-external-files（依赖子任务 1）

- 红：列目录门控（未注册根拒绝）测试、Quick Open 外部条目合并与项目优先测试、打开只读测试。
- 绿：后端门控列目录命令（复用 walker 核心或同款实现，子任务 design 定死）；前端懒加载索引与条目展示；确认走 openExternalReadOnlyFile 加 origin。
- 手测：Go 标准库文件可被 Quick Open 找到并只读打开；大缓存下不卡（条目上限生效）。

## 子任务 4：12-17-external-libraries-tree（依赖子任务 1、3；同子任务 2 的 origin 字段）

- 红：树注入与分组、subpath 越界拒绝、单层列举与 Archive 首层、外部行只读交互测试。
- 绿：泛化列目录命令（subpath/max_depth 与 Archive 分支）；文件树侧车映射、懒展开与失败重试、分组渲染与只读打开。
- 手测：逐层展开到 print.go 只读打开；不可用行禁用态；远程一例或明记未验。

## 父任务集成验收（对应父 prd Acceptance Criteria）

1. Go 链式跳转两跳（stdlib 内再跳）在真机手测通过，证据记子任务 2 总结。
2. Rust registry 与 sysroot 可打开；缺 rust-src 时见 hint。
3. Java JDK 符号跳转无回退。
4. Quick Open 找到 GOROOT 文件并只读打开；项目外 tab 不可编辑、保存流程不受污染。
5. WSL/SSH 根解析在目标环境（子任务 1/2 手测证据，不足则显式标注缺口，不冒充通过）。
6. 安全：列目录门控测试与既有 preauth 测试全绿。
7. 各子任务收尾的 check:quick 证据齐备；spec 回写（lsp-domain 新增外部根一节、契约 2 补 references 专用命令例外）。
8. External Libraries 树节点手测四点（渲染、逐层展开打开、不可用行、失败降级）证据在子任务 4 总结。

## 风险与回滚点

- 子任务 1 的探针形态若在 WSL/SSH 实测翻车，修探针层（boot 阶段），子任务 2、3 不受结构影响。
- 子任务 3 的 walker 复用若成本过高，降级为 Local-only 列目录并在 UI 标注远程不可用是允许的兜底（须写进子任务 3 总结，不静默）。

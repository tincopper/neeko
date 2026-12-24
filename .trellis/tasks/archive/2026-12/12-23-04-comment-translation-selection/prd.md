# 选区弹窗新增选区注释翻译

> 子任务：父任务 `12-23-comment-translation-ux`。依赖子任务 `12-23-01-comment-translation-progressive` 的作用域合并与加载动画契约。

## Goal

在编辑器选区工具条（胶囊）与展开面板中新增「翻译」入口，只翻译选区行范围内命中的注释组，并与现有译文合并、复用渐进翻译与加载动画。

## Requirements

- R4.1 选区工具条胶囊与展开面板均提供「翻译」入口；仅在可编辑、非预览且语言支持注释翻译时显示/可用（由 `FileEditorView` 门控下传）。
- R4.2 点击后只翻译与选区行范围（`selectionLines.startLine..endLine`）相交的注释组；不相关组不进入 prompt；选区无注释时给出明确错误/通知且零模型请求。
- R4.3 选区翻译使用共享的 `useCommentTranslateActions` 实例（经模块级控制器注册表按 `EditorView` 匹配），不创建第二份翻译状态机/配置解析；选区外已有 entries 保留，选区内按组替换/更新；段级缓存照常写入。
- R4.4 复用渐进产出与 pending 加载动画（仅选区内组显示）；运行中重复触发被阻止并返回明确错误；选区翻译期间头部状态同步反映进度。
- R4.5 现有 Ask/Explain/Review/Fix/复制/关闭/Esc 两级语义、焦点归还与定位不回退；入口在 `SelectionAiPanel` 失败时复用内联错误，胶囊失败时经通知中心提示。

## Acceptance Criteria

- [ ] 选区工具条与面板在支持注释翻译的可编辑文件中显示「翻译」；只读/不支持/预览模式不显示。
- [ ] 选中包含注释的行范围点击翻译：只翻译相交组，选区外已有译文保留；无注释选区零 prompt 并给出反馈。
- [ ] 翻译过程中选区内组显示加载动画，完成后替换为译文；头部进度更新；选区翻译结果写入段缓存。
- [ ] 翻译运行中再次触发返回「翻译正在进行中」且不启动第二次请求；成功后工具条关闭/清选区，焦点回到编辑器（或保持现有清理语义）。
- [ ] 多编辑器分屏时注册表按当前 `EditorView` 匹配，不误触发另一个窗格。
- [ ] 现有 selection-ai 组件/控制器测试、`entryWiring`、`useCommentTranslateActions` 测试不回归；新增测试全绿。

## Dependencies / Out of Scope

- 前置：`12-23-01-comment-translation-progressive`（`rangeLines`、scoped 合并、pending 动画、`runRange` 入口）。
- 不实现恢复（子任务 2）与失败详情 UI（子任务 3）。
- 不翻译选区中的任意普通文本/字符串；不新增 AI 派发目标类型。
- 不改变选区工具条原有定位、Esc 与焦点语义。

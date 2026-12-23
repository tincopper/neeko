# Implement：External Libraries 当前文件定位

## 顺序

1. Red：为 `useLocateFileInTree` 增加 workspace/external-fs/external-archive target 测试，覆盖 worktree containment、JDT display identity + locator、无 tab。
2. Red：为 `openExternalReadOnlyFile` 和 `FileViewer` 增加 archive locator 保存/透传测试；JDK/Maven 同名 archive 需能区分。
3. Green：添加归档 locator DTO/FileTabData 字段，沿 External Libraries archive leaf → openExternalReadOnlyFile → tab → FileViewer 贯穿；保持 `FileOrigin` unchanged。
4. Green：整理 archive 可见节点 path 与实际 effective source archive 分离，locator 固定指向可见 archivePath；后端读取继续 `effective_archive`。
5. Red：为外部树 locate 增加 fs/archive 父链、on-demand language snapshot、失败不污染 workspace 状态测试。
6. Green：在 `useExternalLibrariesTree` 实现 `locate`；`useFilesPanelExternalTree` 暴露它和 active/selected 投影；FilesPanel 手动按钮及 auto-locate effect 共用 workspace/external dispatcher。
7. 集成回归：扩展 FilesPanel/Wrapper wiring 测试，覆盖 workspace、Go/Rust 外部、JDK/Maven archive、设置关闭、跨域切换和滚动。
8. 运行相关 Vitest 红绿观察；实机文件树/工作区定位如环境允许手测，不能验证的环境明确列出。
9. 同步 frontend file-tree/navigation spec；按根规范只在收尾跑一次 `pnpm check:quick`，审查路径身份红线 12 和禁止影子副本红线 17。

## 风险点

- Maven tree 显示 binary jar，读取实际走 `-sources.jar` sibling；不得把隐藏 source jar 路径作为 locate locator。
- ExternalRoots store 分桶用 project root；FilesPanel workspace path 可能是 worktree root，两个地址不能互换。
- 如果目标未出现在当前语言的已注册根中，应返回 not-found/no-op 反馈，不回退为 workspace path 搜索。

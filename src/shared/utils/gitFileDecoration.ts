/**
 * git 状态装饰的唯一公开面（单一事实源）。
 *
 * 消费方横跨三层：主 Explorer（features/file）、PR 变更树（shared/components/ChangeFileTree，
 * 被 features/git 的 PRFileTree 间接消费）、未来 tab-bar。因此落位 `shared/utils`，
 * 避免 shared/components 反向依赖 feature 内部实现（违反分层红线）。
 *
 * ## XY 语义标注
 * 后端已按 porcelain 契约输出 X/Y（`index_status` / `worktree_status`）：
 * X → `staged` 桶、Y → `unstaged` 桶、X=Y='?' → `untracked`、未合并 → `conflict`。
 * 缺 XY 的旧 payload 回退单一 status 映射（确定性落入 unstaged 桶）。
 * （renamed 独立计数：徽标字母必须保真显示 R，不可折叠进 modified。）
 *
 * ## 词表封闭约定
 * 消费方（文件树 / 变更树 / 未来 tab-bar 等）只允许调用本模块导出的函数与类型，
 * 禁止任何组件私持 STATUS 颜色或徽标对照表——这是防止词汇再分裂为两处定义的结构性保证。
 *
 * ## 扩展点（未接入）
 * - tab 徽标：`summaryToBadge` 的 `{ badge, chip }` 可直接作为 tab 行尾徽标（R4）。
 * - LSP error badge / dirty 标记：只需给 `resolveDecoration` 增加一路输入信号，
 *   在 `Decoration` 上追加字段，不改架构。
 */
export * from './git-file-decoration';

/**
 * Agent Team 域的**类型镜像**（IPC 载荷）。
 *
 * **真相源是 `src-tauri/src/agent/team/{types,view}.rs`，改 Rust 必须同步这里。**
 * 结构体字段是 camelCase（Rust 侧 `#[serde(rename_all = "camelCase")]`），
 * 枚举是 snake_case 字面量联合（Rust 侧 `#[serde(rename_all = "snake_case")]`）。
 *
 * 三条约束：
 *
 * 1. **只镜像 Rust 里真实存在的字段** —— 多一个字段就是前端凭空造事实，后端永远不会填它，
 *    而它会被当成「有值 = 已发生」使用。少一个字段会在消费侧退化成 `any`。
 * 2. **这里没有 `TeamMember`**：快照的成员行是 `MemberStatusView`（`view.rs`），
 *    `TeamMember`（`types.rs`）只在 MCP/执行层内部流转，它的 `channel` / `tier` /
 *    `token_hash` 不会过 IPC。镜像一个用不上的类型会诱使面板「顺手展示一下」。
 * 3. **`TeamTask.body` 不在这里的列类型上**：列路径是 `TaskCard`（无正文），正文只在
 *    [`TaskDetail`] 上（点开才拉，红线 4）。类型层面就断了「顺手把 body 塞进列」的路。
 *
 * 按职责分文件住在 `team/` 下（enums / events / task / member / resume / team），
 * 本文件只做 re-export —— 公开面零变更，消费者仍从 `@/shared/types/team` 导入。
 */

export * from './team/enums';
export * from './team/events';
export * from './team/member';
export * from './team/resume';
export * from './team/task';
export * from './team/team';

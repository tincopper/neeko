# Implement — 执行计划

> 检查频次：TDD 期间只跑**单个**测试文件看红绿（`pnpm vitest related <file>` / `cargo test <name>`）；
> 门禁 `pnpm check:quick` 只在收尾跑一次。禁止中途重复跑 `pnpm lint` / `pnpm test` / `pnpm check`。

## 批 0 — 红测（先写，确认失败）

- [ ] 0.1 Rust：`project/manager.rs` 测试域新增
      `a_remote_project_is_created_without_a_local_path`（`add_project_with_env(Remote)` 成功、`git_info == None`）
      与回归 `a_local_project_still_requires_an_existing_path`。
- [ ] 0.2 Rust：`session/manager.rs` 测试域新增 `a_remote_project_survives_a_save_load_round_trip`。
- [ ] 0.3 前端：`features/project/utils/__tests__/groupProjects.test.ts`（新建）——
      无 entries 也能分组；同 host 不同 port/username 分两组；空列表。
- [ ] 0.4 前端：`shared/hooks/__tests__/useConnectionProjects.test.ts`（已有则扩展）——
      `handleEntryAdd` 调 `add_connection_project`、store 追加、命令失败时不落半态。
- [ ] 0.5 确认 4 条全红（`cargo test <name>` / `pnpm vitest related <file>`），记录失败原因。

**Gate G0**：红测存在且失败原因 = 预期缺陷（不是夹具写错）。

## 批 1 — 存在性（后端）

- [ ] 1.1 `project/manager.rs`：抽出 `add_project_with_env(name, path, environment, agent, ide, color)`；
      `Local` 保留 `path.exists()` + `git::is_git_repo` 探测，其他环境跳过；`add_project` 改为调用它的
      `Local` 包装（**单一字段装配点**）。
- [ ] 1.2 `project/commands.rs`：新增 `add_connection_project`（红线 6：只校验 + 调度）；
      校验 `Remote { port != 0, host/username 非空 }`、`path` 绝对且不含 `..`（红线 8 的形态校验，
      **不做** `canonicalize`——远端路径本机不存在）。
- [ ] 1.3 `lib.rs`：命令注册进 `neeko_invoke_handler!`。
- [ ] 1.4 `cargo test a_remote_project_is_created_without_a_local_path` 转绿；0.1 回归保持绿。

**Gate G1**：Rust 侧两条测试绿，`cargo clippy` 无新告警（由收尾门禁兜底，不单独跑）。

## 批 2 — 创建链 + 渲染链（前端，与批 1 同 PR）

- [ ] 2.1 `features/project/api/projectApi.ts`：`addConnectionProject(env, name, path, agentId, ide, color)`。
- [ ] 2.2 `shared/hooks/useConnectionProjects.ts`：`handleEntryAdd` 改为
      「先建项目 → 追加 `projectStore.projects` → `saveSession()`」；任一步失败则不写 UI 状态并抛出。
      删除 `saveSession(undefined, newEntries)` 这类**参数被丢弃**的调用（`useSessionPersistence.saveSession` 无参）。
- [ ] 2.3 `features/project/utils/groupProjects.ts`：签名去掉 `remoteEntries`；Remote 分组键
      `${host}:${port}:${username}`，Wsl 键 `distro`；`GroupedProjects.remoteGroups` 改为携带
      `env`（或分组键）而非 `entry`。
- [ ] 2.4 `features/project/components/ProjectsPanel.tsx`：按新签名消费；`SectionHeader` 的
      add/remove 回调改传分组键；删除「未命中 entry 即丢弃」的路径。
- [ ] 2.5 `features/connection/components/RemoteDialog.tsx`：Add 前对远端路径做**非阻断**存在性提示
      （复用 `list_remote_directories`，不新增后端命令）；失败仅提示不阻止提交。
- [ ] 2.6 0.3 / 0.4 转绿。

**Gate G2**（人工验收，AC1/AC2/AC4/AC5）：`pnpm tauri dev` → 连 `127.0.0.1:2222 / tomgs / KeyFile
/Users/tomgs/.lima/_config/user` → Add → 侧栏立即出现 → 重启后仍在 → 同 host 换端口分两组。

## 批 3 — 凭据单源（D3 决策后执行）

- [ ] 3.1 `AuthMethod` 增 `Unset`（Rust + 前端类型）；`ssh_auth::authenticate` 返回
      `InvalidInput("credentials required")`；`test_remote_connection` 同。
- [ ] 3.2 序列化按「记住凭据」开关写真实凭据或 `Unset`；`needsRemoteAuth` 判据改为 `env.auth is Unset`。
- [ ] 3.3 删除 `remoteAuthStore` / `pendingAuthEntry` / `entry.saved_auth` 及其消费点
      （`useRemoteAuthActions`、`RemoteAuthDialog` 改由「激活项目 env.auth 为 Unset」触发）。
- [ ] 3.4 单测：未记住 ⇒ `sessions.json` 不含可用凭据；记住 ⇒ 免密重连。

**Gate G3**：AC6 通过；`rg "saved_auth|remoteAuthStore|pendingAuthEntry" src src-tauri` 仅剩迁移读路径。

## 批 4 — 收口（可与批 3 拆开）

- [ ] 4.1 删 `SessionStore.wsl_entries` / `remote_entries` 字段与 `flatten_old_format` 的写入侧；
      保留一个版本的只读迁移（读旧字段 → 转 projects），后续任务删除。
- [ ] 4.2 删 `connectionStore` 中不再被消费的字段；`rg "remoteEntries|wslEntries" src` 仅剩迁移/测试。
- [ ] 4.3 同步 spec：`.trellis/spec/frontend/state-management.md` 增「连接 = 环境的派生视图」契约条目。

**Gate G4**：AC5（旧文件升级后可见）通过；全仓 `rg` 无残留双轨消费。

## 收尾

- [ ] 只跑一次 `pnpm check:quick`，绿。
- [ ] 更新必要 spec（至少 state-management.md + backend/persistence 相关条目）。
- [ ] `python3 ./.trellis/scripts/add_session.py --title ... --commit ...`（**不主动提交代码**）。

## 回滚点

| 回滚 | 操作 | 影响 |
|---|---|---|
| 批 3 失败 | revert 该批 | 回到 `saved_auth` 语义，项目仍可见（批 1+2 已修主症） |
| 批 2 失败 | revert 批 2（保留批 1） | 项目可创建但不可见 → 必须同 PR 回滚批 1 |
| 批 4 失败 | 恢复字段 | 旧文件可读，无数据损失 |

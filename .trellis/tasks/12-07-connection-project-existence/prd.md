# 远程/WSL 项目添加后不落库：建立单一存在性（连接降级为环境派生视图）

## Goal

让「添加远程项目」与「添加本地项目」在**物理上同构**：先建立项目实体（后端唯一真相），
侧栏与持久化都只是它的投影。消除「连接条目」这份平行状态，使 SSH / WSL 分组由
`ProjectEnvironment` 派生，而不是由第二份内存状态决定。

## 背景与事实（已实测）

- 侧栏 SSH 行的唯一渲染源是 `groupProjects(projectStore.projects, connectionStore.remoteEntries)`
  （`src/features/project/components/ProjectsPanel.tsx:125`）。
- `add_project` 只构造 `ProjectEnvironment::Local`，且要求本地路径存在
  （`src-tauri/src/project/manager.rs:43,71`）⇒ 非 Local 项目在运行期**无法诞生**。
- `save_session` 由 `project_manager` 重建会话并恒写 `remote_entries: Vec::new()`
  （`src-tauri/src/session/manager.rs:130`）⇒ 条目写入即丢。
- `useConnectionStore.remoteEntries` 无任何 hydrate 路径（`src/shared/store/connectionStore.ts:6`）。
- 迁移把 `saved_auth` 灌进 `env.auth` 后 `drain` 掉 entries（`src-tauri/src/session/types.rs:117-140`），
  而渲染仍要求 entries ⇒ **老用户的远程项目同样不可见**，不止新加的。
- 实测 `~/.neeko/sessions.json`：17 个项目全为 `Local`，`remote_entries: 0`。

## Requirements

### R1 存在性（唯一真相）

- 添加远程项目必须经过一个**统一的创建入口**：接受 `ProjectEnvironment`，插入 `project_manager`，
  返回 `Project`；对非 Local 环境**不做**本地路径存在性校验与本地 git 探测。
- 前端 `projectStore.projects` 只是该真相的投影：写操作只能经命令，不得就地构造项目对象。

### R2 渲染（单输入）

- 侧栏 SSH / WSL 分组由 `projects[].environment` 派生；`remoteEntries` / `wslEntries` 不得参与渲染判据。
- 分组身份 = 环境身份（`host + port + username`，WSL 为 `distro`），不得退化为单一 `host` 别名匹配。

### R3 凭据（一份表示）

- 运行期凭据只存在于 `ProjectEnvironment::Remote.auth`。
- 「尚未提供凭据」必须是环境的合法状态，而不是第三份 map（现有 `remoteAuthStore` / `pendingAuthEntry`
  与 `saved_auth` 三份表示并存）。

### R4 持久化（往返）

- 添加 → 保存 → 重启 → 读回，项目必须仍在（`sessions.json` 的 `projects` 内含对应环境）。
- 兼容旧 `sessions.json`：旧的 `wsl_entries` / `remote_entries` 仍可被一次性迁移读取。

### R5 WSL 同根因

- Windows 侧 WSL 添加走同一条创建/渲染链，一并修复（同代码路径，平台门控沿用既有 `cfg`）。

### R6 删除语义显式化

- 删除「服务器分组」= 删除其下全部项目，需二次确认；不再隐式静默删除。

## Acceptance Criteria

- [x] AC1 连接成功后点击 Add，侧栏**立即**出现该 SSH 分组与项目行（无需重启）。
- [x] AC2 重启应用后该行仍在；`~/.neeko/sessions.json` 的 `projects` 中存在对应 `environment.type == "Remote"` 项。
- [x] AC3 点击该行能正常激活并开终端；未记住凭据时提示输入，输入后可用。
      （真机已验证：`127.0.0.1:2222` 上终端打开、git 信息/状态/文件树均正常；
      沿途另修 4 个下游缺陷，见下「实施记录」。）
- [x] AC4 同 host、不同 port 或不同 username 的两个连接 → 两个独立分组（不串组）。
- [x] AC5 旧 `sessions.json`（含 `remote_entries`）升级后，原远程项目**可见且可用**。
- [x] AC6 未勾「记住凭据」时，`sessions.json` 中不含可用凭据；勾选后可免密重连。
- [x] AC7 删除服务器分组需二次确认，且语义为「删除其下全部项目」。
- [ ] AC8 **未验证**（归档时明确遗留）：Windows 侧 WSL 添加是否同样满足 AC1 / AC2。
      代码路径与 Remote 同构（`add_connection_project` / `groupProjects` 不分端），
      单测按平台 item 级门控；但本机无 Windows，未在真机跑过。
- [x] AC9 新增单测覆盖：存在性（非 Local 项目可创建）、渲染分组不依赖 entries、save→load 往返。
- [x] AC10 `pnpm check:quick` 绿（收尾只跑一次）。

## Constraints

- **禁止**采用「补写 `remote_entries` + 前端 hydrate」的补丁路线（把双轨固化成两个持久化字段）。
- 不改 `packages/**`。
- 命令层保持极薄（红线 6）；`mod.rs` 只留 `mod` + `pub use`（红线 9）。
- 平台差异落 `platform/` 或沿用既有 `cfg` 门控（红线 10）；测试域只许 item 级门控。
- 不做凭据加密（Keychain / 系统凭据库）——单列后续任务；本任务只保证「不落盘」是显式可表达的。

## Non-Goals

- 不做多服务器共享同一项目、不做 SSH 连接池复用优化。
- 不改 SSH 执行器协议实现（仅新增「凭据未提供」的错误分支）。
- 不重命名 `ProjectEnvironment` / `ExecTarget` 等既有公共类型。

## Decisions（2026-12-07 已定）

- **D1 凭据落盘默认值 = 默认不记住**：勾选「Save credentials」才把真实凭据写入 `sessions.json`；
  否则写入 `AuthMethod::Unset`，重启后按「需输入凭据」处理。
- **D2 删除服务器 = 二次确认 + 连带删除其下全部项目**（弹确认框列出将删除的项目数）。
- **D3 凭据建模 = `AuthMethod::Unset`**：一份表示，靠编译器指认全部消费点；
  不采用「持久化 DTO 里用 `Option<AuthMethod>`」的保守方案。

## Notes

- 影响面：Remote 与 WSL 两条链路同根因；修复后 `connectionStore` 仅剩 UI 瞬时态。
- 关联红线：17（禁止影子副本）、12（路径/身份唯一化）、6、9、10。

## 实施记录（归档时补）

### 交付的提交

| Commit | 内容 |
|---|---|
| `6549a6c1` | `feat(project)` 后端单一存在性入口 + `AuthMethod::Unset` + 落盘降级 |
| `ed6da7c7` | `fix(connection)` 渲染单输入、凭据单源、删全部条目镜像 |
| `5a710366` | `docs(spec)` 两份契约 |
| `874bbcdf` | `fix(git)` 跨传输仓库守卫（远端路径不再由宿主文件系统判定） |
| `e61bb5a3` | `refactor(git)` 「不是仓库」回归值域（`Result<Option<GitInfo>>`） |
| `3ff875dd` | `fix(ssh)` exit-status 与 EOF 乱序 + 一次性会话泄漏 |
| `a09c4041` | `fix(ssh)` 会话前缀改 argv（消除回显与抢跑） |
| `a2d76cbe` | `fix(files)` `find` 报类型（远端子目录不再变文件） |

### 沿途发现的同源缺陷（本任务范围外，但同一条链路上）

修复主症状后，暴露了 4 个此前被「远程项目根本加不进来」掩盖的缺陷：

1. **远端 git 守卫用宿主文件系统** —— `assert_git_repo_async` 探测远端路径必然失败，
   **所有** WSL/SSH 项目的 git 信息从未成功过（`874bbcdf`）。
2. **「不是仓库」被编码成 `AppError::Unknown`** —— 添加非 git 远程目录必然留一条假故障红字（`e61bb5a3`）。
3. **SSH 通道 EOF 先于 exit-status** —— 无 stdout 的命令（`test -e`）全被误判 `Killed`（`3ff875dd`）。
4. **SSH 每条命令泄漏一个远端 sshd 会话** —— 累积到 64 个后整机拒绝新连接（`3ff875dd`）。

另有两条独立优化/修复（各自成任务或独立提交）：SSH 连接池（`12-08-ssh-connection-pool`）、
编辑器空 agent 行（`ffb54758`）。

### 遗留

- **AC8（Windows WSL）未真机验证**。
- `SessionStore.wsl_entries` / `remote_entries` 字段按 PRD 保留一个版本（只读迁移），
  前端已无消费方；删除属后续清理。
- 凭据加密（Keychain / 系统凭据库）按 PRD 明确列为后续任务。

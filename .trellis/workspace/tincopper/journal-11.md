# Journal - tincopper (Part 11)

> Continuation from `journal-10.md` (archived at ~2000 lines)
> Started: 2026-12-16

---



## Session 569: 分支右键菜单（切换面板/状态栏/Git Log ref 树）与菜单向下展开定位
<!-- trellis-session: v=2 fp=1f5a9e99d7d585af -->

**Date**: 2026-12-16
**Task**: 分支右键菜单（切换面板/状态栏/Git Log ref 树）与菜单向下展开定位
**Branch**: `main`

### Summary

实现截图式分支右键菜单 11 项（Compare 禁用占位）：后端新增 merge_branch/rebase_branch（失败也 wait_status_fresh 收口）、push_branch(+凭据，upstream 探测)、normalize_branch_ref；前端共享 builder + useBranchMenuActions + BranchActionDialogs 复用于 BranchSwitcherPanel（Git 面板/状态栏宿主）与 Git Log 左侧 ref 树分支行（useBranchContextMenu 控制器，Pull/Push 禁用、右键不改过滤）；共享 ContextMenu 定位改为贴光标向下展开、底部仅溢出量夹紧。spec: git-domain §10 补 merge/rebase 例外与 push_branch 豁免，护栏台账登记 NO_STATUS_IMPACT。验证：三轮 check（定向 cargo 测试 6/6、前端单测全绿、pnpm check:quick 46 护栏全绿）+ 用户手动冒烟确认。后续：Compare 真实双 ref 对比另开任务。

### Git Commits

| Hash | Message |
|------|---------|
| `4dcea2fe` | feat(git): add branch context menu with merge, rebase and push |

### Status

[OK] **Completed**


## Session 570: 右侧 dock 会话不进入左侧列表（跨重启）
<!-- trellis-session: v=2 fp=b1daa3d4721d17c0 -->

**Date**: 2026-12-16
**Task**: 右侧 dock 会话不进入左侧列表（跨重启）
**Branch**: `main`

### Summary

把「只由 dock 承载」从内存布局派生改为会话持久字段：后端 SessionEntry/ResumeCursor/SQLite 列 + SessionView.dockedOnly + sync_live_session_surfaces 命令；前端 sessionSurfaceSync 写回者 + 左侧判据唯一化 + 规范改写。

### Main Changes

- 后端：SessionEntry.docked_only / ResumeCursor 双向投影 / agent_sessions.db 幂等补列 / Registry::apply_surface_entries（相等即 no-op）/ sync_live_session_surfaces 命令注册
- 前端：SessionView.dockedOnly 类型 / isDockedOnlySession 读字段 / selectSessionSurfaceEntries 写回派生点 / sessionSurfaceSync（preRender owner）/ 删除 selectDockedOnlySessionRefs 与两处布局订阅
- 规范：state-management.md 重写 surface 判据一节；persistence-and-cache.md 与 live-sessions-state.md 补字段归属

### Git Commits

| Hash | Message |
|------|---------|
| `b59a315e` | feat(live-sessions): persist dock-only surface so docked sessions stay out of the sidebar |
| `18bc69ec` | chore(task): archive 12-16-sidebar-docked-session-persistence |

### Testing

- [OK] cargo test --lib live_sessions (226 passed) / session_store (27 passed)
- [OK] vitest 相关域 158 files / 1544 tests passed
- [OK] pnpm check:quick 31 条护栏全绿

### Status

[OK] **Completed**

### Next Steps

- 人工验收：右侧开 Agent Chat / Terminal 输入内容 → 左侧不出现 → 重启后仍不出现；中心区开会照常出现（PRD 已标注这三条只能整机验证）。
- 后续可选：`sync_live_session_surfaces` 与同文件既有 `notify()` 两种等价收尾函数可归一（非必要）。


## Session 571: console/debug 面板路径跳转与多语言统一解析
<!-- trellis-session: v=2 fp=540a44549cd54d1e -->

**Date**: 2026-12-16
**Task**: console/debug 面板路径跳转与多语言统一解析
**Branch**: `main`

### Summary

Task Console 与 Debug Console 支持路径（含行列）识别与 Cmd/Ctrl+点击跳转；三层抽象（纯解析规则数据 / quick-open 校验动作 / xterm 与 DOM 适配器），支持 Go/Java/Rust/Python/C/C++ 格式、工作区裸文件名索引匹配、工作区外绝对路径只读打开。

### Main Changes

- 新增 shared/utils/console-links 纯解析引擎与声明式规则表、xterm 适配器、ConsoleLinkText
- quick-open 新增文件索引 loader 与 ConsoleLinkSession（readFileStat/probeExternalFile 校验 + openProjectFile/openExternalReadOnlyFile）
- 后端新增 external.rs 与 read_external_file_content / probe_external_file 命令（512KiB 只读上限）
- Task Console 换用统一适配器并删除旧 consoleLinks；Debug Console 接入行内链接
- 新增 spec/frontend/console-links.md 并更新索引

### Git Commits

| Hash | Message |
|------|---------|
| `4768956` | feat(console): add console and debug path links with external read-only support |

### Testing

- [OK] cargo test common::file::external（4 passed）
- [OK] pnpm check:quick 通过（32 护栏 + 改动单测 + rust fmt/clippy）

### Status

[OK] **Completed**

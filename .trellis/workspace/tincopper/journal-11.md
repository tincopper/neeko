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

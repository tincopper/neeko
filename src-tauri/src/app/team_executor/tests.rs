//! Team executor unit tests (moved verbatim from the former inline `#[cfg(test)] mod tests`).

use std::path::Path;

use super::provisioning::{
    canonical_mirror_source, discard, ensure_share_dir, mirror_entries, mirror_entries_with,
    provision_config_dir, stderr_summary,
};
use crate::agent::team::admission::{admission_for, render_argv, ConfigDirSpec, RenderContext};
use crate::agent::team::execution::{mcp_config_json, ConfigDirPlan};
use crate::common::error::AppError;
use crate::core::project::ProjectEnvironment;

/// pi 那一行的 `ConfigDir` 事实（唯一来源：准入表）。
///
/// 断言一律引用它而不是写第二份清单：`mirror` / `env` / `mcp_file` 漂移时这里跟着变，
/// 于是测试断言的永远是**数据行**而不是另一份手抄。
fn pi_spec() -> ConfigDirSpec {
    admission_for("pi")
        .expect("pi 在准入表里")
        .config_dir
        .expect("pi 用 ConfigDir 档")
}

/// 一个假“用户配置目录”：`mirror` 里的每一项都造出来（.json 造文件、其余造目录），
/// 另外放一份**不该被镜像**的 `mcp.json`，并删掉一项来验证“缺失即跳过”。
///
/// 路径全部由 `tempdir()` 推导（红线 13）。
fn fake_user_config(spec: &ConfigDirSpec) -> tempfile::TempDir {
    let home = tempfile::tempdir().expect("home");
    for entry in spec.mirror {
        let path = home.path().join(entry);
        if entry.ends_with(".json") {
            std::fs::write(&path, b"{}").expect("write fixture file");
        } else {
            std::fs::create_dir_all(&path).expect("create fixture dir");
        }
    }
    // 上一次运行可能留下的 MCP 配置：它**不是**镜像项（CLI 会在隔离目录里自己写）。
    std::fs::write(home.path().join(spec.mcp_file), b"{\"mcpServers\":{}}")
        .expect("write mcp.json");
    // 缺失项：`mirror` 的最后一项删掉（“缺失即跳过”）。
    let missing = spec.mirror.last().expect("mirror 非空");
    let path = home.path().join(missing);
    if path.is_dir() {
        std::fs::remove_dir_all(&path).expect("remove fixture dir");
    } else {
        std::fs::remove_file(&path).expect("remove fixture file");
    }
    home
}

/// AC1（执行层）：共享区在成员启动前创建 —— 幂等、路径来自唯一拼装、
/// 与成员隔离配置目录同一个 root。
#[test]
fn ensure_share_dir_creates_the_dir_idempotently_under_the_state_root() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let root = tmp.path().join("storage");

    let first = ensure_share_dir(&root, "tm_1").expect("第一次创建");
    assert_eq!(
        first,
        crate::common::paths::team_share_dir_under(&root, "tm_1"),
        "目录必须来自唯一拼装（与配置目录同一个 root）"
    );
    assert!(first.is_dir(), "{first:?} 必须真实存在");

    // 第二次是幂等（成员重启 / resume 不会再撞一次）。
    let second = ensure_share_dir(&root, "tm_1").expect("幂等重建");
    assert_eq!(first, second);
}

fn plan_at(dir: &Path, spec: ConfigDirSpec, source: &Path) -> ConfigDirPlan {
    ConfigDirPlan {
        dir: dir.to_path_buf(),
        mcp_file: spec.mcp_file,
        add_args: vec!["mcp".to_owned(), "add".to_owned(), "neeko-team".to_owned()],
        add_env: vec![(spec.env.to_owned(), dir.to_string_lossy().to_string())],
        mirror_source: source.to_path_buf(),
        mirror: spec.mirror,
    }
}

/// 镜像 = **符号链接**（凭据不多出第二份拷贝），缺失项跳过，`mcp.json` 不进来。
///
/// 三条一起保护的是「隔离目录是用户配置的视图，不是副本」这个性质：一旦退化成复制，
/// `auth.json` 就有了两份字节，而两份之中的任何一份都不会随另一份更新（成员登录态
/// 会悄悄过期）。
#[test]
fn mirror_links_the_user_config_and_skips_missing_entries() {
    let spec = pi_spec();
    let home = fake_user_config(&spec);
    let source = std::fs::canonicalize(home.path()).expect("canonical source");
    let isolated = tempfile::tempdir().expect("isolated");

    mirror_entries(isolated.path(), &source, spec.mirror).expect("mirror");

    let missing = *spec.mirror.last().expect("mirror 非空");
    for entry in spec.mirror {
        let target = isolated.path().join(entry);
        if *entry == missing {
            assert!(
                std::fs::symlink_metadata(&target).is_err(),
                "{entry} 在用户配置里不存在，必须跳过而不是造一个空壳"
            );
            continue;
        }
        let meta = std::fs::symlink_metadata(&target)
            .unwrap_or_else(|err| panic!("{entry} 应已镜像：{err}"));
        assert!(
            meta.file_type().is_symlink(),
            "{entry} 必须是符号链接：复制会让凭据多一份拷贝"
        );
        // 断**对象**而不是字符串形态：「链接目标必须规范化」在这里已经由
        // `canonical_mirror_source` + `the_mirror_source_is_canonicalized` 钉住，
        // 本断言要守的是「隔离目录看到的就是用户那份字节」（`auth.json` 只有一份）。
        //
        // 字符串相等在 Windows 上**恒不成立**，而那不是链接错了：`CreateSymbolicLink`
        // 会把目标里的 `\\?\` verbatim 前缀归一掉（`read_link` 返回无前缀形态），
        // 而 `canonicalize` 总是给带前缀形态 —— 比对字符串就是在断言平台
        // （红线 13 的同族陷阱，同 `git/local/worktree.rs` 的同名判据）。
        let linked = std::fs::canonicalize(&target)
            .unwrap_or_else(|err| panic!("{entry} 的链接必须可解析：{err}"));
        let expected = std::fs::canonicalize(source.join(entry))
            .unwrap_or_else(|err| panic!("{entry} 的源必须可解析：{err}"));
        assert_eq!(
            linked, expected,
            "{entry} 必须指向**规范化后**的用户配置（红线 8）：解析出的对象必须是用户那份文件"
        );
    }
    assert!(
        !isolated.path().join(spec.mcp_file).exists(),
        "`{}` 不得被镜像：那正是 CLI 要在隔离目录里自己写的那一份（镜像会让它带上用户的旧配置）",
        spec.mcp_file
    );
}

/// 幂等：目录已 provision 过（重试起进程）时再镜像一次不得失败、不得改链接。
///
/// 保护的不变量：`spawn` 的失败重试路径会再走一次同样的三步。第二次在建链接处失败
/// 会让“重试”永远不可能成功（`File exists` 是个与用户意图无关的错误）。
#[test]
fn mirror_is_idempotent() {
    let spec = pi_spec();
    let home = fake_user_config(&spec);
    let source = std::fs::canonicalize(home.path()).expect("canonical source");
    let isolated = tempfile::tempdir().expect("isolated");

    mirror_entries(isolated.path(), &source, spec.mirror).expect("first pass");
    mirror_entries(isolated.path(), &source, spec.mirror).expect("second pass");

    assert!(isolated.path().join("auth.json").is_symlink());
}

/// Windows 未开开发者模式的退化：**文件**复制、**目录**跳过，且整体不失败。
///
/// 判据是“成员的可用性优先于多一份凭据副本”（文件），而“不递归复制未知大小的用户
/// 目录”优先（目录）。两条都是刻意的取舍，所以各有一条断言。
#[test]
fn a_denied_symlink_copies_files_and_skips_directories() {
    let spec = pi_spec();
    let home = fake_user_config(&spec);
    let source = std::fs::canonicalize(home.path()).expect("canonical source");
    let isolated = tempfile::tempdir().expect("isolated");
    let denied = |_: &Path, _: &Path| {
        Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "symlinks need developer mode",
        ))
    };

    mirror_entries_with(&denied, isolated.path(), &source, spec.mirror)
        .expect("权限不足必须降级，而不是让整个 spawn 失败");

    // 文件 → 复制（内容一致，且它**不是**链接）。
    let auth = isolated.path().join("auth.json");
    let meta = std::fs::symlink_metadata(&auth).expect("auth.json");
    assert!(!meta.file_type().is_symlink());
    assert_eq!(
        std::fs::read(&auth).expect("read copy"),
        std::fs::read(source.join("auth.json")).expect("read source")
    );
    // 目录 → 跳过（`extensions` 是数据行里的目录项）。
    assert!(
        std::fs::symlink_metadata(isolated.path().join("extensions")).is_err(),
        "目录降级为跳过，不是递归复制"
    );
}

/// 失败清理：`mcp add` 失败 → 隔离目录被删（里面已有 token 明文）。
///
/// 用**不存在的程序名**触发失败：单测禁止起真二进制（`check_unit_tests_spawn_real_binaries`），
/// 而它们的判据是“走不走这条代码路径”——起不来的程序同样走完 provision 的整条链。
#[test]
fn a_failed_add_command_removes_the_isolated_directory() {
    let spec = pi_spec();
    let home = fake_user_config(&spec);
    let isolated = tempfile::tempdir().expect("isolated");
    let dir = isolated.path().join("member");
    let plan = plan_at(&dir, spec, home.path());

    let err = provision_config_dir(
        &plan,
        "neeko-no-such-cli-for-tests",
        &ProjectEnvironment::Local,
    )
    .expect_err("程序不存在 ⇒ 整个 spawn 必须失败");
    assert!(
        err.to_string().contains("neeko-no-such-cli-for-tests"),
        "错误必须点名 CLI：{err}"
    );
    assert!(
        !dir.exists(),
        "失败后不得留下隔离目录（里面有成员的 token 明文）"
    );
}

/// 镜像源必须先 **canonicalize**（红线 8）：链接目标必须是真实路径。
///
/// 判据用“经符号链接给出的目录”：未规范化时链接目标会带着那个链接名（`home_link/…`），
/// 于是一个目录在隔离区里指向了与用户配置**不同的字符串身份** —— 用户改了自己的配置，
/// 成员读的可能是另一个地方，或者反之。
#[test]
fn the_mirror_source_is_canonicalized() {
    let spec = pi_spec();
    let home = fake_user_config(&spec);
    let link = tempfile::tempdir().expect("link parent");
    let linked_home = link.path().join("home_link");
    crate::common::testing::symlink_dir(home.path(), &linked_home);

    let plan = plan_at(&link.path().join("member"), spec, &linked_home);
    let source = canonical_mirror_source(&plan, "pi").expect("canonical source");

    assert_eq!(
        source,
        std::fs::canonicalize(home.path()).expect("canonical home"),
        "镜像源必须是真实路径，不能是用户给的那个链接"
    );
    assert!(!source.ends_with("home_link"));
}

/// 镜像源不存在 ⇒ **拒绝**，不降级成一个未登录的成员。
///
/// 保护的不变量：配置目录缺失意味着这个 CLI 在这台机器上从未初始化过，隔离目录里
/// 不会有登录态。起来一个未登录的成员在花名册上与正常成员一模一样 —— 那是我们能
/// 造出的最糟的失败形态。
#[test]
fn a_missing_user_config_directory_is_refused() {
    let spec = pi_spec();
    let isolated = tempfile::tempdir().expect("isolated");
    let dir = isolated.path().join("member");
    let absent = isolated.path().join("no-such-home");
    let plan = plan_at(&dir, spec, &absent);

    let err = provision_config_dir(
        &plan,
        "neeko-no-such-cli-for-tests",
        &ProjectEnvironment::Local,
    )
    .expect_err("镜像源缺失必须拒绝");
    assert!(matches!(err, AppError::Unsupported(_)), "{err:?}");
    assert!(
        err.to_string().contains("no user config directory"),
        "{err}"
    );
    assert!(!dir.exists(), "拒绝路径也不留下目录");
}

/// 清理隔离目录不得碰用户文件（链接目标必须原样活着）。
///
/// `remove_dir_all` 不跟随符号链接是**标准库契约**，但这条契约正是“删目录会不会
/// 删掉用户 `auth.json`”的唯一防线 —— 它值得一条用例。
#[test]
fn discard_removes_the_directory_but_never_the_linked_sources() {
    let spec = pi_spec();
    let home = fake_user_config(&spec);
    let source = std::fs::canonicalize(home.path()).expect("canonical source");
    let isolated = tempfile::tempdir().expect("isolated");
    let dir = isolated.path().join("member");
    std::fs::create_dir_all(&dir).expect("mkdir");
    let plan = plan_at(&dir, spec, &source);
    mirror_entries(&dir, &source, spec.mirror).expect("mirror");
    assert!(dir.is_dir());

    discard(&plan);

    assert!(!dir.exists(), "隔离目录必须被删掉");
    assert!(
        source.join("auth.json").is_file(),
        "链接**目标**（用户自己的 auth.json）不得被删"
    );
}

/// stderr 摘要：空 → 可读一句话；超长 → 截断（错误信息不得变成一段日志）。
#[test]
fn stderr_summaries_are_short_and_never_empty() {
    assert_eq!(stderr_summary(b"  \n"), "no stderr output");
    assert_eq!(stderr_summary(b"boom\n"), "boom");
    let long = stderr_summary("x".repeat(1000).as_bytes());
    assert_eq!(long.chars().count(), 301, "300 字符 + 省略号");
    assert!(long.ends_with('…'));
}

/// **真实冒烟**（必须 `#[ignore]`）：本机装了 `pi` 才跑。
///
/// ```bash
/// cd src-tauri && cargo test --lib agent::team -- --ignored real_pi
/// ```
///
/// 它钉住两条**只有真跑才能证明**的事（其余都在纯函数层）：
/// ① `PI_CODING_AGENT_DIR` 重定向真的让 `pi mcp add` 写进隔离目录；
/// ② 用户自己的 `~/.pi/agent/mcp.json` 没有被创建 / 修改。
#[test]
#[ignore = "runs the real `pi` binary; needs pi installed and a populated ~/.pi/agent"]
fn real_pi_writes_its_mcp_config_only_inside_the_isolated_directory() {
    let spec = pi_spec();
    let tmp = tempfile::tempdir().expect("tmp");
    let dir = tmp.path().join("member");
    let user_mcp = dirs::home_dir()
        .expect("home")
        .join(spec.home_subdir)
        .join(spec.mcp_file);
    let user_mcp_existed = user_mcp.exists();

    let url = "http://127.0.0.1:59999/team/mcp";
    let token = "smoke-token-0123456789";
    let mut plan = plan_at(
        &dir,
        spec,
        &dirs::home_dir().expect("home").join(spec.home_subdir),
    );
    plan.add_args = render_argv(
        spec.add_argv,
        // 这个忽略用例只验 `mcp add` 的落盘位置，不涉及角色 preamble。
        &RenderContext::new(mcp_config_json(url, token), url, token, None),
    )
    .expect("render");

    provision_config_dir(&plan, "pi", &ProjectEnvironment::Local).expect("provision");

    assert!(
        dir.join(spec.mcp_file).is_file(),
        "隔离目录里必须出现 `{}`（重定向没生效？）",
        spec.mcp_file
    );
    assert_eq!(
        user_mcp.exists(),
        user_mcp_existed,
        "用户全局 `{}` 不得被创建/修改：{}",
        spec.mcp_file,
        user_mcp.display()
    );
}

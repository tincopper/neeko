//! Terminal run-root resolution。

/// 工作目录是否落在工作区根之内（**纯字符串**判据，宿主与远端 POSIX 形态通用）。
///
/// 判据：相等，或 `child` 以 `root` 开头且紧跟一个路径分隔符（`/` 或 `\`）——
/// 后者防止 `/repo-other` 被误判为 `/repo` 的子目录。按红线 12/8，通用层不做大小写
/// 折叠或 Unicode 归一（那会造出同一对象的第二种身份）。
#[must_use]
pub fn is_within_workspace_root(root: &str, child: &str) -> bool {
    let root = root.trim_end_matches(['/', '\\']);
    let child = child.trim_end_matches(['/', '\\']);
    if child == root {
        return true;
    }
    match child.strip_prefix(root) {
        Some(rest) => rest.starts_with('/') || rest.starts_with('\\'),
        None => false,
    }
}

/// 解析终端会话的运行根 cwd：缺省为该 Workspace 的根（`repo.root()`），可选
/// `work_dir` 覆盖（语言 runner 的模块子目录）必须落在根之内 —— 越界返回
/// `InvalidInput`，**绝不静默回落主仓**。
///
/// 两个路径都经 [`crate::common::git::CheckoutPath`] 归一（红线 8/12），因此 Local 的
/// 宿主形态与 WSL/SSH 的 POSIX 形态各自自洽。
pub async fn resolve_terminal_cwd(
    target: &crate::common::executor::factory::ExecTarget,
    workspace_root: &str,
    work_dir: Option<&str>,
) -> Result<String, crate::AppError> {
    let base = crate::common::git::CheckoutPath::resolve_async(target, workspace_root)
        .await
        .map_err(crate::AppError::from)?;
    let Some(dir) = work_dir else {
        return Ok(base.exec().to_string());
    };
    let resolved = crate::common::git::CheckoutPath::resolve_async(target, dir)
        .await
        .map_err(crate::AppError::from)?;
    if !is_within_workspace_root(base.exec(), resolved.exec()) {
        return Err(crate::AppError::InvalidInput(format!(
            "Working directory `{dir}` is outside the workspace root `{}`",
            base.exec()
        )));
    }
    Ok(resolved.exec().to_string())
}

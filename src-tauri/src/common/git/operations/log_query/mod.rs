//! Git log panel query operations (filtered, paginated history + ref tree + authors +
//! containing branches).
//!
//! 所有 git 调用都经 [`GitTransport::run_git`]（参数数组，无 shell 拼接）：Local / WSL / SSH
//! 共用同一条路径（红线 1/2/15）。参数构建与解析抽成纯函数以便单测；命令层只做调度（红线 6）。

mod args;
mod parse;
mod query;

#[cfg(test)]
pub(crate) use args::LOG_FORMAT;
pub use args::{
    build_count_args, build_log_args, is_hex_search, validate_query_inputs, MAX_LOG_PAGE_SIZE,
};
pub use parse::{parse_commit_branches, parse_ref_tree};
pub use query::{
    get_commit_branches, get_git_log_filter_options, get_git_ref_tree, query_commit_log,
};

#[cfg(test)]
mod tests;

//! 工作区落地与仓库身份（红线 8）：团队根 ↔ 成员 cwd、执行环境来源、gitfile 解析。
//!
//! 判据只读 git 自己写下的归属事实，不查项目库、不跑 git 命令。会 `canonicalize` / 读文件
//! ⇒ 调用方必须在阻塞池里调（红线 3）。

use std::path::{Path, PathBuf};

use crate::agent::team::types::{Team, Workspace};
use crate::common::error::AppError;

/// **工作区 → 落地目录**的唯一判据（红线 8）。
///
/// - `Shared` / `ReadOnly` → 团队根。只读是**策略**不是路径，执行层不据此换目录。
/// - `Worktree { path }` → 该路径，且必须是**绝对**路径，并且满足下面二者之一：
///   ① 落在团队根之下（子目录也算；这是改动前的既有允许面）；
///   ② 是**同一个仓库**的工作树（`~/.neeko/worktrees/<name>` 这一类落在项目目录之外的树）。
///
/// ② 是 P4 新增的那一半：Neeko 自己的工作树按设计落在项目目录**之外**，而旧判据只认
/// 「在团队根里」，于是「成员跑在自己的 worktree」必然被拒 —— 而它正是 AC6 的前提。
///
/// # 信任边界是**仓库身份**，不是路径前缀
///
/// 「不许跑出去」的正确读法是「不许跑到别的项目里」：成员跑在同仓的另一棵树上，产物与
/// 分支仍然可认领；跑到别的仓库里才会让产物落在无人认领的地方。所以 ② 的判据来自 git
/// 自己写下的归属事实 —— 候选路径的 `.git`（gitfile）指向 `<repo gitdir>/worktrees/<name>`，
/// 而 `<repo gitdir>` 从团队根的 `.git` 推出来（团队根本身是工作树时同样成立，见
/// [`repo_git_dir`]）。不查项目库：执行层拿不到 `Project` 行，也不应该为一个 cwd 去要。
///
/// # 两个调用方，一份判据
///
/// ① 执行层起进程时给成员算 `cwd`（[`plan_member_spawn`]）；
/// ② 建队时为 `Team.default_workspace` 做构造期校验（`bootstrap::validate_config`）。
///
/// 两处各写一份的话，它们迟早会对「符号链接下的同一棵树」给出两个答案，而其中一个会放行
/// 一个跑在团队根之外的成员 —— 那种错误在花名册上看不出来。
///
/// **团队根无条件规范化**（不是只在 worktree 分支）：它是 ① 的信任边界 —— 在符号链接与
/// `/var` ↔ `/private/var` 这类平台差异上，未规范化的根会让「落在根内」的判据整体失效。
/// `Shared` 分支同样要吃这条：成员进程的 cwd 与「根内」判据必须是同一个字符串身份，否则
/// 同一棵树上会存在两种写法。
///
/// # 阻塞（红线 3）
///
/// 会 `std::fs::canonicalize` / 读 gitfile ⇒ **必须在阻塞池里调**。
pub fn workspace_cwd(team_root: &Path, workspace: &Workspace) -> Result<PathBuf, AppError> {
    let root = canonicalize(team_root, "team root")?;
    match workspace {
        Workspace::Shared | Workspace::ReadOnly => Ok(root),
        Workspace::Worktree { path } => {
            // 绝对性是入口判据的另一半：相对路径会按**进程 cwd** 解析，而那不是团队根。
            // 放到 `canonicalize` 之后判会得到一个“看起来合法”的绝对路径 —— 那时错误
            // 信息已经无法说清用户到底传了什么。
            if !path.is_absolute() {
                return Err(AppError::InvalidInput(format!(
                    "workspace path {} must be absolute; a relative path would be resolved against \
                     the process cwd instead of the team root",
                    path.display()
                )));
            }
            let target = canonicalize(path, "member worktree")?;
            // ① 既有允许面：团队根之下的子目录。
            if target.starts_with(&root) {
                return Ok(target);
            }
            // ② P4 新增：同一个仓库的工作树（Neeko 的工作树落在项目目录之外）。
            let repo_git = repo_git_dir(&root)?;
            if !is_worktree_of(&target, &repo_git)? {
                return Err(AppError::InvalidInput(format!(
                    "member workspace {} is neither inside the team root {} nor a worktree of \
                     this team's repository ({}); a member must not be launched outside its \
                     team's project",
                    target.display(),
                    root.display(),
                    repo_git.display()
                )));
            }
            Ok(target)
        }
    }
}

/// 团队**执行环境**的来源（v16 之后按项目 id 精确查表，旧行才退回路径前缀）。
///
/// # 为什么需要两个变体
///
/// 环境的权威是**项目**（`Project.environment`），而团队行记录了两件不同的事：
/// `project_path`（工作区根，可能是工作树）与 `project_id`（环境归属）。
///
/// v15 及更早的行**只有路径**，执行层只能拿它去项目库里做前缀反查
/// （[`crate::core::project::environment_for_path`]）—— 那条路对 Neeko 自己的工作树
/// （`~/.neeko/worktrees/<name>`，按设计落在项目目录**之外**）永远匹配不上，于是
/// 「从工作树单元开团队」必失败，而且失败发生在建队写入之后、起进程之前（孤儿团队行）。
///
/// v16 起 `project_id` 落库：建队时它来自 `activeProjectId`，**不是**从路径猜出来的。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EnvironmentSource {
    /// v16 之后：按项目 id 精确查表（主路径）。
    ProjectId(String),
    /// v16 之前的老行：只能退回路径前缀反查。
    LegacyPath(PathBuf),
}

/// 团队执行环境的来源判定（**纯函数**：执行层只读结果，不自己写匹配规则）。
///
/// # `LegacyPath` 为什么保留
///
/// 它是 **v15 行的兼容路径**，不是主路径：空 `project_id` 唯一的来源就是旧库
/// （写入路径 [`crate::agent::team::bootstrap::plan_team`] 拒绝空 id）。
///
/// 保留它的代价必须说清：**它对工作树无效** —— 一个 v15 时代建在工作树里的团队
/// （`~/.neeko/worktrees/<name>`）在路径前缀规则下仍然找不到项目，起成员依旧会失败。
/// 这不是这里能修的（那是旧数据缺失了「项目归属」这个事实），但它是**有意保留**的行为：
/// 默默降级成 `Local` 会让一个 SSH 项目的旧团队突然在老本机跑起来。
#[must_use]
pub fn environment_source(team: &Team) -> EnvironmentSource {
    if team.project_id.is_empty() {
        EnvironmentSource::LegacyPath(team.project_path.clone())
    } else {
        EnvironmentSource::ProjectId(team.project_id.clone())
    }
}

/// 团队根所属仓库的 **git dir**（通常是 `<repo>/.git`）。
///
/// 两个 git 形态都要认：
///
/// | `<team_root>/.git` | 含义 | 仓库 git dir |
/// | --- | --- | --- |
/// | 目录 | 主 checkout | 就是该目录 |
/// | gitfile（`gitdir: <path>`） | 团队根自己是工作树 / 子模块 | 取 gitfile 指向的目录，再剥掉末尾的 `worktrees/<name>` |
///
/// 剥那一级是**唯一**的形态判断，不是启发式：linked worktree 的 gitdir 恒为
/// `<repo>/.git/worktrees/<name>`（git 自己的布局）。团队根本身是工作树时，不剥就会把
/// 「同一个仓库的姊妹树」全部判成外部仓库 —— 而“团队建在工作树里”是允许的既有形态
/// （`start_team_session` 的 `workspace_worktree`）。
///
/// 非 git 目录 → `InvalidInput`：没有仓库身份就无法回答“这是不是同仓的树”（`Shared` 分支
/// 不会走到这里，所以非 git 项目仍可用团队 —— 只是它的成员不能指定外部工作树）。
fn repo_git_dir(team_root: &Path) -> Result<PathBuf, AppError> {
    let dot_git = team_root.join(".git");
    if dot_git.is_dir() {
        return canonicalize(&dot_git, "repository git directory");
    }
    if dot_git.is_file() {
        let git_dir = strip_worktree_segment(&read_gitfile(&dot_git)?);
        return canonicalize(&git_dir, "repository git directory");
    }
    Err(AppError::InvalidInput(format!(
        "team root {} is not a git working tree, so a member worktree outside it cannot be \
         proven to belong to the same repository",
        team_root.display()
    )))
}

/// 读 gitfile 首行 `gitdir: <path>`；相对路径按**持有它的目录**解析。
///
/// `gitdir:` 后允许一个空格（git 的标准写法），也容忍 `\r`（Windows 的 CRLF）。
fn read_gitfile(dot_git: &Path) -> Result<PathBuf, AppError> {
    let text = std::fs::read_to_string(dot_git)
        .map_err(|err| AppError::Io(format!("reading {} failed: {err}", dot_git.display())))?;
    let line = text.lines().next().unwrap_or_default().trim();
    let raw = line
        .strip_prefix("gitdir:")
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
        .ok_or_else(|| {
            AppError::InvalidInput(format!(
                "{} does not start with `gitdir:`; it is not a gitfile",
                dot_git.display()
            ))
        })?;
    Ok(resolve_relative(dot_git.parent(), raw))
}

/// 相对路径按给定基准目录解析（绝对路径原样返回）。
fn resolve_relative(base: Option<&Path>, raw: &str) -> PathBuf {
    let path = Path::new(raw);
    if path.is_absolute() {
        return path.to_path_buf();
    }
    base.unwrap_or_else(|| Path::new(".")).join(path)
}

/// `<repo>/.git/worktrees/<name>` → `<repo>/.git`；其它形态原样返回。
fn strip_worktree_segment(git_dir: &Path) -> PathBuf {
    let parent_is_worktrees = git_dir
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|name| name == "worktrees");
    if parent_is_worktrees {
        return git_dir
            .parent()
            .and_then(Path::parent)
            .map_or_else(|| git_dir.to_path_buf(), Path::to_path_buf);
    }
    git_dir.to_path_buf()
}

/// 候选路径是不是**这个仓库**的工作树（主 checkout 自身也算）。
///
/// 只读两个文件，不问 git 命令：`gitworktree` 的归属本来就是 git 写进 `.git` 的事实。
fn is_worktree_of(target: &Path, repo_git: &Path) -> Result<bool, AppError> {
    let dot_git = target.join(".git");
    if dot_git.is_dir() {
        // 主 checkout：它的 `.git` 就是仓库 git dir 本身。
        return Ok(canonicalize(&dot_git, "worktree git directory")? == repo_git);
    }
    if dot_git.is_file() {
        let git_dir = read_gitfile(&dot_git)?;
        let git_dir = canonicalize(&git_dir, "worktree git directory")?;
        return Ok(git_dir.starts_with(repo_git.join("worktrees")));
    }
    // 普通目录：不是 git 工作树，不能当成员 cwd（那里没有分支 / HEAD 可归）。
    Ok(false)
}

/// `canonicalize` + 把「路径不存在 / 不可读」翻成可读的 `InvalidInput`。
fn canonicalize(path: &Path, what: &str) -> Result<PathBuf, AppError> {
    std::fs::canonicalize(path).map_err(|err| {
        AppError::InvalidInput(format!(
            "{what} {} cannot be used as a working directory: {err}",
            path.display()
        ))
    })
}

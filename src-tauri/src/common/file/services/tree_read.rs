//! 统一目录树读取：Local 走 fs 递归（读前剪枝 + ignored 标注），WSL/Remote 走
//! 远程 `find` + `git ls-files --ignored`；含读层 gitignore 过滤器解析兜底。

use crate::common::executor::factory::ExecTarget;
use crate::common::file::watcher::GitIgnoreFilter;
use crate::common::git::parsers::build_file_tree_from_find;
use crate::core::exec::collect;
use crate::project::types::FileNode;
use crate::AppError;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use super::ignored_cache::{
    apply_ignored_to_tree, fetch_remote_ignored_paths, get_or_fetch_remote_ignored_paths,
};

/// 文件树默认递归深度
pub const DEFAULT_TREE_DEPTH: u32 = 3;

/// 单层目录条目上限（红线 4：单次 Command 返回 JSON 不超过 2MB）。
///
/// `FileNode` 的 JSON 约 120–200B（name + path + 布尔 + 空数组），2000 条约
/// 0.3–0.5MB，为 2MB 上限留足余量。达到上限即停止该层读取（不先全量收集再
/// 截断），置 `truncated` 并向上传播到顶层结果。
///
/// 动机：`target/debug/deps` 这类目录一级可达 88 万条，无界读取会把全部条目
/// 序列化经 IPC 返回，撞红线 4 并爆内存（`research/raw-perf-evidence.md`）。
pub const MAX_DIR_ENTRIES: usize = 2000;

/// 目录树读取结果：节点 + 截断语义（红线 4）。
///
/// `truncated` 是**顶层**标记：任意层因 [`MAX_DIR_ENTRIES`] 截断都会向上传播，
/// 使消费侧能区分「目录确实只有这些条目」与「被上限截断」。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirTreeResult {
    /// 该层（或嵌套层合并后）的目录条目；任意层被截断时仍是有界集合。
    pub nodes: Vec<FileNode>,
    /// 任意层命中 [`MAX_DIR_ENTRIES`] 被截断为 true。
    pub truncated: bool,
}

/// 校验 WSL / Remote 文件树懒加载使用的相对子路径。
/// 远程路径无法在本端 canonicalize，必须先用严格语法校验拒绝越界：
/// 仅接受以 `/` 分隔、不含穿越段或分隔符变体的普通相对路径。
pub(super) fn validate_remote_sub_path(sub_path: &str) -> Result<(), AppError> {
    if sub_path.is_empty()
        || sub_path.starts_with('/')
        || sub_path.contains('\\')
        || sub_path.contains('\0')
        || sub_path
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(AppError::File(format!(
            "Invalid sub path outside root directory: {sub_path}"
        )));
    }
    Ok(())
}

/// 统一读取目录树，按 ExecTarget 类型分发。
///
/// Local：`gitignore` 为分层过滤器引用，由命令层从 `WatcherManager::gitignore_for`
/// 取得 —— 读前剪枝 + ignored 标记与 watcher 事件过滤共用同一份规则。
/// WSL/Remote：通过远程 `git ls-files` 获取被忽略路径集合，标记 + 剪枝。
pub async fn read_dir_tree(
    project_id: &str,
    target: &ExecTarget,
    root_path: &str,
    sub_path: Option<&str>,
    max_depth: u32,
    gitignore: Option<&crate::common::file::watcher::GitIgnoreFilter>,
) -> Result<DirTreeResult, AppError> {
    match target {
        ExecTarget::Local => {
            let base = PathBuf::from(root_path);
            let target_path = match sub_path {
                Some(sp) => base.join(sp),
                None => base.clone(),
            };
            crate::common::utils::path_resolver::validate_within_root(&target_path, &base)?;
            // 读前剪枝（S1-2）：进入 ignored 目录前即停止递归 —— 大仓库的
            // node_modules/target 在 depth 内可能有数千条目，先扫后剪等于白付全部 IO。
            // std::fs 递归扫描会阻塞 async driver，必须整体移交 blocking 线程池；
            // GitIgnoreFilter 内部是 Arc 共享，clone 只复制控制块与路径。
            let filter = gitignore.cloned();
            tokio::task::spawn_blocking(move || {
                read_dir_recursive(&target_path, &base, max_depth, filter.as_ref())
            })
            .await
            .map_err(|e| AppError::File(format!("Failed to read directory tree: {}", e)))?
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let effective_sub = sub_path.filter(|sp| !sp.is_empty());
            if let Some(sp) = effective_sub {
                validate_remote_sub_path(sp)?;
            }
            let actual_path = match effective_sub {
                Some(sp) => format!("{}/{}", root_path, sp),
                None => root_path.to_string(),
            };
            let args = build_find_tree_args(&actual_path, max_depth);
            let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
            // argv 形态：`find` 是独立可执行文件；stderr 由 `collect` 分开保留（原本的
            // `2>/dev/null` 不再需要），尾部 `| sort` 改在 Rust 侧排序。
            let output = collect(target, "find", &arg_refs, None)
                .await
                .map_err(|e| AppError::File(format!("Failed to read dir tree: {}", e)))?;

            // find 非零退出（如个别目录无权限）不代表整树失败：stdout 仍包含已扫描路径。
            // 故用 collect（保留非零退出）而非 run（非零即 Err），避免整树被丢弃。
            let raw = String::from_utf8_lossy(&output.stdout);
            // 行形如 `<type> <path>`：排序键必须是**路径**，否则按类型字符先聚成一堆，
            // 树的构建顺序虽不影响结果，但排序稳定性对测试与 diff 可读性有用。
            let mut lines: Vec<&str> = raw.lines().collect();
            lines.sort_unstable_by_key(|line| line.split_once(' ').map_or(*line, |(_, p)| p));
            let find_output = lines.join("\n");
            let mut tree = build_file_tree_from_find(&find_output, &actual_path);
            if let Some(sp) = effective_sub {
                prefix_paths(&mut tree, sp);
            }
            // WSL/Remote gitignore：远程端 git ls-files 获取被忽略路径集合，
            // 标记 + 剪枝（与 Local GitIgnoreFilter 同语义）。
            let ignored_paths =
                get_or_fetch_remote_ignored_paths(project_id, target, root_path, || {
                    fetch_remote_ignored_paths(target, root_path)
                })
                .await;
            apply_ignored_to_tree(&mut tree, &ignored_paths);
            // WSL/Remote 分支本次不施加单层上限（行为不变）：远程 find 已受 max_depth
            // 约束，海量单目录的截断是已知缺口（见 implement.md · W3）。
            Ok(DirTreeResult {
                nodes: tree,
                truncated: false,
            })
        }
    }
}

/// 构建 WSL/Remote 文件树扫描的 `find` argv。
/// 仅排除 git 元数据目录 `.git`（`git status --ignored` 永不报告它，且不是用户工作文件）；
/// `node_modules`、`target` 等改由前端基于 .gitignore 灰显，不再在后端硬编码排除。
pub(super) fn build_find_tree_args(actual_path: &str, max_depth: u32) -> Vec<String> {
    vec![
        actual_path.to_string(),
        "-maxdepth".to_string(),
        max_depth.to_string(),
        "-not".to_string(),
        "-path".to_string(),
        "*/.git/*".to_string(),
        "-not".to_string(),
        "-name".to_string(),
        ".git".to_string(),
        // 带上类型：`-maxdepth 1` 时子目录没有任何子路径，纯结构推断会把它们判成文件
        // （远端树因此「展开一次后子目录全变文件」）。`%y` 由 `find` 直接给出，
        // 不依赖 GNU 之外的能力（WSL 与主流 Linux 均满足）。
        "-printf".to_string(),
        "%y %p\n".to_string(),
    ]
}

/// 读层现场构建的 gitignore 过滤器缓存（键 = 过滤器根）。
///
/// 只缓存「现场构建」的过滤器：主项目读路径复用 watcher 共享过滤器（不进缓存）。
/// per-unit 挂载下共享过滤器根恒等于读取根，本缓存实际服务**单元未挂载窗口**
/// 的读（首载与 watch 挂载的竞态、非激活单元被释放后）——避免该窗口内每次读树
/// （含懒加载逐目录展开）重复全树遍历构建。失效由挂载单元回调的 rules_changed
/// 分支驱动（`invalidate_local_gitignore_cache`）；**已知边界**：单元未挂载期间
/// 的规则变化无事件源观测、缓存不失效，挂载后共享过滤器接管（竞态窗口内可能
/// 读到旧值一次）。
static LOCAL_GITIGNORE_CACHE: LazyLock<Mutex<HashMap<PathBuf, Arc<GitIgnoreFilter>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn local_gitignore_cache() -> &'static Mutex<HashMap<PathBuf, Arc<GitIgnoreFilter>>> {
    &LOCAL_GITIGNORE_CACHE
}

/// 清除读层现场构建的 gitignore 过滤器缓存。
///
/// 挂载单元的规则变更（`.gitignore` / `exclude`）时由 watcher 回调的
/// rules_changed 分支调用（`watcher/manager/callbacks.rs`），避免 ignored 标记 /
/// 剪枝 stale；主项目读路径复用 watcher 过滤器，不受影响。
pub fn invalidate_local_gitignore_cache() {
    if let Ok(mut cache) = local_gitignore_cache().lock() {
        cache.clear();
    }
}

/// 解析读层 gitignore 过滤器（读层自洽，不依赖 watcher 挂载时序）。
///
/// - watcher 已挂载且过滤器根 == 读取根 → 复用共享过滤器（与事件过滤 /
///   规则热重载同源），并携带热重载；
/// - 读取根 ≠ 共享过滤器根 → 现场构建以读取根为根的过滤器，结果按 root 进
///   读层缓存，避免懒加载逐目录展开时重复全树遍历构建。（per-unit 挂载下
///   `gitignore_for` 按单元定址、过滤器根恒等于读取根，此分支当前不可达，
///   防御性保留；旧项目级 watcher「过滤器根固定在主项目路径」的前提已随
///   per-unit 重构退役。）
/// - watcher 未挂载（切换项目时前端 fire-and-forget 激活与文件树首载并发，
///   watch 尚未完成）且 Local 目标是 git 仓库 → 现场构建兜底，保证首屏
///   文件树即带 ignored 标注 —— 否则无标注的首载结果被前端目录缓存为
///   loaded，灰显只能靠手动刷新修复；
/// - 非 git 目录 / 非 Local 目标（ignored 走远程 `git ls-files`）→ 不构建。
///
/// `is_git_repo`（fs 元数据探测）与 `GitIgnoreFilter` 构造（阻塞全树遍历）
/// 均为阻塞 I/O，必须整体移交 blocking 线程执行，禁止进入 async driver。
///
/// `user_excludes` 是用户级 `watcherExclude` 快照（由组合根从配置域读取后传入）——
/// 本服务不感知配置文件路径，只消费模式。
pub async fn resolve_gitignore_filter(
    target: &ExecTarget,
    existing: Option<Arc<GitIgnoreFilter>>,
    base: &Path,
    user_excludes: &[String],
) -> Option<Arc<GitIgnoreFilter>> {
    // 非 Local 目标的 ignored 标注走远程 `git ls-files`，不构建本地兜底过滤器
    // （远程路径可能恰好以本地挂载/UNC 形式存在，误判会引入无谓的全树遍历）。
    if !matches!(target, ExecTarget::Local) {
        return None;
    }
    // 复用共享过滤器仅当根一致；根不匹配（linked worktree）落到下方现场构建。
    if let Some(filter) = existing {
        if filter.same_root(base) {
            return Some(filter);
        }
    }
    // 读层缓存：同 root 的现场构建复用（未挂载窗口每次读树全树遍历成本高）。
    // 规则变更由 invalidate_local_gitignore_cache 清除（callbacks.rs rules_changed 分支驱动）。
    if let Ok(cache) = local_gitignore_cache().lock() {
        if let Some(cached) = cache.get(base) {
            return Some(Arc::clone(cached));
        }
    }
    let root = base.to_path_buf();
    let user_excludes = user_excludes.to_vec();
    let built = tokio::task::spawn_blocking(move || {
        if !crate::common::git::local::is_git_repo(&root) {
            return None;
        }
        Some(Arc::new(GitIgnoreFilter::with_user_excludes(
            root,
            &user_excludes,
        )))
    })
    .await;
    let filter = flatten_join_result(built)?;
    if let Ok(mut cache) = local_gitignore_cache().lock() {
        cache.insert(base.to_path_buf(), Arc::clone(&filter));
    }
    Some(filter)
}

/// `spawn_blocking` join 结果 → 过滤器的退化映射。
///
/// join 失败（runtime 关闭 / 闭包 panic）语义为退化为 `None` = 无过滤器 =
/// 无 ignored 标注（与修复前一致），不掩盖错误。独立纯函数使 join 失败分支可直测。
pub(super) fn flatten_join_result(
    result: Result<Option<Arc<GitIgnoreFilter>>, tokio::task::JoinError>,
) -> Option<Arc<GitIgnoreFilter>> {
    result.ok().flatten()
}

/// 递归给所有节点的 path 字段加上前缀
fn prefix_paths(nodes: &mut [FileNode], prefix: &str) {
    for node in nodes.iter_mut() {
        node.path = format!("{}/{}", prefix, node.path);
        if !node.children.is_empty() {
            prefix_paths(&mut node.children, prefix);
        }
    }
}

/// 本地递归读取目录树：.git 硬过滤 + gitignore 分层过滤器读前剪枝 + ignored 标注。
///
/// 每层最多处理 [`MAX_DIR_ENTRIES`] 条：达到即停止该层读取并置 `truncated`，
/// 任意层截断都向上传播到顶层结果（红线 4）。
pub(super) fn read_dir_recursive(
    dir: &Path,
    project_root: &Path,
    depth: u32,
    gitignore: Option<&crate::common::file::watcher::GitIgnoreFilter>,
) -> Result<DirTreeResult, AppError> {
    if depth == 0 {
        return Ok(DirTreeResult {
            nodes: vec![],
            truncated: false,
        });
    }

    let mut nodes = Vec::new();
    let mut truncated = false;

    let entries = std::fs::read_dir(dir)
        .map_err(|e| AppError::File(format!("Failed to read directory: {}", e)))?;

    for entry in entries.flatten() {
        // 红线 4：达到单层上限即停止读取（不先全量收集再截断）。
        if nodes.len() >= MAX_DIR_ENTRIES {
            truncated = true;
            break;
        }
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy().to_string();

        // git 元数据目录永不进入文件树：git status --ignored 不报告 .git（含 linked
        // worktree 场景的 .git 文件），只能在此排除；node_modules 等改由前端 .gitignore 灰显。
        if name == ".git" {
            continue;
        }

        let file_type = entry
            .file_type()
            .map_err(|e| AppError::File(e.to_string()))?;
        let full_path = entry.path();

        let relative_path = full_path
            .strip_prefix(project_root)
            .map_err(|e| AppError::File(e.to_string()))?
            .to_string_lossy()
            .replace('\\', "/");

        // S5：gitignore 判定走分层过滤器（与 watcher 事件过滤同一份规则）；
        // 命中的目录保留节点（灰显）但不递归 children，命中的文件保留并标记。
        let is_ignored =
            gitignore.is_some_and(|f| f.should_ignore_own(&full_path, file_type.is_dir()));
        if file_type.is_dir() {
            if is_ignored {
                nodes.push(FileNode {
                    name,
                    path: relative_path,
                    is_dir: true,
                    children: vec![],
                    ignored: true,
                });
                continue;
            }
            let child = read_dir_recursive(&full_path, project_root, depth - 1, gitignore)?;
            // 任意层截断都向上传播：顶层 `truncated` 覆盖整棵读取。
            truncated |= child.truncated;
            nodes.push(FileNode {
                name,
                path: relative_path,
                is_dir: true,
                children: child.nodes,
                ignored: false,
            });
        } else {
            nodes.push(FileNode {
                name,
                path: relative_path,
                is_dir: false,
                children: vec![],
                ignored: is_ignored,
            });
        }
    }

    nodes.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            if a.is_dir {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        } else {
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
        }
    });

    Ok(DirTreeResult { nodes, truncated })
}

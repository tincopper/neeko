//! Java 侧「下载源码」（IDEA 的 Download Sources）的**生态知识**。
//!
//! 输入是本地 Maven 仓库里的一个二进制 jar，输出是它的源码 jar 下载地址：
//!
//! ```text
//! <repo>/<group 段…>/<artifact>/<version>/<artifact>-<version>.jar
//!   → https://repo1.maven.org/maven2/<group 段…>/<artifact>/<version>/<artifact>-<version>-sources.jar
//! ```
//!
//! 为什么由插件提供（红线 15）：「Maven 坐标怎么从本地布局反解」是 Java 生态知识，
//! 通用层只该知道「有个 URL、下回来、校验、落盘」。换成 Gradle / NuGet 时新增的是
//! 本文件的兄弟实现，不是通用层的分支。
//!
//! 局限（明确记录，不假装支持）：只处理标准 Maven 布局；Gradle 缓存（`~/.gradle`）
//! 与自定义仓库（`<repositories>` 指向私服）不在范围内 —— 反解出的中央仓库地址对
//! 私服构件会 404，此时报错文案会说明「该构件可能来自私服，请手工放置 sources jar」。

use std::path::{Path, PathBuf};

use crate::lsp::plugin::types::SourceDownloadRequest;

/// Maven Central 的稳定对外入口（`repo1`，与 java-debug bundle 同源选择）。
pub const MAVEN_CENTRAL: &str = "https://repo1.maven.org/maven2";

/// 一次源码下载的**计划**（纯数据，可单测；不含 IO）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourcesPlan {
    /// 源码 jar 的下载地址。
    pub url: String,
    /// 落盘目标（与二进制 jar 同目录的 `<stem>-sources.jar`）。
    pub dest: PathBuf,
}

/// 从本地 Maven 仓库布局反解出源码 jar 的下载计划。
///
/// 布局判据（结构，不是仓库绝对路径）：`…/<version>/<artifact>-<version>.jar`，
/// 且 `<version>` 的父目录是 `<artifact>`。反解失败返回 `None`（调用方给可操作提示）。
#[must_use]
pub fn plan_for_local_jar(jar: &Path, repo_root: Option<&Path>) -> Option<SourcesPlan> {
    let stem = jar.file_stem()?.to_str()?;
    // 源码 jar 自身：无需下载（幂等）。
    if stem.ends_with("-sources") {
        return None;
    }
    // Maven 布局：`<repo>/<group 段…>/<artifact>/<version>/<artifact>-<version>.jar`
    // 因此 jar 的父目录是 **version**，祖父目录才是 artifact。
    let version_dir = jar.parent()?;
    let version = version_dir.file_name()?.to_str()?;
    let artifact = version_dir.parent()?.file_name()?.to_str()?;
    // 名字必须是 `<artifact>-<version>`（可带 classifier：`<artifact>-<version>-tests`）。
    let rest = stem.strip_prefix(artifact)?.strip_prefix('-')?;
    if !(rest == version || rest.starts_with(&format!("{version}-"))) {
        return None;
    }

    let group_root = repo_root?;
    let relative = version_dir.strip_prefix(group_root).ok()?;
    let mut segments: Vec<String> = relative
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    // 末两段是 artifact / version，其余是 group 段。
    if segments.len() < 3 {
        return None;
    }
    segments.pop();
    segments.pop();
    let url = format!(
        "{MAVEN_CENTRAL}/{}/{artifact}/{version}/{stem}-sources.jar",
        segments.join("/")
    );

    let dest = jar.with_file_name(format!("{stem}-sources.jar"));
    Some(SourcesPlan { url, dest })
}

/// 插件声明的下载实现（`LspPlugin::source_downloader`）。
///
/// 幂等：目标已存在时 [`crate::lsp::source_download::download_to_blocking`] 直接返回复用。
/// 校验：先取 `.sha1`；**取不到就拒绝**（不静默放行未校验的构件），错误文案说明原因。
pub fn download_sources(request: &SourceDownloadRequest) -> Result<PathBuf, String> {
    crate::lsp::source_download::require_local(&request.target)?;

    let repo_root = maven_repo_root();
    let plan =
        plan_for_local_jar(&request.binary_archive, repo_root.as_deref()).ok_or_else(|| {
            format!(
                "Cannot resolve a Maven coordinate for {}. Only standard Maven layout \
             (`<repo>/<group>/<artifact>/<version>/<artifact>-<version>.jar`) is supported; \
             Gradle caches and private repositories are not. Place the sources jar next to the \
             binary jar manually if you have it.",
                request.binary_archive.display()
            )
        })?;
    if plan.dest.is_file() {
        return Ok(plan.dest);
    }

    let expected =
        crate::lsp::source_download::fetch_sha1_blocking(&plan.url).ok_or_else(|| {
            format!(
                "No checksum available for {} ({}), so Neeko refused to install an unverified \
             archive. This usually means the artifact is not on Maven Central (private \
             repository?) or the coordinate was resolved incorrectly.",
                plan.url,
                crate::lsp::source_download::sha1_url(&plan.url)
            )
        })?;
    let outcome =
        crate::lsp::source_download::download_to_blocking(&plan.url, Some(&expected), &plan.dest)?;
    Ok(PathBuf::from(outcome.path))
}

/// Maven 本地仓库根的位置知识（**唯一来源**）：`MAVEN_REPO` 优先，否则主目录下的
/// `.m2/repository`。外部根探针（java.rs）与下载链路（本文件 [`maven_repo_root`]）都从
/// 这一对常量取 —— 同一条知识不写两遍，改仓库约定只动这里。
pub const MAVEN_REPO_ENV: &str = "MAVEN_REPO";
/// 未设置 `MAVEN_REPO` 时主目录下的相对路径（`/` 分隔）。
pub const MAVEN_REPO_HOME_FALLBACK: &str = ".m2/repository";

/// 解析 Maven 本地仓库根（宿主侧）。
///
/// 下载只在 Local 发生：宿主环境与宿主 home 就是目标环境，因此**不做命令执行**，直接
/// 复用 `EnvOrHome` 探针的解析规则（`lsp::external_roots::resolve_env_or_home`）——
/// 树里注册的根与反解坐标用的根因此逐字节一致。
fn maven_repo_root() -> Option<PathBuf> {
    crate::lsp::external_roots::local_env_or_home_blocking(MAVEN_REPO_ENV, MAVEN_REPO_HOME_FALLBACK)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> PathBuf {
        PathBuf::from("/home/u/.m2/repository")
    }

    #[test]
    fn plans_sources_jar_from_standard_maven_layout() {
        let jar = repo().join("com/example/demo/1.0/demo-1.0.jar");
        let plan = plan_for_local_jar(&jar, Some(&repo())).expect("plan");
        assert_eq!(
            plan.url,
            "https://repo1.maven.org/maven2/com/example/demo/1.0/demo-1.0-sources.jar"
        );
        assert_eq!(
            plan.dest,
            repo().join("com/example/demo/1.0/demo-1.0-sources.jar")
        );
    }

    #[test]
    fn classifier_jars_resolve_to_their_own_sources_name() {
        // `demo-1.0-tests.jar` → `demo-1.0-tests-sources.jar`（Maven 的 classifier 规则）
        let jar = repo().join("com/example/demo/1.0/demo-1.0-tests.jar");
        let plan = plan_for_local_jar(&jar, Some(&repo())).expect("plan");
        assert!(plan.url.ends_with("/1.0/demo-1.0-tests-sources.jar"));
    }

    #[test]
    fn sources_jar_itself_has_no_plan() {
        let jar = repo().join("com/example/demo/1.0/demo-1.0-sources.jar");
        assert!(plan_for_local_jar(&jar, Some(&repo())).is_none());
    }

    #[test]
    fn non_maven_layout_yields_no_plan() {
        // 不在仓库根之下
        let jar = PathBuf::from("/tmp/demo-1.0.jar");
        assert!(plan_for_local_jar(&jar, Some(&repo())).is_none());
        // 名字与父目录 artifact 不匹配（`other-1.0.jar` 放在 `demo/1.0/`）
        let mismatch = repo().join("com/example/demo/1.0/other-1.0.jar");
        assert!(plan_for_local_jar(&mismatch, Some(&repo())).is_none());
        // 没有仓库根 → 无法反解 group 段
        let jar = repo().join("com/example/demo/1.0/demo-1.0.jar");
        assert!(plan_for_local_jar(&jar, None).is_none());
    }

    #[test]
    fn version_mismatch_with_parent_directory_is_rejected() {
        // `<artifact>-<version>.jar` 的 version 必须等于父目录名
        let jar = repo().join("com/example/demo/2.0/demo-1.0.jar");
        assert!(plan_for_local_jar(&jar, Some(&repo())).is_none());
    }
}

//! 「下载源码」（IDEA 的 Download Sources）的**通用通道**。
//!
//! 分层（红线 15）：
//! - **语言知识**（这个二进制 jar 的源码坐标是什么）= 插件声明的 [`SourceDownloader`]；
//! - **通用机制**（HTTP 取回 / 摘要校验 / 原子落盘 / 幂等）= 本模块。
//!
//! 为什么需要摘要校验：源码包也要防「传输损坏 / 镜像投毒」。Maven 对每个构件都发布
//! `.sha1`，因此**校验和与被校验对象来自不同文件**（比同源 `.sha256` 强，虽然仍弱于
//! 固化常量 —— 但源码包的版本随依赖变化，无法像 java-debug bundle 那样 pin 死）。
//! 拿不到 `.sha1` 时**不静默放行**：明确报错并说明原因，由用户决定是否手工放置。

use std::path::{Path, PathBuf};

use crate::common::executor::factory::ExecTarget;

/// 下载体积上限（源码包远小于此值；超限视为异常响应，红线 4 的同源考虑）。
pub const MAX_SOURCE_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
/// 单次下载超时（秒）。
const DOWNLOAD_TIMEOUT_SECS: u64 = 120;

/// 下载结果：落盘路径 + 是否复用了已有文件（幂等）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceDownloadOutcome {
    /// 源码归档的绝对路径（目标环境语义）。
    pub path: String,
    /// 已存在直接复用（未发起网络请求）。
    pub reused: bool,
}

/// 源码归档的目标路径：与二进制归档同目录的 `<stem>-sources.jar`。
///
/// 为什么同目录：Maven 布局里源码 jar 与二进制 jar 并排，jdtls / 我们的归档浏览都按
/// 「同目录 sibling」查找（`java_source_materializer::sources_jar_for`）。放别处会让
/// 「下载成功但浏览仍找不到源码」。
#[must_use]
pub fn sources_sibling_of(binary_archive: &Path) -> Option<PathBuf> {
    let stem = binary_archive.file_stem()?.to_str()?;
    // 大小写不敏感：`A-SOURCES.JAR` 与 `a-sources.jar` 是同一类产物。判据必须与
    // `is_sources_archive`（树里隐藏它）**同源**，否则会出现「树里隐藏了它，却给它的
    // 主 jar 拼出一个 `A-SOURCES-sources.jar` 下载目标」—— 同一条知识两处各判一次
    // 就会分叉（2026-12-17 实测）。
    if is_sources_stem(stem) {
        return Some(binary_archive.to_path_buf());
    }
    Some(binary_archive.with_file_name(format!("{stem}-sources.jar")))
}

/// [`sources_sibling_of`] 的**字符串形态**：只换文件名，目录前缀逐字节保留。
///
/// 为什么不直接 `sources_sibling_of(..).to_string_lossy()`：那是**宿主** `Path` 语义 ——
/// `with_file_name` 会按宿主规则重拼最后一段。Windows 宿主上 POSIX 路径会被改成
/// `/m2/demo-1.0.jar` → `/m2\demo-1.0-sources.jar`，与列举结果里的原串永不相等。
/// 列举结果是**目标环境语义**的字符串（WSL/SSH 的 `find` 输出恒为 `/`），拿它查
/// 「文件列表里有没有 sibling」必须逐字节相等：sibling 的**文件名**仍由
/// [`sources_sibling_of`] 推（判据同源），前缀按输入原样拼回。
#[must_use]
pub fn sources_sibling_str(binary_archive: &str) -> Option<String> {
    let path = Path::new(binary_archive);
    let name_len = path.file_name()?.to_str()?.len();
    let sibling = sources_sibling_of(path)?;
    Some(format!(
        "{}{}",
        &binary_archive[..binary_archive.len() - name_len],
        sibling.file_name()?.to_str()?
    ))
}

/// 文件名主干是否已带 `-sources` 后缀（大小写不敏感）。
///
/// 这是 `-sources` 这一条知识的**唯一判据**：`sources_sibling_of`（目标路径推导）与
/// `is_sources_archive`（树里是否隐藏）都从它派生，不允许各自再写一份。
#[must_use]
fn is_sources_stem(stem: &str) -> bool {
    stem.to_ascii_lowercase().ends_with("-sources")
}

/// 下载 URL 的 `.sha1` 地址。
#[must_use]
pub fn sha1_url(url: &str) -> String {
    format!("{url}.sha1")
}

/// 校验 `bytes` 的 SHA-1 是否等于 `expected_hex`（大小写与空白容错）。
///
/// Maven 的 `.sha1` 文件内容通常是裸十六进制，但也见过 `<hash>  <filename>` 形态，
/// 因此只取第一段。
#[must_use]
pub fn verify_sha1(bytes: &[u8], expected_hex: &str) -> bool {
    let expected = expected_hex
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if expected.len() != 40 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return false;
    }
    sha1_hex(bytes) == expected
}

/// 计算字节流的 SHA-1（小写十六进制）。
#[must_use]
pub fn sha1_hex(bytes: &[u8]) -> String {
    use sha1::{Digest, Sha1};
    let mut hasher = Sha1::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(40);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// 下载一个源码归档到 `dest`（**同步**实现；调用方必须放进 `spawn_blocking`，红线 3）。
///
/// 契约：
/// - `dest` 已存在 → 直接返回 `reused: true`（重复点击不重下）；
/// - 下载后必须通过 `expected_sha1`（若提供）；不通过则**不落盘**并报错；
/// - 原子落盘（临时文件 + rename），中断不留半截文件。
pub fn download_to_blocking(
    url: &str,
    expected_sha1: Option<&str>,
    dest: &Path,
) -> Result<SourceDownloadOutcome, String> {
    if dest.is_file() {
        return Ok(SourceDownloadOutcome {
            path: dest.to_string_lossy().into_owned(),
            reused: true,
        });
    }
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(DOWNLOAD_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    let response = client
        .get(url)
        .send()
        .map_err(|e| format!("failed to download sources from {url}: {e}"))?
        .error_for_status()
        .map_err(|e| format!("download request failed for {url}: {e}"))?;
    if let Some(len) = response.content_length() {
        if len > MAX_SOURCE_ARCHIVE_BYTES {
            return Err(format!(
                "source archive at {url} is {len} bytes, over the {} MiB limit",
                MAX_SOURCE_ARCHIVE_BYTES / (1024 * 1024)
            ));
        }
    }
    let bytes = response
        .bytes()
        .map_err(|e| format!("failed to read download body from {url}: {e}"))?;
    if bytes.len() as u64 > MAX_SOURCE_ARCHIVE_BYTES {
        return Err(format!(
            "source archive at {url} exceeded the {} MiB limit",
            MAX_SOURCE_ARCHIVE_BYTES / (1024 * 1024)
        ));
    }

    if let Some(expected) = expected_sha1 {
        if !verify_sha1(&bytes, expected) {
            return Err(format!(
                "checksum mismatch for {url}: expected {expected}, got {}. \
                 The file was NOT installed; the repository may be corrupted or the artifact \
                 was replaced.",
                sha1_hex(&bytes)
            ));
        }
    }

    let parent = dest
        .parent()
        .ok_or_else(|| format!("invalid download target: {}", dest.display()))?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("failed to create {}: {e}", parent.display()))?;
    let tmp = dest.with_extension("jar.part");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("failed to write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, dest)
        .map_err(|e| format!("failed to install {}: {e}", dest.display()))?;

    Ok(SourceDownloadOutcome {
        path: dest.to_string_lossy().into_owned(),
        reused: false,
    })
}

/// 取 `.sha1` 文本（拿不到返回 `None`，由调用方决定是拒绝还是降级）。
///
/// 同步实现（调用方放进 `spawn_blocking`）。**不把「拿不到校验和」当成成功**：
/// 调用方必须显式选择策略，避免「静默放行」成为默认行为。
#[must_use]
pub fn fetch_sha1_blocking(url: &str) -> Option<String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .ok()?;
    let response = client
        .get(sha1_url(url))
        .send()
        .ok()?
        .error_for_status()
        .ok()?;
    let text = response.text().ok()?;
    let hash = text.split_whitespace().next()?.to_ascii_lowercase();
    (hash.len() == 40 && hash.chars().all(|c| c.is_ascii_hexdigit())).then_some(hash)
}

/// 目标环境守卫：源码下载只支持 Local（远程要落到目标环境，属独立工作）。
pub fn require_local(target: &ExecTarget) -> Result<(), String> {
    match target {
        ExecTarget::Local => Ok(()),
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => Err(
            "Downloading sources is only supported for local projects: the source archive must \
             land in the target environment, which Neeko cannot write from the host."
                .to_string(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_sibling_follows_maven_layout() {
        let jar = Path::new("/home/u/.m2/repository/com/example/demo-1.0.jar");
        assert_eq!(
            sources_sibling_of(jar).unwrap(),
            PathBuf::from("/home/u/.m2/repository/com/example/demo-1.0-sources.jar")
        );
        // 已经是 sources jar：幂等（不叠加后缀）
        let sources = Path::new("/m2/demo-1.0-sources.jar");
        assert_eq!(sources_sibling_of(sources).unwrap(), sources);
    }

    /// 字符串形态**逐字节保留输入的分隔符**：列举结果（WSL/SSH 的 `find` 输出恒为 `/`）
    /// 要拿它去文件列表里做精确匹配。经宿主 `Path` 重拼在 Windows 上会把最后一段换成
    /// `\`（`/m2/demo-1.0.jar` → `/m2\demo-1.0-sources.jar`），匹配必然落空
    /// （2026-12-18 Windows CI 实测）。
    #[test]
    fn sources_sibling_str_preserves_input_separators_verbatim() {
        assert_eq!(
            sources_sibling_str("/m2/com/example/demo-1.0.jar").as_deref(),
            Some("/m2/com/example/demo-1.0-sources.jar")
        );
        // 已是源码 jar：原串返回（与 `sources_sibling_of` 的幂等一致）
        assert_eq!(
            sources_sibling_str("/m2/DEMO-1.0-SOURCES.JAR").as_deref(),
            Some("/m2/DEMO-1.0-SOURCES.JAR")
        );
        // 无文件名（根 / 空串）：与 `sources_sibling_of` 同样回 `None`
        assert_eq!(sources_sibling_str("/"), None);
        assert_eq!(sources_sibling_str(""), None);
    }

    #[test]
    fn verify_sha1_accepts_bare_hash_and_sha1sum_format() {
        let bytes = b"hello";
        let digest = sha1_hex(bytes);
        assert_eq!(digest.len(), 40);
        assert!(verify_sha1(bytes, &digest));
        assert!(verify_sha1(bytes, &digest.to_uppercase()));
        // `sha1sum` 形态：`<hash>  <filename>`
        assert!(verify_sha1(bytes, &format!("{digest}  demo.jar")));
        // 错摘要
        assert!(!verify_sha1(bytes, &"0".repeat(40)));
        // 畸形（长度/非十六进制）一律 false，不 panic
        assert!(!verify_sha1(bytes, "abc"));
        assert!(!verify_sha1(bytes, &"z".repeat(40)));
        assert!(!verify_sha1(bytes, ""));
    }

    #[test]
    fn download_is_idempotent_when_target_exists() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let dest = tmp.path().join("demo-1.0-sources.jar");
        std::fs::write(&dest, b"already here").unwrap();
        let outcome = download_to_blocking("http://127.0.0.1:1/never", None, &dest).expect("reuse");
        assert!(outcome.reused);
        assert_eq!(std::fs::read(&dest).unwrap(), b"already here");
    }

    #[test]
    fn download_failure_does_not_create_partial_file() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let dest = tmp.path().join("demo-1.0-sources.jar");
        // 不可达地址：必须报错，且目标与临时文件都不存在（无半截文件）
        assert!(download_to_blocking("http://127.0.0.1:1/nope", None, &dest).is_err());
        assert!(!dest.exists());
        assert!(!dest.with_extension("jar.part").exists());
    }

    #[test]
    fn remote_targets_are_rejected_with_actionable_reason() {
        assert!(require_local(&ExecTarget::Local).is_ok());
        let err = require_local(&ExecTarget::Wsl {
            distro: "Ubuntu".to_string(),
        })
        .expect_err("remote must be rejected");
        assert!(err.contains("only supported for local"));
    }
}

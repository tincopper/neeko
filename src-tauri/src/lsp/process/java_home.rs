//! jdtls 的 `JAVA_HOME` 探测（按执行环境缓存）。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use crate::common::executor::factory::ExecTarget;

/// 从 `java -XshowSettings:properties -version` 输出解析 `java.home`。
///
/// - **空格形态**：`key = value` 与 `key=value` 均可（不同 JDK 发行版 / 包装脚本
///   会改写这份属性表；旧实现只认前者，形态一变就静默取不到 → JAVA_HOME 不注入，
///   jdtls 的 JDK 源码映射随之降级）。
/// - **完整键名匹配**：只接受键名恰好为 `java.home`（`java.home.xxx` / 值里出现
///   `java.home` 的行都不会误命中）。
/// - 键与值各自 `trim`（顺带吃掉 CRLF）；值成对引号时剥离（防御手工粘贴的输出）。
pub(super) fn parse_java_home(output: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;
        if key.trim() != "java.home" {
            return None;
        }
        let value = value.trim();
        let value = match value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
            Some(unquoted) => unquoted,
            None => value,
        };
        if value.is_empty() {
            None
        } else {
            Some(value.to_string())
        }
    })
}

/// 进程级缓存：`ExecTarget` 环境 → PATH `java` 对应的 JDK home（每环境探测一次）。
///
/// 按 [`ExecTarget::cache_key`] 键控：Local / WSL / SSH 的 `java` 互不相同，
/// 单槽缓存会把远端结果串给本地（或反之），注入错误的 `JAVA_HOME`。
pub(super) static JAVA_HOME_CACHE: LazyLock<Mutex<HashMap<String, Option<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 探测 target 环境里 PATH `java` 对应的 JDK home。
///
/// 供 jdtls spawn 注入 `JAVA_HOME`（对齐 VSCode `java.jdt.ls.java.home` 的
/// "Tooling JDK" 语义）：brew 的 jdtls 启动器默认 `JAVA_HOME=/opt/homebrew/opt/openjdk`
///（= 最新版，本机 26），可能超出 jdtls 支持范围导致 JDK 源码映射失效；改为跟随
/// 用户 PATH `java` 的 JDK（本机 21）。仅 java 会话创建时调用一次（缓存）。
/// 仅从 spawn_blocking 线程调用（`collect_blocking` 为同步桥）。
pub fn resolve_java_home(target: &ExecTarget) -> Option<String> {
    let cache_key = target.cache_key();
    if let Ok(guard) = JAVA_HOME_CACHE.lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return cached.clone();
        }
    }
    let resolved = (|| {
        let output = crate::core::exec::collect_blocking(
            target,
            "java",
            &["-XshowSettings:properties", "-version"],
        )
        .ok()?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        parse_java_home(&combined)
    })();
    if let Ok(mut guard) = JAVA_HOME_CACHE.lock() {
        guard.insert(cache_key, resolved.clone());
    }
    if resolved.is_none() {
        log::warn!("[LSP] Failed to resolve java.home from PATH `java`");
    } else {
        log::info!("[LSP] Resolved java.home for jdtls: {:?}", resolved);
    }
    resolved
}

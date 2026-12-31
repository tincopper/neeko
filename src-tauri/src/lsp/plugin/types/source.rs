//! 源码下载：`SourceDownloadRequest` / `SourceDownloader`。

/// 源码下载请求（`SourceDownloader` 的入参）。
///
/// 「这个二进制归档的源码在哪能下」是生态知识（Maven 坐标 / NuGet / 其他），因此由
/// 插件声明实现（红线 15）；通用层只负责 HTTP 取回、摘要校验与原子落盘。
#[derive(Clone)]
pub struct SourceDownloadRequest {
    /// 二进制归档的绝对路径（如 `~/.m2/.../demo-1.0.jar`）。
    pub binary_archive: std::path::PathBuf,
    /// 目标环境（Local / WSL / SSH）—— 下载落在**目标环境**，不在宿主。
    pub target: crate::common::executor::factory::ExecTarget,
    /// 项目路径（部分生态需要按项目解析版本）。
    pub project_path: String,
}

/// 源码下载实现（函数指针：无捕获、`Send + Sync`）。
///
/// 契约：成功时返回**源码归档的目标路径**（通常与二进制归档同目录的
/// `<stem>-sources.jar`），且该文件已就位；失败返回可读原因（含可操作提示）。
/// 实现必须幂等：目标已存在直接返回成功（重复点击不该重下）。
pub type SourceDownloader = fn(&SourceDownloadRequest) -> Result<std::path::PathBuf, String>;

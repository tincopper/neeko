//! 归档成员落盘：`ArchiveMaterializeRequest` / `ArchiveMaterializer`。

/// 归档条目落盘请求（`ArchiveMaterializer` 的入参）。
///
/// 归档成员在文件系统里不存在，必须有真实文件才能被编辑器打开；**落到哪**是
/// 「该语言的源码缓存布局」这一语言知识，因此由插件声明实现（红线 15）。
#[derive(Debug, Clone, Copy)]
pub struct ArchiveMaterializeRequest<'a> {
    /// 归档文件绝对路径（如 `<JDK>/lib/src.zip`、`foo-1.0-sources.jar`）。
    pub archive: &'a std::path::Path,
    /// 归档内条目相对路径（`/` 分隔，已通过语法校验，如
    /// `java.base/java/lang/String.java`）。
    pub entry: &'a str,
    /// 缓存根（`~/.neeko/<插件声明的子目录>`）。
    pub cache_root: &'a std::path::Path,
}

/// 归档条目落盘实现（函数指针：无捕获、`Send + Sync`）。
///
/// 契约：返回**真实文件绝对路径**；该路径必须落在插件既有缓存布局内 ——
/// 这样「文件树里点开」与「定义跳转打开」得到同一文件身份（不会分裂成两个 tab）。
/// 已存在直接复用（幂等），失败返回可读原因。
pub type ArchiveMaterializer =
    fn(&ArchiveMaterializeRequest<'_>) -> Result<std::path::PathBuf, String>;

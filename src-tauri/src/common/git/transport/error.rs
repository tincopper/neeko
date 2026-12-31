//! Git 错误分类：stderr 模式匹配与 [`GitExecError`]。

// ── 错误分类（AC8）─────────────────────────────────────────────────────────

/// Patterns matching true HTTPS authentication failures — triggers the in-app login dialog.
const AUTH_PATTERNS: &[&str] = &[
    "Authentication failed",
    "could not read Username",
    "could not read Password",
    "HTTP Basic: Access denied",
    "request failed with status 401",
    "Invalid username or password",
    "Support for password authentication was removed",
    "Bad credentials",
];

/// Patterns matching SSH authentication failures — guides the user to configure ssh-agent.
const AUTH_SSH_PATTERNS: &[&str] = &[
    "Permission denied (publickey)",
    "Host key verification failed",
];

/// Patterns matching pure network errors — shows network/remote-unreachable messages.
const NETWORK_PATTERNS: &[&str] = &[
    "fatal: unable to access",
    "Could not resolve host",
    "Connection timed out",
    "Failed to connect",
    "Connection refused",
    "RPC failed",
];

/// Patterns matching ambiguous errors — could be auth (404 for private repos) or network/path.
/// The caller should disambiguate based on context (HTTP 401 vs 404).
const AMBIGUOUS_PATTERNS: &[&str] = &[
    "Could not read from remote repository",
    "Repository not found",
    "The requested URL returned error",
];

/// Classified error kind from git command stderr analysis.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// HTTPS authentication failure or missing credentials — show login dialog.
    Auth,
    /// SSH authentication failure — guide ssh-agent setup.
    AuthSsh,
    /// Network error — show network unreachable message.
    Network,
    /// Ambiguous (could be auth or network) — caller decides based on context.
    Ambiguous,
    /// Current branch has no upstream configured.
    NoUpstream,
    /// Other or unrecognized error.
    Other,
}

/// Classify git stderr text into an [`ErrorKind`]. Pure function, easy to unit-test.
#[must_use]
pub fn classify_stderr(stderr: &str) -> ErrorKind {
    if AUTH_SSH_PATTERNS.iter().any(|p| stderr.contains(*p)) {
        return ErrorKind::AuthSsh;
    }
    if AUTH_PATTERNS.iter().any(|p| stderr.contains(*p)) {
        return ErrorKind::Auth;
    }
    if NETWORK_PATTERNS.iter().any(|p| stderr.contains(*p)) {
        return ErrorKind::Network;
    }
    if stderr.contains("has no upstream branch") || stderr.contains("no upstream configured") {
        return ErrorKind::NoUpstream;
    }
    if AMBIGUOUS_PATTERNS.iter().any(|p| stderr.contains(*p)) {
        return ErrorKind::Ambiguous;
    }
    ErrorKind::Other
}

/// Git execution error with classified kind and raw output.
///
/// `run_git_opts` returns this wrapped in `anyhow::Error` on non-zero exit.
/// Callers can downcast to inspect `kind`, the original stderr, and the exit code.
#[derive(Debug)]
pub struct GitExecError {
    /// Classified error kind.
    pub kind: ErrorKind,
    /// Raw stderr from the git command.
    pub stderr: String,
    /// Raw stdout from the git command.
    pub stdout: String,
    /// The git command that was executed (for display).
    pub command: String,
    /// Process exit code. `-1` when the command never ran (spawn failure).
    pub exit_code: i32,
}

impl std::fmt::Display for GitExecError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "git command failed: {} (kind={:?}): {}",
            self.command,
            self.kind,
            self.stderr.trim()
        )
    }
}

impl std::error::Error for GitExecError {}

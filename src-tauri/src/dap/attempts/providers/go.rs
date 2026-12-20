//! Go native debug build provider (parity with `languages/go/debug.ts`).

use std::path::{Path, PathBuf};

use super::super::types::{DebugArtifact, NativeDebugRequest, TargetKind};
use super::provider::{ArtifactResolution, BuildSpec, DebugBuildProvider};
use crate::dap::project_context::ExecWorkspace;
use crate::dap::types::{DebugBuildOutput, LaunchConfig};
use crate::AppError;

pub struct GoBuildProvider;

/// 清洗子测试名为安全文件名；发生替换时追加 FNV-1a 8 hex（与 TS 同语义）。
fn safe_binary_name(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe == name {
        return format!(".neeko/test-bin/{name}");
    }
    let mut hash: u32 = 0x811c9dc5;
    for b in name.as_bytes() {
        hash ^= u32::from(*b);
        hash = hash.wrapping_mul(0x01000193);
    }
    format!(".neeko/test-bin/{safe}-{hash:08x}")
}

/// 从 sourceFile 相对执行单元根推导 Go 包目录（cwd 相对 `./dir` / `.`）。
///
/// 向上找最近的 `go.mod`：嵌套 module 时包路径必须相对 module 根（`go test`
/// 在 module 内寻址）；探测不到时回退文件所在目录。
async fn package_dir(exec_root: &str, source_file: &str) -> String {
    let root = Path::new(exec_root);
    let source = Path::new(source_file);
    let relative = source.strip_prefix(root).unwrap_or(source);
    let parent = relative
        .parent()
        .and_then(|p| p.to_str())
        .unwrap_or("")
        .replace('\\', "/");
    let parts: Vec<&str> = parent.split('/').filter(|p| !p.is_empty()).collect();
    for i in (0..=parts.len()).rev() {
        let candidate_dir = parts[..i].join("/");
        let go_mod = if candidate_dir.is_empty() {
            root.join("go.mod")
        } else {
            root.join(&candidate_dir).join("go.mod")
        };
        if tokio::fs::try_exists(&go_mod).await.unwrap_or(false) {
            let package = parts[i..].join("/");
            return if package.is_empty() {
                ".".into()
            } else {
                format!("./{}", package.replace('\\', "/"))
            };
        }
    }
    if parent.is_empty() {
        ".".into()
    } else {
        // Go 包路径恒用 POSIX 分隔符，即使宿主是 Windows。
        format!("./{}", parent.replace('\\', "/"))
    }
}

fn go_anchor_segment(segment: &str) -> String {
    const META: &[char] = &[
        '\\', '^', '$', '.', '|', '?', '*', '+', '(', ')', '[', ']', '{', '}',
    ];
    if segment.chars().any(|c| META.contains(&c)) {
        format!("^\\Q{segment}\\E$")
    } else {
        format!("^{segment}$")
    }
}

/// Hierarchical `-run` / `-test.run` pattern (parity with `goTestRunPattern`).
fn go_test_run_pattern(name: &str) -> String {
    name.split('/')
        .map(go_anchor_segment)
        .collect::<Vec<_>>()
        .join("/")
}

#[async_trait::async_trait]
impl DebugBuildProvider for GoBuildProvider {
    async fn plan_build(
        &self,
        exec: &ExecWorkspace,
        request: &NativeDebugRequest,
    ) -> Result<BuildSpec, AppError> {
        let target_kind = request.target_kind;
        let selector = &request.selector;
        let source_file = &request.source_file;
        let pkg = package_dir(&exec.root, source_file).await;
        let (program, args, artifact_hint) = match target_kind {
            TargetKind::Test => {
                let out = safe_binary_name(selector);
                (
                    "go".into(),
                    vec![
                        "test".into(),
                        "-c".into(),
                        "-o".into(),
                        out.clone(),
                        "-gcflags".into(),
                        "all=-N -l".into(),
                        pkg,
                    ],
                    Some(out),
                )
            }
            TargetKind::Main => {
                let out = safe_binary_name("main");
                (
                    "go".into(),
                    vec![
                        "build".into(),
                        "-o".into(),
                        out.clone(),
                        "-gcflags".into(),
                        "all=-N -l".into(),
                        pkg,
                    ],
                    Some(out),
                )
            }
        };
        Ok(BuildSpec {
            program,
            args,
            cwd: exec.root.clone(),
            artifact_hint,
        })
    }

    async fn resolve_artifact(
        &self,
        exec: &ExecWorkspace,
        _request: &NativeDebugRequest,
        build: &DebugBuildOutput,
        spec: &BuildSpec,
    ) -> Result<ArtifactResolution, AppError> {
        if build.exit_code != 0 {
            return Ok(ArtifactResolution::Missing);
        }
        let Some(hint) = spec.artifact_hint.as_deref() else {
            return Ok(ArtifactResolution::Missing);
        };
        let path = PathBuf::from(hint);
        let program = if path.is_absolute() {
            path.to_string_lossy().into_owned()
        } else {
            Path::new(&exec.root)
                .join(path)
                .to_string_lossy()
                .into_owned()
        };
        Ok(ArtifactResolution::Ready(DebugArtifact {
            program,
            fingerprint: format!("go:{}", hint),
            produced_at_ms: 0,
            adapter: "go".into(),
        }))
    }

    fn launch_config(
        &self,
        request: &NativeDebugRequest,
        artifact: &DebugArtifact,
        workspace_root: &str,
    ) -> LaunchConfig {
        let args = match request.target_kind {
            TargetKind::Test if request.variant.as_deref() == Some("benchmark") => vec![
                "-test.run".into(),
                "^$".into(),
                "-test.bench".into(),
                go_test_run_pattern(&request.selector),
            ],
            TargetKind::Test => vec![go_test_run_pattern(&request.selector)],
            TargetKind::Main => Vec::new(),
        };
        LaunchConfig {
            name: request.label.clone(),
            type_: "go".into(),
            request: "launch".into(),
            program: Some(artifact.program.clone()),
            cwd: Some(workspace_root.into()),
            args,
            mode: Some("exec".into()),
            ..Default::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(kind: TargetKind, selector: &str) -> NativeDebugRequest {
        NativeDebugRequest {
            request_id: "req".into(),
            project_id: "p1".into(),
            worktree_path: None,
            language: crate::dap::attempts::types::DebugLanguage::Go,
            target_kind: kind,
            source_file: "/repo/06_list/LC25ReverseKGroup_test.go".into(),
            selector: selector.into(),
            variant: None,
            enrichment: serde_json::Value::Null,
            origin_source: "06_list/LC25ReverseKGroup_test.go".into(),
            submission_key: "sub".into(),
            label: "Debug test".into(),
        }
    }

    fn exec() -> ExecWorkspace {
        ExecWorkspace {
            target: crate::common::executor::factory::ExecTarget::Local,
            root: "/repo".into(),
        }
    }

    #[tokio::test]
    async fn go_test_plan_builds_explicit_output_and_resolves_absolute_program() {
        let provider = GoBuildProvider;
        let request = request(TargetKind::Test, "TestReverseKGroup/case01");
        let spec = provider.plan_build(&exec(), &request).await.expect("plan");
        assert_eq!(spec.program, "go");
        assert_eq!(spec.args.first().map(String::as_str), Some("test"));
        assert_eq!(spec.args.get(1).map(String::as_str), Some("-c"));
        assert_eq!(spec.args.get(2).map(String::as_str), Some("-o"));
        assert!(spec
            .args
            .get(3)
            .is_some_and(|value| value.starts_with(".neeko/test-bin/TestReverseKGroup_case01-")));
        assert!(spec
            .args
            .ends_with(&["all=-N -l".into(), "./06_list".into()]));
        let output = DebugBuildOutput {
            exit_code: 0,
            stdout: String::new(),
            stderr: String::new(),
        };
        let artifact = provider
            .resolve_artifact(&exec(), &request, &output, &spec)
            .await
            .expect("resolve");
        assert!(matches!(
            artifact,
            ArtifactResolution::Ready(a)
                if a.program.contains(".neeko/test-bin/TestReverseKGroup_case01-")
                    && a.adapter == "go"
        ));
    }

    #[test]
    fn unsafe_names_get_hash_suffix() {
        assert_eq!(safe_binary_name("TestAdd"), ".neeko/test-bin/TestAdd");
        assert_ne!(
            safe_binary_name("TestTable/zero"),
            ".neeko/test-bin/TestTable_zero"
        );
    }
}

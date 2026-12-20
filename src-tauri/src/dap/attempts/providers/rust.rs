//! Rust native debug build provider (parity with `languages/rust/debug.ts`).

use std::path::{Path, PathBuf};

use super::super::types::{DebugArtifact, NativeDebugRequest, TargetKind};
use super::provider::{ArtifactResolution, BuildSpec, DebugBuildProvider};
use crate::dap::project_context::ExecWorkspace;
use crate::dap::types::{DebugBuildOutput, LaunchConfig};
use crate::AppError;

pub struct RustBuildProvider;

/// 从源文件相对路径推导 target flag（与 TS `resolveTestTargetFlag` 同语义）。
fn test_target_flag(source_file: &str, has_lib: bool) -> String {
    let p = source_file.replace('\\', "/");
    if let Some(name) = p.rsplit_once("/tests/").map(|(_, rest)| rest) {
        if let Some(target) = name.strip_suffix(".rs") {
            return format!("--test {target}");
        }
    }
    if let Some(name) = p.rsplit_once("/src/bin/").map(|(_, rest)| rest) {
        let target = name
            .strip_suffix("/main.rs")
            .or_else(|| name.strip_suffix(".rs"));
        if let Some(target) = target {
            return format!("--bin {target}");
        }
    }
    if p.ends_with("/src/main.rs") {
        return String::new();
    }
    if p.contains("/src/") && has_lib {
        return "--lib".into();
    }
    String::new()
}

fn manifest_args(dir: Option<&str>) -> Vec<String> {
    dir.map(|d| vec!["--manifest-path".into(), format!("{d}/Cargo.toml")])
        .unwrap_or_default()
}

/// Build argv derived from a rust-analyzer `experimental/runnables` overlay.
fn overlay_build_args(
    enrichment: &serde_json::Value,
    target_kind: TargetKind,
) -> Option<(String, Vec<String>)> {
    if enrichment.get("kind").and_then(|v| v.as_str()) != Some("cargo") {
        return None;
    }
    let args = enrichment.get("args")?;
    let cargo = args
        .get("overrideCargo")
        .and_then(|v| v.as_str())
        .unwrap_or("cargo")
        .to_string();
    let cargo_args = args.get("cargoArgs")?.as_array()?;
    let mut argv = Vec::with_capacity(cargo_args.len() + 2);
    for value in cargo_args {
        argv.push(value.as_str()?.to_string());
    }
    if argv.is_empty() {
        return None;
    }
    match target_kind {
        TargetKind::Test => argv.push("--no-run".into()),
        TargetKind::Main => {
            if argv.first().map(String::as_str) == Some("run") {
                argv[0] = "build".into();
            }
        }
    }
    argv.push("--message-format=json".into());
    Some((cargo, argv))
}

#[derive(Debug, Clone)]
struct Candidate {
    src_path: String,
    executable: String,
}

fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            while matches!(chars.next(), Some(c) if !c.is_ascii_alphabetic()) {}
            continue;
        }
        if c != '\r' {
            out.push(c);
        }
    }
    out.trim().to_string()
}

fn collect_candidates(output: &str, want_test: bool) -> Vec<Candidate> {
    let mut candidates = Vec::new();
    for line in output.lines() {
        let clean = strip_ansi(line);
        if !clean.starts_with('{') {
            continue;
        }
        let value: serde_json::Value = match serde_json::from_str(&clean) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if value.get("reason").and_then(|v| v.as_str()) != Some("compiler-artifact") {
            continue;
        }
        let is_test = value
            .get("profile")
            .and_then(|p| p.get("test"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if is_test != want_test {
            continue;
        }
        let Some(executable) = value.get("executable").and_then(|v| v.as_str()) else {
            continue;
        };
        if executable.is_empty() {
            continue;
        }
        let src_path = value
            .get("target")
            .and_then(|t| t.get("src_path"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        candidates.push(Candidate {
            src_path,
            executable: executable.to_string(),
        });
    }
    candidates
}

fn pick_binary(candidates: Vec<Candidate>, source_hint: &str) -> ArtifactResolution {
    if candidates.is_empty() {
        return ArtifactResolution::Missing;
    }
    if !source_hint.is_empty() {
        let matched: Vec<&Candidate> = candidates
            .iter()
            .filter(|c| {
                c.src_path == source_hint
                    || (!c.src_path.is_empty() && c.src_path.ends_with(&format!("/{source_hint}")))
                    || source_hint.ends_with(&format!("/{}", c.src_path))
            })
            .collect();
        if matched.len() == 1 {
            return ArtifactResolution::Ready(artifact_of(matched[0]));
        }
        if matched.len() > 1 {
            return ArtifactResolution::Ambiguous {
                candidates: matched.iter().map(|c| c.executable.clone()).collect(),
            };
        }
    }
    if candidates.len() == 1 {
        return ArtifactResolution::Ready(artifact_of(&candidates[0]));
    }
    ArtifactResolution::Ambiguous {
        candidates: candidates.into_iter().map(|c| c.executable).collect(),
    }
}

fn artifact_of(candidate: &Candidate) -> DebugArtifact {
    DebugArtifact {
        program: candidate.executable.clone(),
        fingerprint: format!("rust:{}", candidate.src_path),
        produced_at_ms: 0,
        adapter: "lldb".into(),
    }
}

#[async_trait::async_trait]
impl DebugBuildProvider for RustBuildProvider {
    async fn plan_build(
        &self,
        exec: &ExecWorkspace,
        request: &NativeDebugRequest,
    ) -> Result<BuildSpec, AppError> {
        let target_kind = request.target_kind;
        let selector = &request.selector;
        let source_file = &request.source_file;
        let (program, args) =
            if let Some(argv) = overlay_build_args(&request.enrichment, target_kind) {
                argv
            } else {
                let manifest_dir = find_manifest_dir(&exec.root, source_file).await;
                let mut args = match target_kind {
                    TargetKind::Test => {
                        let flag = test_target_flag(
                            source_file,
                            has_lib(&exec.root, manifest_dir.as_deref()).await,
                        );
                        let mut args = vec!["test".into(), selector.clone(), "--no-run".into()];
                        if !flag.is_empty() {
                            args.extend(flag.split_whitespace().map(str::to_string));
                        }
                        args
                    }
                    TargetKind::Main => vec!["build".into()],
                };
                args.extend(manifest_args(manifest_dir.as_deref()));
                args.push("--message-format=json".into());
                ("cargo".into(), args)
            };
        Ok(BuildSpec {
            program,
            args,
            cwd: exec.root.clone(),
            artifact_hint: None,
        })
    }

    async fn resolve_artifact(
        &self,
        _exec: &ExecWorkspace,
        request: &NativeDebugRequest,
        build: &DebugBuildOutput,
        _spec: &BuildSpec,
    ) -> Result<ArtifactResolution, AppError> {
        if build.exit_code != 0 {
            return Ok(ArtifactResolution::Missing);
        }
        let want_test = request.target_kind == TargetKind::Test;
        Ok(pick_binary(
            collect_candidates(&build.stdout, want_test),
            &request.source_file,
        ))
    }

    fn launch_config(
        &self,
        request: &NativeDebugRequest,
        artifact: &DebugArtifact,
        workspace_root: &str,
    ) -> LaunchConfig {
        let args = if request.target_kind == TargetKind::Test {
            vec![request.selector.clone()]
        } else {
            Vec::new()
        };
        LaunchConfig {
            name: request.label.clone(),
            type_: "lldb".into(),
            request: "launch".into(),
            program: Some(artifact.program.clone()),
            cwd: Some(workspace_root.into()),
            args,
            ..Default::default()
        }
    }
}

async fn path_exists(path: &Path) -> bool {
    tokio::fs::try_exists(path).await.unwrap_or(false)
}

async fn has_lib(root: &str, manifest_dir: Option<&str>) -> bool {
    let base: PathBuf = manifest_dir
        .map(|d| Path::new(root).join(d))
        .unwrap_or_else(|| Path::new(root).into());
    path_exists(&base.join("src/lib.rs")).await
}

async fn find_manifest_dir(root: &str, source_file: &str) -> Option<String> {
    let root_path = Path::new(root);
    let source = Path::new(source_file);
    let relative = source.strip_prefix(root_path).unwrap_or(source);
    let mut dir = relative.parent();
    while let Some(current) = dir {
        let absolute = if current.is_absolute() {
            current.to_path_buf()
        } else {
            root_path.join(current)
        };
        if path_exists(&absolute.join("Cargo.toml")).await {
            let value = current.to_string_lossy().replace('\\', "/");
            return if value.is_empty() || value == "." {
                None
            } else {
                Some(value)
            };
        }
        dir = current.parent();
    }
    if path_exists(&root_path.join("Cargo.toml")).await {
        None
    } else if path_exists(&root_path.join("src-tauri/Cargo.toml")).await {
        Some("src-tauri".into())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_single_test_artifact_from_cargo_json() {
        let output = r#"
{"reason":"compiler-artifact","profile":{"test":true},"executable":"/repo/target/debug/deps/foo-abc","target":{"src_path":"/repo/src/lib.rs"}}
{"reason":"build-finished","success":true}
"#;
        let candidates = collect_candidates(output, true);
        let resolution = pick_binary(candidates, "src/lib.rs");
        assert!(
            matches!(resolution, ArtifactResolution::Ready(a) if a.program.ends_with("foo-abc"))
        );
    }

    #[test]
    fn ambiguous_when_multiple_candidates_match() {
        let output = r#"
{"reason":"compiler-artifact","profile":{"test":true},"executable":"/repo/target/debug/deps/a","target":{"src_path":"/repo/src/lib.rs"}}
{"reason":"compiler-artifact","profile":{"test":true},"executable":"/repo/target/debug/deps/b","target":{"src_path":"/repo/src/lib2.rs"}}
"#;
        let candidates = collect_candidates(output, true);
        assert!(matches!(
            pick_binary(candidates, ""),
            ArtifactResolution::Ambiguous { .. }
        ));
    }

    #[test]
    fn target_flag_matches_test_and_bin_layouts() {
        assert_eq!(test_target_flag("pkg/tests/foo.rs", false), "--test foo");
        assert_eq!(test_target_flag("pkg/src/bin/tool.rs", false), "--bin tool");
        assert_eq!(test_target_flag("pkg/src/lib.rs", true), "--lib");
    }
}

// @vitest-environment node
/**
 * rust 命令构造测试（跑测 / 主入口 / LSP runnable / 产物解析）
 */
import { describe, expect, it } from 'vitest';

import { TestCaseInfo } from '../../../syntax/contract';
import { buildRustMainRunCommand, buildRustRunCommand } from '../commands';
import { type RustOverlay } from '../runnables';

const rustCase: TestCaseInfo = { name: 'parse_simple', line: 1, lang: 'rust' };

// 测试侧只做生产 `planTestRun` / `planMainRun` 的等价两步：解析环境事实 → 调纯构造器。
// rust 命令构造器是**纯函数**（无 IO、无探针），故断言直接调真名，不再包一层。

describe('buildRustRunCommand', () => {
  it('should_build_cargo_test_with_libtest_json_via_posix_env_prefix_for_rust_cases', async () => {
    expect(buildRustRunCommand(rustCase, { manifestDir: null })).toBe(
      "RUSTC_BOOTSTRAP=1 cargo test 'parse_simple' -- -Z unstable-options --format=json --show-output",
    );
  });

  it('should_append_manifest_path_before_harness_separator_for_subdir_cargo_layouts', async () => {
    expect(buildRustRunCommand(rustCase, { manifestDir: 'src-tauri' })).toBe(
      "RUSTC_BOOTSTRAP=1 cargo test 'parse_simple' --manifest-path 'src-tauri/Cargo.toml'" +
        ' -- -Z unstable-options --format=json --show-output',
    );
  });

  it('should_not_append_manifest_args_for_null_hint', async () => {
    expect(buildRustRunCommand(rustCase, { manifestDir: null })).toBe(
      "RUSTC_BOOTSTRAP=1 cargo test 'parse_simple' -- -Z unstable-options --format=json --show-output",
    );
  });

  it('rust 命令可同步构造：无 await、无探针', () => {
    expect(buildRustRunCommand(rustCase, { manifestDir: null })).toBe(
      "RUSTC_BOOTSTRAP=1 cargo test 'parse_simple' -- -Z unstable-options --format=json --show-output",
    );
  });
});

describe('buildRustMainRunCommand', () => {
  it('Rust：cargo run + manifest-path（workspace member）', async () => {
    expect(buildRustMainRunCommand({ manifestDir: 'crates/app' })).toBe(
      "cargo run --manifest-path 'crates/app/Cargo.toml'",
    );
  });

  it('Rust：无 manifest 时 cargo run 裸跑（cwd = run 根）', async () => {
    expect(buildRustMainRunCommand({ manifestDir: null })).toBe('cargo run');
  });
});

describe('tier ① LSP runnable → 命令', () => {
  const specificTest: RustOverlay = {
    label: 'cargo test -p api --bin stock-buddy -- routes::sentiment::tests::test_x --exact',
    kind: 'cargo',
    args: {
      cwd: '/proj/crates/api',
      workspaceRoot: '/proj',
      cargoArgs: ['test', '--package', 'api', '--bin', 'stock-buddy'],
      executableArgs: [
        'routes::sentiment::tests::test_x',
        '--exact',
        '--nocapture',
        '--include-ignored',
      ],
    },
  };
  const mainRun: RustOverlay = {
    label: 'cargo run -p api',
    kind: 'cargo',
    args: {
      cwd: '/proj',
      workspaceRoot: '/proj',
      cargoArgs: ['run', '--package', 'api'],
      executableArgs: [],
    },
  };

  it('测试 Run：用 LS 的 target + 完整测试路径 + --exact，并保留本项目结构化结果流参数', () => {
    const cmd = buildRustRunCommand(rustCase, { manifestDir: null, lsp: specificTest });
    expect(cmd).toBe(
      'RUSTC_BOOTSTRAP=1 cargo test --package api --bin stock-buddy -- ' +
        'routes::sentiment::tests::test_x --exact -Z unstable-options --format=json --show-output',
    );
    // --nocapture 会污染 JSON 行；--include-ignored 改变语义 → 均不采用
    expect(cmd).not.toContain('--nocapture');
    expect(cmd).not.toContain('--include-ignored');
  });

  it('main Run：直接用 LS 的 cargo run 参数（多 bin 工作区不再靠 cargo 报错）', () => {
    expect(buildRustMainRunCommand({ manifestDir: null, lsp: mainRun })).toBe(
      'cargo run --package api',
    );
  });

  it('无 LSP runnable 时保持既有快路径命令（回归）', () => {
    expect(buildRustRunCommand(rustCase, { manifestDir: null })).toContain(
      "RUSTC_BOOTSTRAP=1 cargo test 'parse_simple'",
    );
    expect(buildRustMainRunCommand({ manifestDir: null })).toBe('cargo run');
  });
});

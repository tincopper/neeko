/**
 * Rust run/Debug 命令构造（纯函数；cargo 语义 + rust-analyzer runnable 载荷）。
 *
 * 从 `utils/testCommands.ts` 迁入（方案 B 阶段 2）：命令形态是**该语言的知识**，与
 * `discover.ts`（发现）、`manifest.ts`（清单探测）同住 `languages/rust/`。入参为语言私有
 * 选项（旧共享 `RunContext` 袋已消失）。
 */
import { shellToken, shQuote } from '../../exec/shell';
import type { TestCaseInfo } from '../../syntax/contract';

import type { RustOverlay } from './runnables';

/**
 * Rust run/Debug 命令的入参（语言私有 —— 旧共享 `RunContext` 袋已不存在）。
 *
 * `manifestDir`：清单目录相对项目根（cargo 只向上查清单；根无 `Cargo.toml` 时必须显式
 * `--manifest-path`，否则 exit 101）。`lsp`：tier ① 的 rust-analyzer runnable（有则其
 * target 与过滤参数优先于本模块启发式）。
 */
export interface RustRunOptions {
  manifestDir: string | null;
  lsp?: RustOverlay | null;
}

/** caret 目标类型（与 `runnables/runnable.ts` 的 `RunnableTarget` 同形，避免反向依赖）。 */
export type LspTargetKind = 'test' | 'main';

/** LSP runnable → token 列表（`cargoArgs` 已在载荷内，无需再拼）。 */
function runnableCargoTokens(runnable: RustOverlay): string[] {
  return [runnable.args.overrideCargo || 'cargo', ...(runnable.args.cargoArgs ?? [])];
}

/**
 * LSP runnable → Rust **运行**命令。
 *
 * - `test`：保留本项目的**结构化结果流**参数（`-Z unstable-options --format=json --show-output`
 *   + `RUSTC_BOOTSTRAP=1`），否则 gutter 的 ✓/✗ 回填会失效；同时沿用 LSP 的完整测试路径与
 *   `--exact`（精度来源）。**刻意丢弃** RA 附带的 `--nocapture`（会把测试输出打到 stdout
 *   污染 JSON 行）与 `--include-ignored`（改变「显式忽略的用例是否执行」语义，与快路径不一致）。
 * - `main`：载荷就是 `cargo run --package …`，原样执行。
 */
export function buildRustRunnableRunCommand(runnable: RustOverlay, target: LspTargetKind): string {
  const tokens = runnableCargoTokens(runnable);
  if (target === 'main') return tokens.map(shellToken).join(' ');
  const executableArgs = runnable.args.executableArgs ?? [];
  const testPath = executableArgs.find((a) => !a.startsWith('-'));
  const libtestArgs = [
    ...(testPath ? [testPath] : []),
    ...(executableArgs.includes('--exact') ? ['--exact'] : []),
    '-Z',
    'unstable-options',
    '--format=json',
    '--show-output',
  ];
  return `RUSTC_BOOTSTRAP=1 ${[...tokens, '--', ...libtestArgs].map(shellToken).join(' ')}`;
}

/**
 * 各语言 run 命令（P1 结构化结果流版；**纯函数，无 lang 分支** —— 由注册表按
 * `testCase.lang` 选取）。命令形态：
 * - Rust `RUSTC_BOOTSTRAP=1 cargo test <name>[ --manifest-path …] -- -Z unstable-options
 *   --format=json --show-output`（libtest JSON 行，env 前缀与 Windows 限制见文件头）。
 * - Go `go test -run '^Name$' -json <pkg>`（test2json 行式事件，与 libtest 同族）。
 * - Java JUnit Console Launcher（只传 `-m` 方法选择器；`--class-path` 见 buildJavaClasspath）。
 * - TS `pnpm vitest run <relPath> -t <name>` + default/json 双 reporter。
 *
 * `manifestDir`：清单所在目录相对项目根（cargo 只向上查清单，项目根无
 * `Cargo.toml` 时必须显式 `--manifest-path`，否则 exit 101）。
 * `runRoot`：TS 报告路径的 run 根；为空回退相对路径。
 *
 * 不用 `--exact`：libtest exact 匹配完整测试路径，仅传 fn 名时 `mod tests`
 * 嵌套用例匹配 0 个；子串过滤对根级/嵌套均命中（MVP，模块路径透传待后续）。
 */
export function buildRustRunCommand(testCase: TestCaseInfo, opts: RustRunOptions): string {
  // tier ①：LSP（rust-analyzer `experimental/runnables`）给出的确定性参数 —— 含
  // `--package` / `--bin` 与**完整测试路径 + `--exact`**，无需再猜清单与 target。
  if (opts.lsp) return buildRustRunnableRunCommand(opts.lsp, 'test');
  return (
    `RUSTC_BOOTSTRAP=1 cargo test ${shQuote(testCase.name)}` +
    `${buildManifestArgs(opts.manifestDir)} -- -Z unstable-options --format=json --show-output`
  );
}

/** `--manifest-path '<dir>/Cargo.toml'`（有目录提示时）；否则空串。 */
function buildManifestArgs(manifestDir?: string | null): string {
  if (!manifestDir) return '';
  return ` --manifest-path ${shQuote(`${manifestDir.replace(/[/\\]+$/, '')}/Cargo.toml`)}`;
}

export function buildRustMainRunCommand(opts: RustRunOptions): string {
  // tier ①：LSP 的 `cargo run --package X [--bin Y]` —— 多 bin 工作区不再靠 cargo 报错提示。
  if (opts.lsp) return buildRustRunnableRunCommand(opts.lsp, 'main');
  return `cargo run${buildManifestArgs(opts.manifestDir)}`;
}

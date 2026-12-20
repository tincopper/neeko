/**
 * Go run/Debug 命令构造（纯函数；`go test` / `go build` 语义与 `-run` 层级锚定）。
 *
 * 从 `utils/testCommands.ts` 迁入（方案 B 阶段 2）：包目录由调用方（`./pkg.ts` 经 IO 探测）
 * 传入，命令构造只吃已解析事实（旧共享 `RunContext` 袋已消失）。
 */
import { shQuote } from '../../exec/shell';
import type { TestCaseInfo } from '../../syntax/contract';

/** Go 正则元字符（RE2 语法）—— 段内出现任一即需 `\Q…\E` 原样引用。 */
const GO_PATTERN_META = /[\\^$.|?*+()[\]{}]/;

/** 单个 `-run` 层级段锚定：裸标识符 → `^Name$`；含元字符 → `^\QName\E$`。 */
function anchorGoPatternSegment(segment: string): string {
  return GO_PATTERN_META.test(segment) ? `^\\Q${segment}\\E$` : `^${segment}$`;
}

/**
 * Go `-run` / `-test.run` 的**层级锚定模式**（GoLand 同款 `^\QTestAdd\E$/^\Qsub\E$`）。
 *
 * Go 的 `-run` 语义：先按 `/` 切分层级，再**逐层做正则匹配**（每层独立锚定）。`t.Run`
 * 的子测试名是任意字符串（可含 `.` `+` `|` 等元字符）—— 实测未引用时 `^a+b$` 匹配不到
 * 字面量 `a+b`，故含元字符的段必须 `\Q…\E` 原样引用。顶层用例名是 Go 标识符
 * （`[A-Za-z0-9_]`，无元字符），走 `^Name$`，与既有命令形态**逐字节一致**。
 *
 * Run（`-run`）与 Debug（delve `-test.run`）共用本函数，避免两条链路各自拼装而漂移
 * （同 Rust `languageSyntax` 单一事实源的教训）。已知边界（与 GoLand 同）：名字段若
 * 字面含 `\E` 会提前结束引用（未处理，实际用例名不可能出现）。
 */
export function goTestRunPattern(name: string): string {
  return name.split('/').map(anchorGoPatternSegment).join('/');
}

/** Go：`-run` 锚定 `^Name$`（子串命中会多跑；debug 0 命中则断点永不触发）。 */
export function buildGoRunCommand(testCase: TestCaseInfo, goPkg: string): string {
  const pkg = shQuote(goPkg);
  const runPattern = shQuote(goTestRunPattern(testCase.name));
  // 基准：`-run '^$'` 关掉用例、`-bench` 锚定基准名、`-count=1` **禁缓存** ——
  // 缓存命中时 go 只回包级事件（无 benchmark 输出/`run` 事件），会被「零命中告警」误判。
  if (testCase.variant === 'benchmark') {
    return `go test -run ${shQuote('^$')} -bench ${runPattern} -count=1 -json ${pkg}`;
  }
  return `go test -run ${runPattern} -json ${pkg}`;
}

export function buildGoMainRunCommand(goPkg: string): string {
  return `go run ${shQuote(goPkg || '.')}`;
}

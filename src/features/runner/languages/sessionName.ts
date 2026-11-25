/**
 * 会话显示名的**语言无关原语**（各语言 `names.ts` 共用）。
 *
 * 为什么要一个共享原语层：`<动词> main: <作用域>` 这条形态与语言无关（Go 的包目录、
 * Rust 的 crate、Java 的 FQCN 都只是「作用域」），但它的**退化规则**（作用域缺失时
 * 不留 `: ` 尾巴、不重复 `main`）一旦各语言各写一份，就会在「根包」「名为 main 的
 * 二进制」这类边界上分叉 —— 表现为同一目标在 Run 与 Debug 两个面板里名字不同。
 *
 * 判据：**形态与退化规则只有一份**（本模块），语言只负责「作用域怎么算」。
 * 用例名因为连接符不同（`.` / `::` / `#`）而留在各语言 `names.ts`。
 */
import type { SessionVerb } from './contract';

/**
 * 路径最后一段（兼容 POSIX / Windows 分隔符）；空路径 → `undefined`。
 *
 * 作用域派生（Rust crate 目录、Go 包目录）共用 —— 这是**唯一**的分隔符处理点，
 * 不要在消费侧再写一次 `split(/[/\\]/)`（红线 10 的跨平台判据）。
 */
export function pathSegment(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  const segment = path.split(/[/\\]/).filter(Boolean).pop();
  return segment && segment !== '.' ? segment : undefined;
}

/**
 * main 会话名：`<动词> main: <作用域>`；无作用域 → `<动词> main`。
 *
 * 两种「不提供区分信息」的作用域按缺失处理：
 * - `.`（Go 根包的 `goPkgDir` 产物）：`Run main: .` 只是把当前目录重复一遍；
 * - `main`：入口名本身就是 main，`Run main: main` 是同义反复。
 *
 * 判据：作用域存在的意义是**区分同名目标**；区分不了就别显示。
 */
export function mainSessionLabel(verb: SessionVerb, scope?: string | null): string {
  const trimmed = scope?.trim();
  if (!trimmed || trimmed === '.' || trimmed === 'main') return `${verb} main`;
  return `${verb} main: ${trimmed}`;
}

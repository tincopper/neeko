import { jdtIdentityOfJdkCachePath } from './jdk';
import { fileRefFromTabPath, tabIdentityOf } from './lsp';
import type { FileRef } from './types';

/**
 * **源码身份的唯一边界**：把任意「源引用」归一到规范 tab 身份。
 *
 * 同一份源码只允许有一种身份 —— tab、断点 key、黄线、导航历史全部以它为准，
 * 因此不在消费侧做别名匹配（那只是把重复身份藏起来，断点仍会两套 key）。
 *
 * 归一规则：
 * - JDK 解压缓存路径（`…/java-src-cache/jdk-src-<ver>/<module>/<pkg>/<Name>.java`）
 *   → `jdt:/<module>/<pkg>/<Name>.java`：与「Cmd+Click 打开的 jdt 虚拟页」同一身份
 *   （两者是同一份 src.zip 源码的两种表示）；
 * - jdt 展示路径 → 原样（`tabIdentityOf` 幂等）；
 * - 其余 → canonical 绝对路径。
 *
 * 身份与**下发形态**分离：断点下发时由 Rust 在 DAP 边界把 `jdt:/…` 翻译成真实文件路径
 * （缓存命中则复用，缺失则从 `src.zip` / `-sources.jar` 落盘，见
 * `src-tauri/src/dap/adapter/java/source_path.rs`）。因此身份只有一种，而下发形态由后端负责 ——
 * 不需要、也不允许为「让适配器看得懂」而新增第二种身份。
 *
 * **限制（刻意保留，非疏漏）**：这里选择的是「**表示形式**」中最通用的一种做规范
 * 身份，而不是「它代表的东西」（`java.io.PrintStream` 这个类）。理论最优是后者 ——
 * 内容由「谁持有这份源码」按表示提供、完全不需要解析任何路径布局。之所以没做：
 * DAP 的 `Source` 只有 `path`，没有类名字段（我们的 host 能算出 FQN，但塞不进
 * java-debug 的 `Source` 结构）。要升级需新增 host↔Rust 协议面，收益/代价不划算。
 * 因此当前是**当前协议约束下的最优**；若将来协议能带类名，本函数应随之收敛为
 * 「类身份」。
 *
 * **禁止对 jdt 形态调用 `canonicalFsPath`**：`jdt:/…` 不以 `/` 开头，会被当相对
 * 路径拼上项目根，得到 `<root>/jdt:/…` 这种不存在的路径，破坏「同一份源码一种身份」
 * 的不变式（tab 会分裂成两个、断点 key 也会两套）。
 *
 * 注：无模块段的 src.zip（JDK ≤ 8）与依赖 jar 的 `-sources.jar` 解压产物没有
 * 等价的 jdt 身份，退化为 canonical 路径身份 —— 只是不复用，不影响正确性。
 */
export function sourceIdentityOf(projectRoot: string, p: string): string {
  const jdtIdentity = jdtIdentityOfJdkCachePath(p);
  if (jdtIdentity) return jdtIdentity;
  return tabIdentityOf(fileRefFromTabPath(projectRoot, p));
}

/** jdt 类文件判定。 */
export function isJdtRef(ref: FileRef): boolean {
  return ref.kind === 'jdt';
}

/**
 * 两个**源身份字符串**是否指向同一文件？—— 两侧都必须是**规范身份**（无 root 归一）。
 *
 * 用于「两侧都已是规范身份」的消费侧（DAP 停点位置 vs tab 身份）。
 * 任一侧可能是**项目相对形态**时用 `sameFileAt`：没有 root 就无法把相对形态归一，
 * 那条边界不能靠猜（`/repo/a.go` 与 `a.go` 的混比属边界解析）。
 */
export function sameIdentity(a: string, b: string): boolean {
  return sameFileAt('', a, b);
}

/**
 * 同一文件判定（**允许任一侧是项目相对形态**）：两侧都按 `projectRoot` 归一后比较。
 *
 * 与 `sameIdentity` 是**同一实现的两个入口**，差别只在**前置条件**：
 * - 已知两侧都是规范身份 → `sameIdentity`（不引入 root，语义更窄更明确）；
 * - 可能含项目相对形态（历史 / 会话恢复的 tab）→ 本函数。
 *
 * 两者都是「形态归一 + `sameFile`」，不做 basename / 后缀等别名猜测。
 */
export function sameFileAt(projectRoot: string, a: string, b: string): boolean {
  if (!a || !b) return false;
  return sameFile(fileRefFromTabPath(projectRoot, a), fileRefFromTabPath(projectRoot, b));
}

/**
 * 路径列表里是否有**指向同一文件**的条目？—— `file-changed` 事件的消费侧唯一判定入口。
 *
 * 为什么必须共用：Rust watcher 发出的事件路径是**项目相对**（`strip_prefix` 失败时回退**绝对**），
 * 而消费侧的 `filePath` 通常是规范绝对。三个消费方（tab 刷新 / HTML 预览 / 浏览器面板）
 * 曾各写一套判定（字符串等值、后缀拼接、剥根转相对），其中两套会漏配 —— 后果是
 * 「不刷新、显示过期内容」。此处把「相对/绝对/斜杠形态」双向归一交给身份所有者，
 * 消费侧只调用本函数。
 *
 * @param root 项目根（事件相对路径的基准）
 * @param paths 事件给出的变更路径列表（相对或绝对）
 * @param filePath 待判定的文件路径（相对或绝对）
 */
export function pathsContainFile(
  root: string,
  paths: readonly string[],
  filePath: string,
): boolean {
  const target = fileRefFromTabPath(root, filePath);
  return paths.some((p) => sameFile(fileRefFromTabPath(root, p), target));
}

/**
 * 身份相等：fs/fs 比 path；jdt/jdt 比 module+classPath+fileName；跨 kind 恒 false。
 * 相对/绝对 fs 路径、jdt uri 与展示路径在此收敛为同一身份。
 */
export function sameFile(a: FileRef, b: FileRef): boolean {
  if (a.kind === 'fs' && b.kind === 'fs') return a.path === b.path;
  if (a.kind === 'jdt' && b.kind === 'jdt') {
    return a.module === b.module && a.classPath === b.classPath && a.fileName === b.fileName;
  }
  // 虚拟源码比较 (reference, name) 元组：name 的归一已在解析/构造边界完成，
  // 故这里不再做文本归一（两种写法收敛到同一身份是在边界发生的事）。
  if (a.kind === 'virtual' && b.kind === 'virtual') {
    return a.reference === b.reference && a.name === b.name;
  }
  return false;
}

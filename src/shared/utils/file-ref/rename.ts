import { fileRefFromTabPath } from './lsp';
import { canonicalFsPath, isAbsoluteUnified, relativeToRoot, unifySlashes } from './paths';

/**
 * 一次文件 / 目录 Rename 的**资源地址迁移计划**。
 *
 * Rename 是**资源地址**迁移，不是 tab 实例迁移（见 `design.md` §1）：
 * `oldPath → newPath` 只改写受影响的 FileRef，tab 实例 id 与布局引用不变。
 *
 * 路径可给 workspace 相对或 canonical 绝对形态 —— 两侧都按 `root` 归一后
 * 再做段边界判定（相对/绝对混用是合法输入，不是错误）。
 */
export interface FileRenamePlan {
  /** 迁移的基准根（workspace root）：相对形态的拼根基准。 */
  root: string;
  /** 旧路径（workspace 相对或 canonical 绝对）。 */
  oldPath: string;
  /** 新路径（同上形态）。 */
  newPath: string;
  /** `true` = 目录 Rename（连同全部后代）；`false` = 单文件（只命中精确路径）。 */
  recursive: boolean;
}

/**
 * 把 `filePath` 按 Rename 计划改写为新地址；不受影响 / 非文件系统资源返回 `null`。
 *
 * 这是**文件树 Rename / Save As 身份迁移的唯一路径重写规则**：消费方（store 迁移动作）
 * 只拿 `FileRenamePlan` 查询，不得自造字符串归一（红线 12）。
 *
 * 语义：
 * - 只作用于 **fs FileRef**：`jdt:` / `dap-source:` 是虚拟身份，不在文件系统里，返回 `null`；
 * - 目录匹配按**路径段边界**（`/src/a` 不命中 `/src/abc`）—— 裸 `startsWith` 会把
 *   兄弟目录的 tab 一起搬走；
 * - `recursive: false` 只命中精确路径（目录自身仍是精确命中）；
 * - **形态保持**：相对进相对出、绝对进绝对出（输出恒为 canonical 正斜杠形态）；
 * - **空地址**（`filePath === ''`，untitled tab 尚无资源地址）只在 `oldPath` 也为空的
 *   「首次赋址」计划下命中，输出 canonical 绝对形态；其余计划一律返回 `null`
 *   （否则任何目录 Rename 都会把所有未命名 tab 一起搬走）。多条 untitled tab 的空地址
 *   彼此不可区分，所以 store 侧再由 `assignTabId` 点名目标（本函数只负责路径形态）。
 *
 * 目录递归时取「段边界之后」的相对后缀拼到新路径上，因此 `/src/old/deep/x.ts`
 * 在 `/src/old → /src/new` 下得到 `/src/new/deep/x.ts`。
 */
export function rewriteFilePath(plan: FileRenamePlan, filePath: string): string | null {
  // 空地址不是任何文件的路径：只有「空 → 新地址」（untitled 首次赋址，Save As 用）
  // 才命中。带旧路径的 Rename 计划对空地址无意义，必须返回 null。
  if (!filePath && plan.oldPath) return null;
  const target = fileRefFromTabPath(plan.root, filePath);
  if (target.kind !== 'fs') return null;
  const oldCanonical = canonicalFsPath(plan.root, plan.oldPath);
  if (!oldCanonical) return null;
  const current = target.path;
  const nextRoot = canonicalFsPath(plan.root, plan.newPath);
  let next: string;
  if (current === oldCanonical) {
    next = nextRoot;
  } else if (!plan.recursive) {
    return null;
  } else {
    // 段边界：oldCanonical 可能是文件系统根 `/`（唯一带尾斜杠的 canonical 形态）。
    const prefix = oldCanonical.endsWith('/') ? oldCanonical : `${oldCanonical}/`;
    if (!current.startsWith(prefix)) return null;
    const suffix = current.slice(prefix.length);
    next = suffix ? `${nextRoot}/${suffix}` : nextRoot;
  }
  // 形态保持：绝对进绝对出、相对进相对出。空地址没有形态可保持（它从未是路径）——
  // 首次赋址的调用方（Save As）传的是 canonical 新路径，输出跟随它。
  const inputAbsolute = filePath
    ? isAbsoluteUnified(unifySlashes(filePath))
    : isAbsoluteUnified(nextRoot);
  return inputAbsolute ? next : relativeToRoot(plan.root, next);
}

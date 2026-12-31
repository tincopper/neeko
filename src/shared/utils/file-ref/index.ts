/**
 * 文件身份的唯一所有权模块 —— 边界解析 → canonical 表示 → 身份比较。
 *
 * 所有「是不是同一个文件」的判定只允许在 `FileRef` 形态上进行（`sameFile`）；
 * 调用方不得自行发明字符串归一（正则/startsWith 拼 root 等）。本模块的形态换算边界：
 * - `canonicalFsPath`：tab/项目相对路径 → canonical fs path（lexical only）；
 * - `relativeToRoot`：canonical fs path → root 下相对路径（展示用，非身份比较）；
 * - `fileRefFromLspUri`：LSP uri（file:// / jdt://）→ FileRef；
 * - `fileRefFromTabPath`：tab 身份串 → FileRef（含 `jdt:/`、`dap-source:/` 两种合成身份）；
 * - `virtualSourceIdentity`：适配器虚拟源码的**唯一构造点**（`dap-source:/<ref>/<name>`）。
 *
 * **值域必须等于真实身份种类集合**（切片 3 / R10）：身份函数要**全且幂等**
 * （`id(id(x)) === id(x)`）。任何一种身份只要缺席文法，就会被当成相对路径拼上项目根，
 * 产出伪路径 —— 那正是「同一份源码两种表示」的入口（见 `DAP_SOURCE_PREFIX` 的注释）。
 *
 * `..` 不在词法层解析（lexical only）——后端读取前的 canonicalize 是安全兜底。
 * jdt 文法解析是本模块唯一正则（`file://` 交给浏览器原生 `new URL`；`dap-source:` 走
 * 逐字符解析，不引入第二个正则）。
 * 零依赖：不 import store / api / 任何项目模块，纯函数。
 */

export type { CanonicalPath, FileRef } from './types';
export { parseVirtualSourceIdentity, virtualSourceIdentity } from './virtual';
export { canonicalFsPath, fileUriOfPath, relativeToRoot, relativeToRootOrNull } from './paths';
export { fileRefFromLspUri, fileRefFromTabPath, lspUriOf, tabIdentityOf } from './lsp';
export {
  isJdtRef,
  pathsContainFile,
  sameFile,
  sameFileAt,
  sameIdentity,
  sourceIdentityOf,
} from './identity';
export { rewriteFilePath } from './rename';
export type { FileRenamePlan } from './rename';

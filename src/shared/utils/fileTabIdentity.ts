/**
 * file tab 的**实例身份**与按文件资源查找 —— tab 域与 FileRef 身份域的交界。
 *
 * # 为什么 tab id 与文件路径必须分开
 *
 * 历史实现用 `getTabId(tabKey, filePath)`（`${tabKey}:${filePath}`）同时承担两件事：
 * tab **实例身份**与文件**资源身份**。于是「文件改名」被实现成「tab id 改名」——
 * 而 `tab.id` 是布局引用、React key、视图快照与编辑器回写登记键：
 *
 * - 布局的 `tabIds` 必须跟着重写（多一份要维护的映射）；
 * - `FileViewer` 用 `tab.id` 当 React key ⇒ 改名即卸载重挂非受控 CodeMirror，
 *   未保存文本、选区、滚动全部丢失；
 * - 视图快照按 `(tabKey, tabId, variant)` 缓存 ⇒ 改名即换槽。
 *
 * 本模块把两个身份拆开：**tab id 是 opaque 的稳定实例身份**（创建后不变），
 * 文件资源身份是 `(WorkspaceSession, FileRef)`（见 `fileRef.ts`）。文件 Rename 只迁移
 * 资源地址，tab id 与布局引用不动。
 *
 * 因此所有「打开文件」入口必须先经 {@link findFileTabByPath} 去重，再用命中的
 * `tab.id` 激活 —— 不得再按路径编码猜 tab id（那会造出第二套同文件判定）。
 *
 * 零依赖：只 import 身份所有者 `fileRef`，不引 store / api / 组件。
 */
import { fileRefFromTabPath, sameFile } from './fileRef';

/** file tab id 前缀（与其它 tab 种类可区分；id 其余部分不含路径信息）。 */
const FILE_TAB_ID_PREFIX = 'file-tab:';

/**
 * file tab 的最小结构形状（比 `Tab` 窄）：只声明身份查找需要的字段。
 * 消费方传 `Tab[]` 即可 —— 文件分支的 `filePath` 比这里更具体。
 */
export interface FileTabPathLike {
  id: string;
  data: { kind: string; filePath?: string };
}

/**
 * 铸造一个**稳定的** file tab 实例 id（opaque，不含路径）。
 *
 * 与 `tabIdentity.ts` 的 `generateTabId()` 同属「唯一铸造点」家族，差别只在种类前缀：
 * 文件 tab 的 id 曾经编码路径，改名就必须换 id；opaque 化后 Rename 不再触碰它。
 */
export function createFileTabId(): string {
  return `${FILE_TAB_ID_PREFIX}${crypto.randomUUID()}`;
}

/**
 * 在 `tabs` 中按**文件资源身份**查找已打开的 file tab；未命中返回 `undefined`。
 *
 * 判定走 `FileRef` + `sameFile`（相对/绝对/反斜杠/尾斜杠形态收敛），**不做**字符串等值
 * 或 `endsWith` 别名匹配 —— 那是「同一份文件两种身份」的入口（红线 12）。
 *
 * @param tabs 待查找的 tab 列表（通常是某个 workspace 的 tab 注册表）
 * @param workspaceRoot 路径归一的基准根（workspace root）
 * @param filePath 目标文件路径（相对或绝对；空串视为「没有资源」）
 */
export function findFileTabByPath<T extends FileTabPathLike>(
  tabs: readonly T[],
  workspaceRoot: string,
  filePath: string,
): T | undefined {
  if (!filePath) return undefined;
  const target = fileRefFromTabPath(workspaceRoot, filePath);
  for (const tab of tabs) {
    if (tab.data.kind !== 'file') continue;
    const tabPath = tab.data.filePath;
    if (!tabPath) continue;
    if (sameFile(fileRefFromTabPath(workspaceRoot, tabPath), target)) return tab;
  }
  return undefined;
}

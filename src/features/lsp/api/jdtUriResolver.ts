/**
 * 从 jdtls `workspace/symbol` 响应中为一份 JDK 源码文件解析**权威**的原始 `jdt://` URI。
 *
 * 为什么需要：External Libraries 的 JDK `src.zip` 叶子被物化成缓存文件后，tab 只有
 * `jdt:/...` 展示身份，没有 jdtls 模型里的原始 URI（`jdt://...?<handle>`）。后者是
 * 定义跳转 / 引用 / 当前文件符号等所有 LSP 请求的凭据；没有它就必须让该 tab 保持
 * 只读、跳过 LSP 请求，**不得**从展示路径或缓存路径猜造 URI。
 *
 * 匹配判据是 FileRef 身份（红线 12），不是文件名或路径字符串：
 * - 目标 ref 由 `sourceIdentityOf` 归一（JDK 缓存路径 → `jdt:/<module>/<pkg>/<Name>.java`）；
 * - 候选 ref 由 `fileRefFromLspUri` 解析；
 * - 只有 `sameFile` 精确命中、且**唯一**的 URI 才被接受（多义 = 拒绝，避免跳到同名类）。
 *
 * 为什么在 `api/`：本模块组合 `lspWorkspaceSymbols` 薄封装与纯 FileRef 判定，是**跨
 * feature 消费**（文件树打开 JDK 叶子）的领域解析器。Import/Export Firewall 只放行
 * `index/store/types/api`，而门面契约规定函数式工具不经门面，故落 `api/`。
 */
import {
  fileRefFromLspUri,
  fileRefFromTabPath,
  sameFile,
  sourceIdentityOf,
} from '@/shared/utils/fileRef';

import { lspWorkspaceSymbols } from './lspApi';

/** 从 `String.java` 提取查询名 `String`；无扩展名或异常形态返回 null。 */
function queryNameOf(fileName: string): string | null {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : null;
}

export async function resolveJdtUriForSource(opts: {
  projectPath: string;
  languageId: string;
  /** 物化后的源码路径（JDK 缓存布局或依赖源码缓存布局）。 */
  sourcePath: string;
}): Promise<string | null> {
  const { projectPath, languageId, sourcePath } = opts;
  if (!projectPath || !languageId || !sourcePath) return null;

  const identity = sourceIdentityOf(projectPath, sourcePath);
  const targetRef = fileRefFromTabPath(projectPath, identity);
  // 非 JDK（如 Maven）源码缓存没有 jdt 身份：保持只读查看页，不解析 URI。
  if (targetRef.kind !== 'jdt') return null;

  const query = queryNameOf(targetRef.fileName);
  if (!query) return null;

  // 查询失败不阻塞打开：源码仍可只读查看，只是暂不具备 LSP 语义导航。
  const result = await lspWorkspaceSymbols(projectPath, languageId, query).catch(() => null);
  if (!result) return null;

  const matches = new Set<string>();
  for (const symbol of result.symbols) {
    const candidate = fileRefFromLspUri(symbol.uri);
    if (candidate && sameFile(candidate, targetRef)) matches.add(symbol.uri);
  }
  // 唯一精确匹配才可作为文档 URI；零/多义（同名类在不同包）一律拒绝。
  if (matches.size !== 1) return null;
  return [...matches][0];
}

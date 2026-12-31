import { parseJdtClassPath, tabIdentityOf } from './lsp';
import { unifySlashes } from './paths';

/**
 * JDK 源码解压缓存标记（host `ClasspathSources` 产出：
 * `…/java-src-cache/jdk-src-<ver>/<module>/<pkg 段…>/<Name>.java`）。
 *
 * 这是**跨语言契约**：host 刻意保留模块段就是为让前端能还原 jdt 身份。两侧各有
 * 测试锁定（host `SimpleSourceLookUpProviderTest` / 本模块 `fileRef.test.ts`）。
 */
const JDK_CACHE_MARKER = '/java-src-cache/jdk-src-';

/**
 * JDK 源码解压缓存路径 → jdt 身份；非 JDK 缓存路径返回 null。
 *
 * 实现细节，只服务 {@link sourceIdentityOf}：缓存布局解析不对外暴露，避免调用方
 * 各自反解 host 布局（那会把「布局知识」散布到多个 feature）。
 */
export function jdtIdentityOfJdkCachePath(p: string): string | null {
  const norm = unifySlashes(p);
  const marker = norm.indexOf(JDK_CACHE_MARKER);
  if (marker < 0) return null;
  const afterMarker = norm.slice(marker + JDK_CACHE_MARKER.length);
  const versionEnd = afterMarker.indexOf('/');
  if (versionEnd < 0) return null;
  const jdt = parseJdtClassPath(afterMarker.slice(versionEnd + 1));
  return jdt ? tabIdentityOf({ kind: 'jdt', ...jdt }) : null;
}

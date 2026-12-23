/**
 * LSP 文档 URI 三态解析（纯函数，`useLspClient` / `useLspNavigation` / link probe 共用）：
 * 原始虚拟 URI 优先；`jdt:/...` 展示身份无原始 URI 时返回 null（不得拼 `file://`）；
 * 其余普通路径转 `file://`。判据单点，避免伪 client / 伪 didOpen / 伪 link probe。
 */
import { toFileUri } from '@/features/lsp/api/languageMap';
import { isJdtDisplayPath } from '@/shared/utils/jdt';

export interface LspDocumentUriInput {
  projectPath: string | null;
  filePath: string;
  /** 已解析好的原始虚拟文档 URI（`virtualUri` 或 `content.path` 兜底）。 */
  virtualUri?: string;
}

/** 返回 LSP 文档 URI；无有效 URI 返回 `null`（调用方跳过该文件的 LSP 功能）。 */
export function resolveLspDocumentUri({
  projectPath,
  filePath,
  virtualUri,
}: LspDocumentUriInput): string | null {
  if (virtualUri) return virtualUri;
  // 展示身份（`jdt:/...`）不是 jdtls 文档地址：没有原始 URI 就没有 LSP 文档。
  if (isJdtDisplayPath(filePath)) return null;
  if (!projectPath) return null;
  return toFileUri(projectPath, filePath);
}

/**
 * LSP `Location` / `LocationLink` → 统一 `LspLocation` 的**唯一解析点**。
 *
 * 为什么单独一层：同一条归一逻辑有三类消费者 —— 跳转（`useLspDefinition`）、
 * 层级关系（`hierarchy/relations`，接口↔实现）、以及将来的导航历史 / 引用面板。
 * 各写一份的后果不是「多几行」，而是**对 LocationLink 的取舍不一致**：
 * 有的取 `targetSelectionRange`（符号名，适合跳转定位），有的取 `targetRange`
 * （整段定义，适合预览）—— 同一服务器响应在两个入口表现不同，排查时极难归因。
 *
 * 两种形态（LSP 3.17）：
 * - `Location`：`{ uri, range }`
 * - `LocationLink`（rust-analyzer / gopls 在 `linkSupport` 下返回）：
 *   `{ targetUri, targetRange, targetSelectionRange?, originSelectionRange? }`
 *
 * 取值规则：**优先 `targetSelectionRange`**（符号名本身）。跳转落点应对准标识符，
 * 而不是整段 `fn` 定义 —— 这也是 `@codemirror/lsp-client` 与 VS Code 的行为。
 * 服务端未给 selection 时回落到 `targetRange`。
 */
import type { LspLocation, LspRange } from '../types';

/**
 * 单个条目 → `LspLocation`；不可解析（非对象 / 缺 uri / 缺 range）→ `null`。
 *
 * 不校验 `range` 的字段形状（只要求存在）：服务器已按 `range` 契约返回，过度校验会把
 * 个别服务器的合法扩展字段判死；坐标越界由消费侧（`lspPositionToOffset`）夹紧。
 */
export function toLspLocation(raw: unknown): LspLocation | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  // LocationLink：目标 uri 是 targetUri（与 Location 的 uri 互斥）
  if (typeof obj.targetUri === 'string') {
    const range = (obj.targetSelectionRange || obj.targetRange) as LspRange | undefined;
    if (!range) return null;
    return { uri: obj.targetUri, range };
  }

  // Location
  if (typeof obj.uri === 'string' && obj.range) {
    return { uri: obj.uri, range: obj.range as LspRange };
  }
  return null;
}

/**
 * 全部条目 → `LspLocation[]`（保序、跳过畸形项）。
 *
 * 单对象与 `null` 也接受（规范允许单值，rust-analyzer 对单个目标就返回对象）。
 * 层级关系（一接口多实现）与引用列表都消费它 —— 需要「全部」而非「第一个」。
 */
export function toLspLocations(raw: unknown): LspLocation[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => toLspLocation(item)).filter((loc): loc is LspLocation => loc !== null);
  }
  const single = toLspLocation(raw);
  return single ? [single] : [];
}

/**
 * 第一个可解析位置 —— 跳转语义（单目标）用。
 *
 * 与 `toLspLocations(raw)[0]` 等价，但短路：数组很长时不必解析完所有条目。
 */
export function firstLspLocation(raw: unknown): LspLocation | null {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const loc = toLspLocation(item);
      if (loc) return loc;
    }
    return null;
  }
  return toLspLocation(raw);
}

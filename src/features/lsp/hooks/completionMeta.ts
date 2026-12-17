/**
 * 补全列表项的元数据推导（`KIND_TO_TYPE` + `listItemMeta`）—— 纯字符串逻辑，
 * 独立成模块：`completionRenderer` 已触达组件规模基线（503 行 ratchet，只许缩小），
 * 且响应循环（打字路径）只该用这里的不建 DOM 版本。
 */
/** LSP CompletionItemKind → CM6 icon type mapping (mirrors @codemirror/lsp-client). */
const KIND_TO_TYPE: Record<number, string> = {
  1: 'text',
  2: 'method',
  3: 'function',
  4: 'class',
  5: 'property',
  6: 'variable',
  7: 'class',
  8: 'interface',
  9: 'namespace',
  10: 'property',
  11: 'keyword',
  12: 'constant',
  13: 'constant',
  14: 'keyword',
  16: 'constant',
  20: 'constant',
  21: 'constant',
  22: 'class',
  25: 'type',
};

export interface CompletionListMeta {
  type: string;
  detail: string;
}

/**
 * 列表项元数据（type + 清洗后的 detail）：**纯字符串推导，不创建 DOM**。
 *
 * 响应循环逐候选项调用（打字路径）必须用它 —— `buildListItem` 返回的 `moduleNode`
 * 在响应循环里从没被消费（调用方只取 type/detail），逐项 `document.createElement`
 * 是白付的每键成本；真正的节点由 `addToOptions.render`（`buildModuleNodeFromCompletion`）
 * 只为可见行懒构建。
 */
export function listItemMeta(item: {
  kind?: number | null;
  type?: string | null;
  detail?: string | null;
}): CompletionListMeta {
  // Prefer the type already mapped by `@codemirror/lsp-client` — the option
  // object it hands us carries `type: item.kind && kindToType[item.kind]`,
  // NOT the raw LSP `kind`. Resolving from `kind` alone would yield
  // `undefined` → fall back to `property`, rendering the same "v" icon for
  // every entry (functions and methods included). `kind` remains as a
  // fallback for kinds lsp-client's table doesn't cover (16/20/21/22/25).
  const type =
    item.type || (item.kind != null ? (KIND_TO_TYPE[item.kind] ?? 'property') : 'property');

  // Clean detail: strip leading "func(" prefix so it reads like a signature.
  let detail = item.detail ?? '';
  detail = detail.replace(/^func\(/, '(').trim();

  return { type, detail };
}

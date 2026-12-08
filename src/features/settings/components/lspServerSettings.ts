/**
 * LSP 服务器设置的**数据表**（UI 控件 ↔ 服务器设置路径）。
 *
 * ## 为什么是数据而不是组件里的分支
 *
 * 一个开关涉及三处知识：面板上的文案、它在 `lsp.serverSettings` 里的落点、以及
 * 推给服务器时用的设置路径。把它们写进组件就意味着「加第二个语言的开关 = 改组件」，
 * 而那正是红线 15 管的事（语言差异落数据，不落分支）。
 *
 * 本表是**唯一**的映射源：面板按它渲染，写配置按它定位，推送按它构造载荷。
 *
 * ## 为什么不放进 `shared/`
 *
 * 它只被设置面板消费（单一消费点），放进 `shared/` 会让「共享」变成「谁都能改」。
 * 需要第二个消费方时再上移。
 */

/** 一条服务器设置开关的声明。 */
export interface LspServerSettingSpec {
  /** 稳定标识（测试与日志引用用，不是用户可见文案）。 */
  id: string;
  /** 归属语言（= `serverSettings` 的第一层键）。 */
  languageId: string;
  /**
   * 在 `serverSettings[languageId]` 下的点分路径。
   *
   * 必须与服务器**真实**的设置键一致（如 jdtls 的
   * `java.references.includeDecompiledSources` 去掉语言根后是
   * `references.includeDecompiledSources`）。
   */
  path: readonly string[];
  /** 面板标题。 */
  label: string;
  /** 面板说明（含代价与默认值理由）。 */
  description: string;
  /**
   * 未配置时的显示值。**必须与插件默认同值** —— 否则面板显示「开」而服务器实际
   * 是「关」，用户会以为自己改过。
   */
  defaultValue: boolean;
}

/**
 * 已声明的服务器设置开关。
 *
 * 新增一项 = 新增一条数据（不改面板代码）。
 */
export const LSP_SERVER_SETTING_SPECS: readonly LspServerSettingSpec[] = [
  {
    id: 'java.references.includeDecompiledSources',
    languageId: 'java',
    path: ['references', 'includeDecompiledSources'],
    label: 'Search references in decompiled sources (Java)',
    description:
      'Off by default: jdtls drops the error from its AST lookup on this path and then ' +
      'dereferences a null root, which fails the whole Find References request. Turning it ' +
      'on may list matches inside jdt:// virtual documents, at the cost of that crash.',
    defaultValue: false,
  },
];

/** `serverSettings` 的线上形状：语言 → 自由形状的设置子树。 */
export type LspServerSettings = Record<string, unknown>;

/** 按点分路径读一个布尔值；缺失或类型不符 ⇒ 该 spec 的默认值。 */
export function readSpecValue(
  serverSettings: LspServerSettings | undefined,
  spec: LspServerSettingSpec,
): boolean {
  let cursor: unknown = serverSettings?.[spec.languageId];
  for (const segment of spec.path) {
    if (!cursor || typeof cursor !== 'object') return spec.defaultValue;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return typeof cursor === 'boolean' ? cursor : spec.defaultValue;
}

/**
 * 按点分路径写一个值，返回**新的** `serverSettings`（不就地修改入参）。
 *
 * 返回新对象而非就地改：调用方拿它拼下一份 `AppConfig` 交给持久化，就地改会让
 * 「旧 config 快照」与「新 config」共享同一棵子树（React 的引用比较随之失真）。
 */
export function writeSpecValue(
  serverSettings: LspServerSettings | undefined,
  spec: LspServerSettingSpec,
  value: boolean,
): LspServerSettings {
  const root: Record<string, unknown> = { ...(serverSettings ?? {}) };
  const existing = root[spec.languageId];
  const languageRoot: Record<string, unknown> =
    existing && typeof existing === 'object' ? { ...(existing as Record<string, unknown>) } : {};
  root[spec.languageId] = languageRoot;

  let cursor: Record<string, unknown> = languageRoot;
  for (const segment of spec.path.slice(0, -1)) {
    const next = cursor[segment];
    const child: Record<string, unknown> =
      next && typeof next === 'object' ? { ...(next as Record<string, unknown>) } : {};
    cursor[segment] = child;
    cursor = child;
  }
  const leaf = spec.path[spec.path.length - 1];
  if (leaf) cursor[leaf] = value;
  return root;
}

/**
 * 构造推给后端的变更载荷：`{ <languageId>: <设置子树> }`。
 *
 * 与 `writeSpecValue` 共用同一条路径，因此「写进 config 的落点」与「推给服务器的
 * 路径」不可能分叉 —— 历史上两者各写一套键，用户的改动永远到不了服务器。
 */
export function specChangePayload(
  spec: LspServerSettingSpec,
  value: boolean,
): Record<string, unknown> {
  const written = writeSpecValue({}, spec, value);
  return { [spec.languageId]: written[spec.languageId] };
}

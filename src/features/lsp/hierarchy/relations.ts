/**
 * 接口 ↔ 实现的**语义层纯函数**（R3/R4 的公共判据）。
 *
 * 存在的理由：同一条结果处理链（归一 → 去重 → 过滤自身 → 截断）会被三个消费点共用 ——
 * 键位分流（0/1/N 目标）、候选列表、光标行提示。各写一份的后果不是「多几行」，而是
 * **判据漂移**：某个入口忘了过滤自身，就变成「点一下原地不动」的假功能（rust-analyzer
 * 反向 `implementation` 恒返回请求位置自身）。
 *
 * 语言无关：本模块不认识任何 `languageId`（红线 15）——「反向怎么查」是插件数据
 * （`LspPlugin.implementation_reverse`）的事，这里只处理**已经拿到**的位置集合。
 */
import type {
  HierarchyDirection,
  HierarchyResult,
  HierarchyRole,
  HierarchyTarget,
  LspLocation,
} from '../types';

/** 候选列表 / 状态栏的展示上限：超过即截断并置 `truncated`（红线 4 的呈现侧对应物）。 */
export const MAX_HIERARCHY_TARGETS = 200;

/** 目标行预览的最大字符数（候选列表单行展示；超出加省略号）。 */
export const PREVIEW_MAX_CHARS = 120;

/** 语义层的最小位置形态（`LspLocation` 与 `HierarchyTarget` 都满足）。 */
export interface TargetPosition {
  uri: string;
  line: number;
  character: number;
}

/** 关系方向 → 当前符号的角色（正向查询命中即「当前是接口侧」）。 */
export function roleOf(direction: HierarchyDirection): HierarchyRole {
  return direction === 'forward' ? 'interface' : 'implementation';
}

/**
 * 丢弃与**请求位置完全相同**的结果。
 *
 * 为什么必须有：rust-analyzer 对「实现 → 接口」的反向 `implementation` 请求**返回自身**。
 * 不过滤的话，`Ctrl+U` 在 Rust 实现方法上就是「跳到自己」——一个点了没反应的功能，
 * 比没有入口更糟（用户会以为坏了）。
 */
export function filterSelfTargets<T extends TargetPosition>(
  targets: T[],
  origin: TargetPosition,
): T[] {
  return targets.filter(
    (t) => !(t.uri === origin.uri && t.line === origin.line && t.character === origin.character),
  );
}

/** 按 `uri + line + character` 去重（保序：保留首次出现）。 */
export function dedupeTargets<T extends TargetPosition>(targets: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const target of targets) {
    const key = `${target.uri}|${target.line}|${target.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}

/** 目标行预览归一：去首尾空白 + 超长截断（取不到 → 空串，**绝不**读盘补齐）。 */
export function normalizePreview(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  if (text.length <= PREVIEW_MAX_CHARS) return text;
  return `${text.slice(0, PREVIEW_MAX_CHARS - 1)}…`;
}

/**
 * `LspLocation[]` → 语义目标（行号取 `range.start`，预览经注入的读取器）。
 *
 * 预览读取器由调用方注入（编辑器域用「已打开视图」实现）—— 语义层不碰文件系统，
 * 也不为列表去读盘。
 */
export function toTargets(
  locations: LspLocation[],
  previewOf?: (uri: string, line: number) => string | null,
): HierarchyTarget[] {
  return locations.map((loc) => {
    const { line, character } = loc.range.start;
    return {
      uri: loc.uri,
      line,
      character,
      preview: normalizePreview(previewOf ? previewOf(loc.uri, line) : null),
    };
  });
}

/** 截断到展示上限；`truncated` 只在真的丢掉了目标时为真。 */
export function limitTargets(
  targets: HierarchyTarget[],
  max = MAX_HIERARCHY_TARGETS,
): { targets: HierarchyTarget[]; truncated: boolean } {
  if (targets.length <= max) return { targets, truncated: false };
  return { targets: targets.slice(0, max), truncated: true };
}

/** 空结果（`none` 策略 / 无会话 / 语法定位失败共用，保持 role 语义正确）。 */
export function emptyHierarchyResult(direction: HierarchyDirection): HierarchyResult {
  return { role: roleOf(direction), targets: [], truncated: false };
}

/**
 * 完整结果装配：**唯一**的去重/过滤/截断顺序。
 *
 * `origin` 是**向服务器请求的那个位置**（反向 `implHeader` 时是 `impl` 头部的 trait 名位置，
 * 不是用户光标）——「结果包含请求位置自身」的判据以请求为准。
 *
 * `preloadedContent` **只保留给 `targets[0]` 且仅当它真的对应服务器的首个位置**：
 * 后端预读的是原始响应的第一条（`locations[0]`），而首条可能恰好被「过滤自身」丢掉
 * （rust-analyzer 反向恒返回自身）。此时若把它的内容当目标内容传递，就会把**当前文件**
 * 的内容写进另一个文件的 tab —— 比多读一次盘严重得多。
 */
export function buildHierarchyResult(
  direction: HierarchyDirection,
  locations: LspLocation[],
  origin: TargetPosition,
  previewOf?: (uri: string, line: number) => string | null,
  preloadedContent?: string | null,
): HierarchyResult {
  const deduped = dedupeTargets(toTargets(locations, previewOf));
  const filtered = filterSelfTargets(deduped, origin);
  const { targets, truncated } = limitTargets(filtered);
  return {
    role: roleOf(direction),
    targets,
    truncated,
    preloadedContent: preloadBelongsToFirstTarget(locations, targets, preloadedContent),
  };
}

/** 预读内容归属校验：只在首目标仍是服务器首个位置时才返回它。 */
function preloadBelongsToFirstTarget(
  locations: LspLocation[],
  targets: HierarchyTarget[],
  preloadedContent: string | null | undefined,
): string | null {
  const first = locations[0];
  const target = targets[0];
  if (!preloadedContent || !first || !target) return null;
  const { line, character } = first.range.start;
  const same = target.uri === first.uri && target.line === line && target.character === character;
  return same ? preloadedContent : null;
}

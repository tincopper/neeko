/**
 * 已知上游噪音的**解释层**（纯数据 + 保守匹配）。
 *
 * 高内聚：只做「这条日志是否命中某个已知模式 / 命中后给什么解释」，不碰 IO、store、视图。
 * 语言无关：只认日志文本指纹，不读 `languageId`（红线 15）。
 *
 * **为什么需要它**（2026-12-08 实测）：jdtls 稳定刷
 * `Cannot nest '…/generated-sources/annotations' inside '…/generated-sources'`
 * （Java Model code 964）。成因是上游两条约定撞车 —— protobuf 插件把产物写到
 * `target/generated-sources` 整目录（Maven 因此登记为源码根），而 m2e-apt 默认把注解
 * 处理产物写到它的子目录 `annotations/`，JDT 禁止源码根嵌套。
 *
 * 它**不影响任何功能**（Lombok 走 `.factorypath` 的 AST 改写；protobuf 产物已在源码根），
 * 但它在面板里是红色 error，用户无法从文本判断「这条要不要管」。
 *
 * 本模块只做**解释**：原文永远完整可见，绝不替换、不隐藏、不替用户改文件。
 */

/** 已知模式的一条解释。 */
export interface KnownNoisePattern {
  /** 稳定标识（测试与日志引用用；不是用户可见文案）。 */
  id: string;
  /**
   * 匹配指纹：全部命中才算命中（AND 语义）。
   *
   * 用数组而非单串，是为了让「保守匹配」可表达：单串越短越容易误命中，
   * 多串联合才能钉住一个**结构性**事实而不是一个词。
   */
  fingerprints: readonly string[];
  /** 为什么会发生（上游 + 工程配置两条约定）。 */
  explanation: string;
  /** 对功能的影响判定：**必须显式**，不能只写「注意」。 */
  impact: { kind: 'none' | 'possible'; detail: string };
  /** 用户侧修法（可执行、可复制；不改用户文件）。 */
  remedy: string;
  /** 适用边界：哪些情况下该解释**不**成立（避免误导）。 */
  boundary?: string;
}

/**
 * 已知上游噪音目录。**新增模式 = 新增一条数据**，不改匹配逻辑（开闭原则）。
 */
export const KNOWN_NOISE_PATTERNS: readonly KnownNoisePattern[] = [
  {
    id: 'jdt-nested-generated-source',
    // 「Cannot nest」单独出现不足以定位：必须同时是 Java Model 的嵌套源码根错误。
    fingerprints: ['Cannot nest', 'generated-sources'],
    explanation:
      'Maven 把一个生成目录整体登记为源码根（本例来自 protobuf 插件把产物写到 ' +
      'target/generated-sources），而 m2e 的注解处理默认把产物写到它的子目录 ' +
      'annotations/ —— JDT 不允许源码根嵌套，于是每次导入/构建都报一次 Java Model code 964。',
    impact: {
      kind: 'none',
      detail:
        '不影响编辑与调试：Lombok 走 .factorypath 的 AST 改写，protobuf 产物已在源码根，' +
        '补全/跳转/断点均正常。',
    },
    remedy:
      '若想消除该报错，把生成目录下移一层（如 target/generated-sources/protobuf），' +
      '并同步相关插件的 basedir；不改也可以，只是控制台会持续出现这条。',
    boundary:
      '若项目确实使用 MapStruct 等**生成源文件**的注解处理器，则 annotations/ 不可见' +
      '**会**影响那些生成类的补全与跳转 —— 此时应改为按「可能影响」处理。',
  },
];

/** 命中结果：模式本体 + 本次命中的日志行原文（原文必须原样保留）。 */
export interface KnownNoiseMatch {
  pattern: KnownNoisePattern;
  /** 命中的原始日志行（未做任何替换）。 */
  line: string;
}

/**
 * 匹配一条日志行。
 *
 * **保守**：指纹全部命中（AND）才算命中；未命中返回 `null`，调用方必须原样展示。
 * 不做模糊匹配、不做大小写折叠 —— 这些都会把「不认识」变成「错误解释」，比不解释更糟。
 */
export function matchKnownNoise(line: string): KnownNoiseMatch | null {
  for (const pattern of KNOWN_NOISE_PATTERNS) {
    if (pattern.fingerprints.every((fp) => line.includes(fp))) {
      return { pattern, line };
    }
  }
  return null;
}

/**
 * 解释的展示文案（单块文本，供日志面板追加在原行之后）。
 *
 * 三条硬要求：
 * 1. **影响判定必须显式**（「不影响」/「可能影响」）—— 这是用户判断要不要管的唯一依据；
 * 2. 「不影响」时文案必须含「不影响编辑与调试」（AC4）；
 * 3. 修法必须给出可执行方向，且**不**暗示 Neeko 会替用户改文件。
 */
export function formatKnownNoiseNote(match: KnownNoiseMatch): string {
  const { pattern } = match;
  const impact =
    pattern.impact.kind === 'none'
      ? `影响：${pattern.impact.detail}`
      : `影响：可能影响 —— ${pattern.impact.detail}`;
  const lines = [`原因：${pattern.explanation}`, impact, `修法：${pattern.remedy}`];
  if (pattern.boundary) lines.push(`注意：${pattern.boundary}`);
  return lines.join('\n');
}

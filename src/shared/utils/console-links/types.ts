/**
 * Console 路径链接的统一数据模型（三层抽象的第一层，纯数据）。
 *
 * 解析层（shared）只产出「区间 + 原始 path + 可选行列」；路径归属、存在性校验与打开动作
 * 属于 quick-open 的 `createConsoleLinkSession`（`ConsoleLinkSession` port）。适配器
 * （xterm / DOM）只消费 `ConsoleLinkSpan` 与该 port，不各自实现正则。
 */

/** 一条从单行文本中解析出的文件路径链接候选。 */
export interface ConsoleLinkSpan {
  /** 0-based，包含。 */
  start: number;
  /** 0-based，不包含。 */
  end: number;
  /** 文本区间原文 = text.slice(start, end)。 */
  text: string;
  /** 原始路径文本（可能含反斜杠/相对形态，未做任何归一；由 fileRef 统一归一）。 */
  path: string;
  line?: number;
  column?: number;
  /** 命中的规则 id（用于排序/测试与诊断）。 */
  ruleId: string;
}

/** 声明式解析规则（数据表）。引擎按 priority 降序执行并做区间仲裁。 */
export interface ConsoleLinkRule {
  id: string;
  /**
   * 全局匹配正则；命名捕获组：
   * - `path`（必填）：真实路径原文
   * - `line` / `column`（可选）：行列
   * - `link`（可选）：下划线区间原文；缺省 = 整个 match
   */
  pattern: RegExp;
  /** 数值越大越优先（高优先级区间覆盖低优先级重叠候选）。 */
  priority: number;
}

/** 已通过校验、可打开的链接。 */
export interface ResolvedConsoleLink {
  /** workspace 相对路径（`openProjectFile` 入参）或外部绝对路径（只读）。 */
  filePath: string;
  /** canonical 绝对路径（reveal in file manager 用，也是外部只读 tab 身份）。 */
  absolutePath: string;
  line?: number;
  column?: number;
  /** 工作区外文件：只读 tab 打开（VS Code 式）；缺省 = 工作区文件。 */
  readOnly?: boolean;
}

/**
 * 校验 / 动作 port：由 `features/quick-open` 提供实现，适配器与面板只依赖本接口。
 */
export interface ConsoleLinkSession {
  resolve(span: ConsoleLinkSpan): Promise<ResolvedConsoleLink | null>;
  activate(link: ResolvedConsoleLink): Promise<void>;
  reveal?(link: ResolvedConsoleLink): void;
}

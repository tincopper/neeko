/**
 * 注释翻译失败诊断的数据形状与截断工具（纯类型 + 纯函数）。
 *
 * 失败类型由**产生处**（引擎）标注；诊断详情只在这里定义一份形状，
 * 不在 verifyComment / commentAddress 等既有纯函数模块里混入诊断逻辑。
 */

/** 失败类型：决定 UI 的措辞与是否可单组重试。 */
export type FailureKind = 'validation' | 'transport';

/** 原始模型响应摘要的默认截断上限（字符）。 */
export const MAX_RAW_RESPONSE_CHARS = 2000;

/**
 * 截断诊断文本：长度不超过上限原样返回；超长保留头部并追加确定性标记。
 * 上限保证 UI / 日志 / 剪贴板不会因模型大段废话失控。
 */
export function truncateDiagnosticText(raw: string, max: number = MAX_RAW_RESPONSE_CHARS): string {
  const limit = Math.max(0, max);
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit)}…[truncated ${raw.length - limit} chars]`;
}

/** 引擎侧单个失败段的诊断信息（尚未定位到注释组）。 */
export interface FailureDetail {
  address: string;
  /** 失败段原文（送翻文本）。 */
  source: string;
  kind: FailureKind;
  reason: string;
  /** 原始模型响应摘要（已截断）；transport 失败可为空。 */
  rawResponse?: string;
  /** 尝试次数：1 = 首次；2 = strict 重试后仍失败。 */
  attempts: number;
  /** transport / strict 重试异常的可选 stack。 */
  errorStack?: string;
}

/** 控制器侧带注释组定位的失败诊断。 */
export interface CommentFailureDetail extends FailureDetail {
  groupKey: number;
  fromLine: number;
  toLine: number;
}

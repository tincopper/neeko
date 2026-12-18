// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_UI_FONT_SIZE,
  estimateRowHeight,
  ROW_HEIGHT_CSS,
  ROW_LINE_HEIGHT_RATIO,
  ROW_VERTICAL_PADDING_PX,
} from '../fileTreeRowHeight';

describe('fileTreeRowHeight — 行高唯一定义处', () => {
  it('默认字号下 estimateSize 与行 CSS 数值一致', () => {
    const expected =
      Math.round(DEFAULT_UI_FONT_SIZE * ROW_LINE_HEIGHT_RATIO) + ROW_VERTICAL_PADDING_PX;
    expect(estimateRowHeight(DEFAULT_UI_FONT_SIZE)).toBe(expected);
    expect(expected).toBe(22);
  });

  it('CSS 表达式用同一份常量（改比例不会只改一半）', () => {
    expect(ROW_HEIGHT_CSS).toContain(`* ${ROW_LINE_HEIGHT_RATIO}`);
    expect(ROW_HEIGHT_CSS).toContain(`+ ${ROW_VERTICAL_PADDING_PX}px`);
    expect(ROW_HEIGHT_CSS).toContain('var(--font-size)');
  });

  it('字号变大时估计值同步变大（写死 20 会让行重叠）', () => {
    const small = estimateRowHeight(12);
    const large = estimateRowHeight(20);
    expect(large).toBeGreaterThan(small);
    // 关键回归：字号 20 时若仍返回 20，实际行高（34）大于估计值 ⇒ 行重叠
    expect(large).not.toBe(20);
  });

  it('非法字号回退默认值（不返回 NaN / 0）', () => {
    expect(estimateRowHeight(Number.NaN)).toBe(estimateRowHeight(DEFAULT_UI_FONT_SIZE));
    expect(estimateRowHeight(0)).toBe(estimateRowHeight(DEFAULT_UI_FONT_SIZE));
    expect(estimateRowHeight(-5)).toBe(estimateRowHeight(DEFAULT_UI_FONT_SIZE));
  });
});

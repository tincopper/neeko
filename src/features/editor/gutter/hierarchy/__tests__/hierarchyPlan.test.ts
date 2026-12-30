// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { FlatSymbol } from '@/features/symbol-nav';

import {
  HIERARCHY_DECLARATION_KINDS,
  MAX_HIERARCHY_LENS_LINES,
  declarationLines,
  declarationNameColumn,
  linesInViewport,
  mapWithConcurrency,
  planSignature,
} from '../hierarchyPlan';

function sym(line: number, kind: number, character = 0): FlatSymbol {
  return { name: `s${line}`, kind, line, character, depth: 0 };
}

describe('declarationLines — 声明行枚举', () => {
  it('只保留可参与层级关系的符号种类（method/function/interface/struct/class/constructor）', () => {
    const symbols = [
      sym(0, 1), // File
      sym(1, 2), // Module
      sym(2, 5), // Class ✔
      sym(3, 6), // Method ✔
      sym(4, 8), // Field
      sym(5, 9), // Constructor ✔
      sym(6, 11), // Interface（trait/interface）✔
      sym(7, 12), // Function ✔
      sym(8, 13), // Variable
      sym(9, 23), // Struct ✔
    ];
    expect(declarationLines(symbols).map((d) => d.line)).toEqual([2, 3, 5, 6, 7, 9]);
    // 常数本身是数据：改动必须是有意的（新增种类要有消费侧理由）
    expect([...HIERARCHY_DECLARATION_KINDS]).toEqual([5, 6, 9, 11, 12, 23]);
  });

  it('同一行多个符号只查一次（取首个，保序）', () => {
    const symbols = [sym(4, 6, 2), sym(4, 12, 9), sym(2, 11)];
    expect(declarationLines(symbols)).toEqual([
      { line: 2, character: 0, kind: 11 },
      { line: 4, character: 2, kind: 6 },
    ]);
  });

  it('空输入 → 空结果（不抛）', () => {
    expect(declarationLines([])).toEqual([]);
  });
});

describe('declarationNameColumn — Go 的 range.start 是关键字，不是名字', () => {
  it('Go 方法：func 关键字起始 → 校正到方法名', () => {
    const line = 'func (f *file) WriterData(data interface{}) error {';
    expect(declarationNameColumn(line, '(*file).WriterData', 0)).toBe(15);
  });

  it('Go 类型：type 后已经是名字 → 保持不变', () => {
    expect(declarationNameColumn('type DataWriter interface {', 'DataWriter', 5)).toBe(5);
  });

  it('Rust：selectionRange 已是名字 → 命中同一列', () => {
    expect(declarationNameColumn('    fn greet(&self) -> String {', 'greet', 7)).toBe(7);
  });

  it('泛型尾部与限定名取最后一段', () => {
    expect(declarationNameColumn('func Box<T>(v T) T {', 'Box<T>', 0)).toBe(5);
    expect(declarationNameColumn('func (s *Svc) Do() {}', 'Svc.Do', 0)).toBe(14);
  });

  it('找不到名字时回退原位置（不猜）', () => {
    expect(declarationNameColumn('var _ = 1', 'Missing', 4)).toBe(4);
  });
});

describe('declarationLines — 用行文本校正名字列', () => {
  it('Go 方法行被校正到方法名（否则 gopls 报 pos 0 is not in range）', () => {
    const symbols = [{ name: '(*file).WriterData', kind: 6, line: 2, character: 0, depth: 0 }];
    expect(
      declarationLines(symbols, () => 'func (f *file) WriterData(d interface{}) error {'),
    ).toEqual([{ line: 2, character: 15, kind: 6 }]);
  });

  it('没有行文本读取器时保持符号位置（旧行为）', () => {
    const symbols = [{ name: '(*file).WriterData', kind: 6, line: 2, character: 0, depth: 0 }];
    expect(declarationLines(symbols)).toEqual([{ line: 2, character: 0, kind: 6 }]);
  });
});

describe('linesInViewport — 只查视口内', () => {
  const decls = [
    { line: 0, character: 0 },
    { line: 9, character: 1 },
    { line: 19, character: 2 },
    { line: 99, character: 3 },
  ];

  it('按 1-based 视口区间裁剪（闭区间）', () => {
    expect(linesInViewport(decls, 10, 20).map((d) => d.line)).toEqual([9, 19]);
  });

  it('视口内全是声明行时结果不变（幂等）', () => {
    expect(linesInViewport(decls, 1, 200)).toEqual(decls);
  });

  it('单轮候选行上限：超限只取前 N 行（按行号升序，不随机丢）', () => {
    const many = Array.from({ length: MAX_HIERARCHY_LENS_LINES + 10 }, (_, i) => ({
      line: i * 2,
      character: 0,
    }));
    const capped = linesInViewport(many, 1, 10_000);
    expect(capped).toHaveLength(MAX_HIERARCHY_LENS_LINES);
    expect(capped[0].line).toBe(0);
    expect(capped.at(-1)!.line).toBe((MAX_HIERARCHY_LENS_LINES - 1) * 2);
  });

  it('空视口 / 越界区间 → 空结果', () => {
    expect(linesInViewport([], 1, 10)).toEqual([]);
    expect(linesInViewport(decls, 50, 60)).toEqual([]);
  });
});

describe('planSignature — 目标集合签名', () => {
  it('同集合同顺序 → 同签名；行/列任一变化即不同', () => {
    const a = planSignature([
      { line: 1, character: 0 },
      { line: 5, character: 3 },
    ]);
    expect(
      planSignature([
        { line: 1, character: 0 },
        { line: 5, character: 3 },
      ]),
    ).toBe(a);
    expect(planSignature([{ line: 1, character: 0 }])).not.toBe(a);
    expect(planSignature([{ line: 5, character: 3 }])).not.toBe(a);
    expect(
      planSignature([
        { line: 1, character: 1 },
        { line: 5, character: 3 },
      ]),
    ).not.toBe(a);
    expect(
      planSignature([
        { line: 5, character: 3 },
        { line: 1, character: 0 },
      ]),
    ).not.toBe(a);
  });

  it('空集合签名稳定', () => {
    expect(planSignature([])).toBe('');
  });
});

describe('mapWithConcurrency — 并发上限', () => {
  it('并发不超过上限，且结果与输入同序', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 10 }, (_, i) => i);
    const results = await mapWithConcurrency(items, 3, async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      await Promise.resolve();
      inFlight -= 1;
      return item * 2;
    });
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(results).toEqual(items.map((i) => i * 2));
  });

  it('单条失败不打断整批（调用方按 null 跳过）', async () => {
    const outcome = await mapWithConcurrency([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error('boom');
      return n;
    });
    expect(outcome).toEqual([1, null, 3]);
  });

  it('空列表 / 上限为 0 → 全部空结果且不调用', async () => {
    const fn = vi.fn(async (n: number) => n);
    expect(await mapWithConcurrency([], 4, fn)).toEqual([]);
    expect(await mapWithConcurrency([1, 2], 0, fn)).toEqual([null, null]);
    expect(fn).not.toHaveBeenCalled();
  });
});

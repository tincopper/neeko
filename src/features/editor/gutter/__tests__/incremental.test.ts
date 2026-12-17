import type { Extension } from '@codemirror/state';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import type { GutterContribution, GutterLineMarker } from '../contribution';
import { ComposedMarker, createUnifiedGutterExtension } from '../registry';

/**
 * T2 增量求值回归：
 * - 每个 CM 事务都无条件调用 gutter `markers(view)`（`@codemirror/view` Gutter.update），
 *   合并器必须按「贡献声明的依赖引用」求值：依赖不变 ⇒ 复用上一轮结果（不调贡献 markers、
 *   不重建 RangeSet、不重建 DOM）。
 * - `ComposedMarker.eq` 用 payload 引用比较（不做 JSON.stringify）。
 */

const views: EditorView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  document.body.innerHTML = '';
});

function makeView(
  doc: string,
  contributions: GutterContribution<unknown>[],
  extra: Extension[] = [],
) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        ...extra,
        createUnifiedGutterExtension({
          fileName: 'a.ts',
          editable: true,
          contributions,
          onColumnClick: () => false,
          onColumnHover: () => false,
          onColumnLeave: () => false,
        }),
      ],
    }),
    parent,
  });
  views.push(view);
  return view;
}

const bumpEffect = StateEffect.define<number>();
const unrelatedEffect = StateEffect.define<null>();

function bumpField(): StateField<number> {
  return StateField.define<number>({
    create: () => 0,
    update(value, tr) {
      for (const e of tr.effects) if (e.is(bumpEffect)) return e.value;
      return value;
    },
  });
}

describe('统一 gutter 增量求值（T2）', () => {
  it('无关事务不重建贡献 markers（依赖引用未变 ⇒ 复用上一轮）', () => {
    const dep = bumpField();
    const counter = { calls: 0 };
    const contribution: GutterContribution<number> = {
      id: 'counter',
      priority: 10,
      when: () => true,
      dependencies: (state) => [state.field(dep, false)],
      markers: (state): readonly GutterLineMarker<number>[] => {
        counter.calls += 1;
        return [{ line: 1, payload: state.field(dep, false) ?? 0 }];
      },
      render: () => document.createElement('div'),
    };
    const view = makeView('const a = 1;\n', [contribution], [dep]);
    expect(counter.calls).toBe(1);

    // effect-only 事务（与依赖无关）：不得重建
    view.dispatch({ effects: unrelatedEffect.of(null) });
    view.dispatch({ effects: unrelatedEffect.of(null) });
    expect(counter.calls).toBe(1);

    // 依赖变化 → 重建一次
    view.dispatch({ effects: bumpEffect.of(7) });
    expect(counter.calls).toBe(2);

    // 之后再有无关事务：仍不重建
    view.dispatch({ effects: unrelatedEffect.of(null) });
    expect(counter.calls).toBe(2);
  });

  it('文档变更时依赖含 doc 的贡献才重建', () => {
    const counter = { calls: 0 };
    const contribution: GutterContribution<number> = {
      id: 'doc-dep',
      priority: 10,
      when: () => true,
      dependencies: (state) => [state.doc],
      markers: (state): readonly GutterLineMarker<number>[] => {
        counter.calls += 1;
        return [{ line: 1, payload: state.doc.lines }];
      },
      render: () => document.createElement('div'),
    };
    const view = makeView('const a = 1;\n', [contribution]);
    expect(counter.calls).toBe(1);

    view.dispatch({ changes: { from: 0, insert: '\n' } });
    expect(counter.calls).toBe(2);

    // 与 doc 无关的事务：不重建
    view.dispatch({ effects: unrelatedEffect.of(null) });
    expect(counter.calls).toBe(2);
  });

  it('一次重建只调用贡献 markers 一次（即使贡献产出多行）', () => {
    const dep = bumpField();
    const counter = { calls: 0 };
    const contribution: GutterContribution<number> = {
      id: 'many',
      priority: 10,
      when: () => true,
      dependencies: (state) => [state.field(dep, false)],
      markers: (): readonly GutterLineMarker<number>[] => {
        counter.calls += 1;
        return Array.from({ length: 50 }, (_, i) => ({ line: i + 1, payload: i + 1 }));
      },
      render: () => document.createElement('div'),
    };
    const doc = Array.from({ length: 50 }, (_, i) => `const v${i} = ${i};`).join('\n');
    const view = makeView(doc, [contribution], [dep]);
    expect(counter.calls).toBe(1);

    view.dispatch({ effects: unrelatedEffect.of(null) });
    expect(counter.calls).toBe(1);

    view.dispatch({ effects: bumpEffect.of(1) });
    expect(counter.calls).toBe(2);
  });

  it('ComposedMarker.eq 做结构化值比较（不做 JSON.stringify，含循环引用不炸）', () => {
    const contribs = new Map<string, GutterContribution<unknown>>();

    // 值相同、引用不同 ⇒ 相等（G4：仅回调/重建变化时 DOM 复用）
    const a = new ComposedMarker(1, [{ id: 'x', payload: { state: 'active' } }], contribs);
    const b = new ComposedMarker(1, [{ id: 'x', payload: { state: 'active' } }], contribs);
    expect(a.eq(b)).toBe(true);

    // 值不同 ⇒ 不等
    const c = new ComposedMarker(1, [{ id: 'x', payload: { state: 'disabled' } }], contribs);
    expect(a.eq(c)).toBe(false);

    // 键序无关
    const d = new ComposedMarker(1, [{ id: 'x', payload: { b: 2, a: 1 } }], contribs);
    const e = new ComposedMarker(1, [{ id: 'x', payload: { a: 1, b: 2 } }], contribs);
    expect(d.eq(e)).toBe(true);

    // 含循环引用的 payload：JSON.stringify 会抛错（旧实现 catch 成「不等」→ 无谓重建 DOM）
    const circularA: Record<string, unknown> = { state: 'active' };
    circularA.self = circularA;
    const circularB: Record<string, unknown> = { state: 'active' };
    circularB.self = circularB;
    const f = new ComposedMarker(1, [{ id: 'x', payload: circularA }], contribs);
    const g = new ComposedMarker(1, [{ id: 'x', payload: circularB }], contribs);
    expect(f.eq(g)).toBe(true);
  });
});

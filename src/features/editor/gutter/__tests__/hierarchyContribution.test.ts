import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers, type BlockInfo } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { editorCompositionGate } from '@/features/editor/api/editorComposition';
import type { HierarchyResult } from '@/features/lsp';

import {
  breakpointField,
  clearBreakpointHoverLine,
  setBreakpointHoverLine,
  setBreakpointsEffect,
  toggleBreakpointAt,
} from '../../hooks/useBreakpointGutter';
import {
  breakpointContribution,
  breakpointContributionExtensions,
} from '../breakpointContribution';
import type { GutterContribution } from '../contribution';
import {
  HIERARCHY_COLUMN_HIDDEN_CLASS,
  hierarchyGutterColumn,
} from '../hierarchy/hierarchyGutterColumn';
import { hierarchyGlyph, hierarchyTitle } from '../hierarchy/hierarchyLabels';
import {
  HIERARCHY_LENS_CONCURRENCY,
  HIERARCHY_LENS_EDIT_IDLE_MS,
  createHierarchyLensLoader,
  type HierarchyLensConfig,
} from '../hierarchy/hierarchyLoader';
import { buildHierarchyElement } from '../hierarchy/hierarchyMarkers';
import {
  hierarchyOverlayField,
  setHierarchyOverlayEffect,
  wakeHierarchyLensEffect,
} from '../hierarchy/hierarchyOverlay';
import type { HierarchyOverlayEntry } from '../hierarchy/hierarchyOverlay';
import { ComposedMarker, createUnifiedGutterExtension } from '../registry';
import { createRunCodelensCore, createRunContribution } from '../runContribution';

const DOC = [
  'interface Greeter {',
  '  greet(): void;',
  '}',
  'class English implements Greeter {',
  '  greet() {}',
  '}',
].join('\n');

/** 文档符号：`Greeter`（interface，行 0）与 `English`（class，行 3）。 */
const SYMBOLS = [
  {
    name: 'Greeter',
    kind: 11,
    selectionRange: { start: { line: 0, character: 10 }, end: { line: 0, character: 17 } },
    range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
  },
  {
    name: 'English',
    kind: 5,
    selectionRange: { start: { line: 3, character: 6 }, end: { line: 3, character: 13 } },
    range: { start: { line: 3, character: 0 }, end: { line: 5, character: 1 } },
  },
];

function target(uri: string, line: number) {
  return { uri, line, character: 2, preview: '' };
}

function interfaceResult(uri: string, line: number, count = 2): HierarchyResult {
  return {
    role: 'interface',
    targets: Array.from({ length: count }, (_, i) => target(`${uri}#${i}`, line)),
    truncated: false,
  };
}

/**
 * 一行上的覆盖条目。`count` 与 `targets.length` **必须自洽**（由同一个 `count` 生成）——
 * 不自洽的夹具会让 `⤓N` 渲染、点击分流（0/1/N）与状态栏计数各自断言不同的事实，
 * 于是一条用不上那个字段的用例也会“顺便绿”。
 */
function entry(overrides: Partial<HierarchyOverlayEntry> = {}): HierarchyOverlayEntry {
  const count = overrides.count ?? 2;
  const targets =
    overrides.targets ??
    Array.from({ length: count }, (_, i) => target(`file:///a.go#${i}`, 4 + i));
  return { role: overrides.role ?? 'interface', count, targets };
}

interface MakeOptions {
  onToggleBreakpoint?: (line: number) => void;
  onActivate?: (e: HierarchyOverlayEntry) => void;
  includeHierarchy?: boolean;
  includeRun?: boolean;
  editable?: boolean;
  /** 覆盖文档 / 文件名（run 贡献的 `isRunnableFile` 按文件名门控）。 */
  doc?: string;
  fileName?: string;
}

function makeView(overrides: MakeOptions = {}) {
  const onToggleBreakpoint = overrides.onToggleBreakpoint ?? vi.fn();
  const onActivate = overrides.onActivate ?? vi.fn();
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const fileName = overrides.fileName ?? 'Greeter.ts';
  const doc = overrides.doc ?? DOC;
  const contributions: GutterContribution<unknown>[] = [breakpointContribution];
  if (overrides.includeRun) {
    contributions.push(createRunContribution({ onRun: vi.fn(), onMenuRequest: vi.fn() }));
  }
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        ...breakpointContributionExtensions,
        ...(overrides.includeRun
          ? [
              createRunCodelensCore({
                fileName,
                onRun: vi.fn(),
                onMenuRequest: vi.fn(),
              }),
            ]
          : []),
        createUnifiedGutterExtension({
          fileName,
          editable: overrides.editable ?? true,
          contributions,
          onColumnClick: (v, lineFrom) => toggleBreakpointAt(v, lineFrom, onToggleBreakpoint),
          onColumnHover: (v, lineFrom) => setBreakpointHoverLine(v, lineFrom),
          onColumnLeave: (v) => clearBreakpointHoverLine(v),
        }),
        // 层级 lane 是**独立列**（与断点列并列），不参与统一列的贡献表。
        ...(overrides.includeHierarchy === false
          ? []
          : [hierarchyGutterColumn({ onActivate, editable: overrides.editable ?? true })]),
        hierarchyOverlayField,
        lineNumbers(),
      ],
    }),
    parent,
  });
  return { view, onToggleBreakpoint, onActivate };
}

/** Gutter elements draw on the first plugin update — nudge with a trailing doc change. */
function drawGutter(view: EditorView) {
  view.dispatch({ changes: { from: view.state.doc.length, insert: ' ' } });
}

function stubLine(view: EditorView, lineNo: number) {
  const lineBlock = { from: view.state.doc.line(lineNo).from } as BlockInfo;
  vi.spyOn(view, 'lineBlockAtHeight').mockReturnValue(lineBlock);
}

function cellOf(view: EditorView): HTMLElement {
  return view.dom.querySelector<HTMLElement>('.cm-annotations-gutter .cm-unified-gutter-cell')!;
}

/** 层级列的 marker（独立列，与断点列物理分开）。 */
function hierarchyMarkers(view: EditorView): HTMLElement[] {
  return [...view.dom.querySelectorAll<HTMLElement>('.cm-hierarchy-gutter .cm-hierarchy-marker')];
}

describe('G1 — 断点列与层级列物理分列（互不挤占）', () => {
  it('should_keep_both_columns_on_the_same_line', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: true }]) });
    drawGutter(view);
    // 覆盖结果在「编辑之后」写入（docChanged 会清空它，见 hierarchyOverlay 的失效语义）。
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });

    // 断点仍在**自己的列**里，层级图标在**另一列**：两者不是同一 cell 的兄弟节点，
    // 因此不存在「谁覆盖谁 / 谁挤压谁」的问题（IDEA 也是两列）。
    expect(cellOf(view).querySelector('.cm-breakpoint-marker')).not.toBeNull();
    expect(hierarchyMarkers(view)).toHaveLength(1);
    // 断点列里不得出现层级片段（旧同列方案的回退哨兵）。
    expect(cellOf(view).querySelector('.cm-hierarchy-marker')).toBeNull();
    // 层级列里也不得出现断点片段。
    expect(view.dom.querySelector('.cm-hierarchy-gutter .cm-breakpoint-marker')).toBeNull();
    view.destroy();
  });

  it('should_render_idea_style_icon_with_count_badge', () => {
    const { view } = makeView();
    drawGutter(view);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });

    const marker = hierarchyMarkers(view)[0];
    // 圆圈图标（SVG）+ 右下角数字角标，而不是文本字形 `⤓2`。
    expect(marker.querySelector('svg')).not.toBeNull();
    // 图标上**不画**计数（计数在行尾 inlay 与 title 里，不重复表示）。
    expect(marker.querySelector('.cm-hierarchy-marker__count')).toBeNull();
    expect(marker.textContent).toBe('');
    expect(marker.title).toBe(hierarchyTitle('interface', 2));
    view.destroy();
  });
});

describe('G2 — 点层级图标不切断点', () => {
  it('should_activate_hierarchy_and_keep_breakpoints_unchanged', () => {
    const onToggleBreakpoint = vi.fn();
    const onActivate = vi.fn();
    const { view } = makeView({ onToggleBreakpoint, onActivate });
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: true }]) });
    drawGutter(view);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });
    stubLine(view, 1);

    const before = view.state.field(breakpointField);
    hierarchyMarkers(view)[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate.mock.calls[0][0]).toMatchObject({ role: 'interface', count: 2 });
    expect(onToggleBreakpoint).not.toHaveBeenCalled();
    expect(view.state.field(breakpointField)).toEqual(before);
    view.destroy();
  });
});

describe('G3 — 点断点不触发层级动作', () => {
  it('should_toggle_breakpoint_without_activating_hierarchy', () => {
    const onToggleBreakpoint = vi.fn();
    const onActivate = vi.fn();
    const { view } = makeView({ onToggleBreakpoint, onActivate });
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: true }]) });
    drawGutter(view);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });
    stubLine(view, 1);

    const dot = cellOf(view).querySelector<HTMLElement>('.cm-breakpoint-marker')!;
    dot.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(onToggleBreakpoint).toHaveBeenCalledWith(1);
    expect(onActivate).not.toHaveBeenCalled();
    view.destroy();
  });
});

/** 可运行文件名：`isRunnableFile` 按文件名门控，`a.test.ts` 才参与 run 贡献。 */
const TS_TEST_DOC = ["describe('math', () => {", "  it('adds', () => {});", '});'].join('\n');

describe('G4 — 既有 CONFLICT_WINNER 规则不变（层级不再参与互斥）', () => {
  it('should_keep_run_over_breakpoint_and_keep_hierarchy_separate', () => {
    // 真 run 图标（TS 用例行 = 1-based 行 2）+ 断点 + 层级图标。
    const { view } = makeView({ includeRun: true, doc: TS_TEST_DOC, fileName: 'a.test.ts' });
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });
    drawGutter(view);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[2, entry()]])) });

    const ids = Array.from(cellOf(view).children).map((el) =>
      el.getAttribute('data-gutter-contribution'),
    );
    // run 赢 → 断点片段被丢弃（既有规则，未改）；层级根本不在这一列。
    expect(ids).toEqual(['run']);
    expect(cellOf(view).querySelector('.cm-breakpoint-marker')).toBeNull();
    expect(cellOf(view).querySelector('.cm-hierarchy-marker')).toBeNull();
    // 层级图标在自己的列里照常出现。
    expect(hierarchyMarkers(view)).toHaveLength(1);
    view.destroy();
  });
});

describe('G5 — 未注册贡献时 gutter 与今天逐字一致', () => {
  it('should_render_only_breakpoint_when_contribution_absent', () => {
    const { view } = makeView({ includeHierarchy: false });
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: true }]) });
    drawGutter(view);
    // 即使有人往 state 里塞了覆盖结果，没有贡献就不会有图标。
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });

    expect(hierarchyMarkers(view)).toHaveLength(0);
    const ids = Array.from(cellOf(view).children).map((el) =>
      el.getAttribute('data-gutter-contribution'),
    );
    expect(ids).toEqual(['breakpoint']);
    view.destroy();
  });

  it('should_hide_icons_in_readonly_tabs', () => {
    const { view } = makeView({ editable: false });
    drawGutter(view);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });

    // 只读 tab 不给跳转入口：列仍在（保持横向布局稳定），但不出图标。
    expect(hierarchyMarkers(view)).toHaveLength(0);
    view.destroy();
  });
});

describe('列显隐（文件级粘性，A 方案）', () => {
  /** 根节点隐藏类的有无（`display:none` 由主题按该类收起整列）。 */
  const columnHidden = (view: EditorView): boolean =>
    view.dom.classList.contains(HIERARCHY_COLUMN_HIDDEN_CLASS);

  it('should_hide_column_while_file_has_no_hierarchy_entries', () => {
    const { view } = makeView();
    drawGutter(view);

    // 本文件从未查到 Implementation/Overriding → 整列不占位（正文贴住行号）。
    expect(columnHidden(view)).toBe(true);
    expect(hierarchyMarkers(view)).toHaveLength(0);
    view.destroy();
  });

  it('should_ship_a_rule_that_collapses_the_hidden_column', () => {
    const { view } = makeView();
    drawGutter(view);

    // jsdom 不做完整层叠（类与规则都在，但 getComputedStyle 不应用），所以这里钉两件事：
    // 1. 隐藏类确实上了根节点（见上一个用例）；2. 主题里存在「该类 → display:none」的规则。
    // 任一被删都会让列重新恒占 20px，而这条断言会红。
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
    const rule = css
      .split('}')
      .find((block) => block.includes(`${HIERARCHY_COLUMN_HIDDEN_CLASS} .cm-hierarchy-gutter`));
    expect(rule).toContain('display: none');
    view.destroy();
  });

  it('should_keep_column_once_entries_appeared_even_after_they_scroll_away', () => {
    const { view } = makeView();
    drawGutter(view);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });
    expect(columnHidden(view)).toBe(false);

    // 滚出视口 / 编辑清空 overlay（overlay 是视口级、docChanged 即失效）→ 列不得收回：
    // 收了就是正文左右跳 20px，正是当初固定列宽要避免的那件事。
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map()) });
    expect(columnHidden(view)).toBe(false);
    view.dispatch({ changes: { from: 0, insert: '// edited\n' } });
    expect(columnHidden(view)).toBe(false);
    view.destroy();
  });

  it('should_reset_per_editor_view_so_other_file_starts_hidden', () => {
    const first = makeView();
    drawGutter(first.view);
    first.view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });
    expect(columnHidden(first.view)).toBe(false);

    // 换 tab / 换文件 = 新视图（宿主 `key={tab.id}` 重建）→ 重新从隐藏开始。
    const second = makeView();
    drawGutter(second.view);
    expect(columnHidden(second.view)).toBe(true);

    first.view.destroy();
    second.view.destroy();
  });

  it('should_stay_hidden_in_readonly_tabs', () => {
    const { view } = makeView({ editable: false });
    drawGutter(view);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])) });

    // 只读 tab 不出图标，因此这一列对它是纯留白 —— 一并收起。
    expect(hierarchyMarkers(view)).toHaveLength(0);
    expect(columnHidden(view)).toBe(true);
    view.destroy();
  });
});

describe('marker 渲染 / 稳定序 / payload 值比较', () => {
  it('should_render_idea_icon_and_title_from_payload', () => {
    const el = buildHierarchyElement(entry({ role: 'interface', count: 3 }));
    // 圆圈 SVG + 角标数字（IDEA 形态），不是文本字形。
    expect(el.querySelector('svg')).not.toBeNull();
    expect(el.querySelector('.cm-hierarchy-marker__count')).toBeNull();
    expect(el.title).toBe('3 implementations');

    const reverse = buildHierarchyElement(entry({ role: 'implementation', count: 1 }));
    expect(reverse.querySelector('svg')).not.toBeNull();
    expect(reverse.title).toBe('Super method');
  });

  it('glyph 与 title 是唯一实现（1.4 的计数一致性依赖它）', () => {
    expect(hierarchyGlyph('interface', 2)).toBe('⤓2');
    expect(hierarchyGlyph('implementation', 1)).toBe('⤒');
    expect(hierarchyTitle('interface', 1)).toBe('1 implementation');
    expect(hierarchyTitle('implementation', 2)).toBe('2 super methods');
  });

  it('ComposedMarker.eq 对 payload 做值比较（同值不同引用不重建 DOM）', () => {
    const contribs = new Map();
    const a = new ComposedMarker(1, [{ id: 'lsp-hierarchy', payload: entry() }], contribs);
    const b = new ComposedMarker(1, [{ id: 'lsp-hierarchy', payload: entry() }], contribs);
    expect(a.eq(b)).toBe(true);
    const c = new ComposedMarker(
      1,
      [{ id: 'lsp-hierarchy', payload: entry({ count: 3 }) }],
      contribs,
    );
    expect(a.eq(c)).toBe(false);
  });
});

describe('覆盖状态（StateField）', () => {
  it('docChanged 即整体清空（行号键失效，陈旧坐标比没有图标更糟）', () => {
    const state = EditorState.create({
      doc: DOC,
      extensions: [hierarchyOverlayField],
    });
    const withOverlay = state.update({
      effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])),
    }).state;
    expect(withOverlay.field(hierarchyOverlayField).size).toBe(1);

    const edited = withOverlay.update({ changes: { from: 0, insert: 'x' } }).state;
    expect(edited.field(hierarchyOverlayField).size).toBe(0);
  });

  it('effect 整批替换（publish 语义，不是合并）', () => {
    const state = EditorState.create({ doc: DOC, extensions: [hierarchyOverlayField] });
    const one = state.update({
      effects: setHierarchyOverlayEffect.of(new Map([[1, entry()]])),
    }).state;
    const two = one.update({
      effects: setHierarchyOverlayEffect.of(new Map([[2, entry()]])),
    }).state;
    expect([...two.field(hierarchyOverlayField).keys()]).toEqual([2]);
  });
});

describe('调度与门控（2.2）', () => {
  /** 每行一次正向查询的记录（`direction === 'forward'` 才计入，反向单列）。 */
  const requests: Array<{ line: number; character: number }> = [];
  const reverseRequests: Array<{ line: number; character: number }> = [];
  let quiescent = true;
  /** 本 tab 是否活动（运行期门控，不进装配依赖）。 */
  let active = true;

  const emptyResult = (role: 'interface' | 'implementation'): HierarchyResult => ({
    role,
    targets: [],
    truncated: false,
  });

  function makeLensView(overrides: Partial<HierarchyLensConfig> = {}) {
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const config: HierarchyLensConfig = {
      projectPath: '/repo',
      uri: 'file:///repo/Greeter.ts',
      getLanguageId: () => 'typescript',
      isActive: () => active,
      isQuiescent: () => quiescent,
      loadSymbols: async () => SYMBOLS,
      // 后台查询通道（**不是**跳转命令：无 preauth 记账、无预读）。
      findBackground: async (direction, _uri, line, character) => {
        if (direction === 'forward') {
          requests.push({ line, character });
          return interfaceResult('file:///repo/impl.ts', line, 1);
        }
        reverseRequests.push({ line, character });
        return emptyResult('implementation');
      },
      canReverse: () => false,
      onActivate: vi.fn(),
      ...overrides,
    };
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        extensions: [
          editorCompositionGate,
          createHierarchyLensLoader(config),
          hierarchyOverlayField,
        ],
      }),
      parent,
    });
    return view;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    requests.length = 0;
    reverseRequests.length = 0;
    quiescent = true;
    active = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('未就绪 → 零请求（连文档符号都不取，保留上次结果）', async () => {
    quiescent = false;
    const symbolLoads = vi.fn(async () => SYMBOLS);
    const view = makeLensView({ loadSymbols: symbolLoads });
    await vi.advanceTimersByTimeAsync(600);
    expect(symbolLoads).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    expect(view.state.field(hierarchyOverlayField).size).toBe(0);
    view.destroy();
  });

  it('非活动 tab → 零请求（连文档符号都不取，隐藏 tab 不花服务器预算）', async () => {
    active = false;
    const symbolLoads = vi.fn(async () => SYMBOLS);
    const view = makeLensView({ loadSymbols: symbolLoads });
    await vi.advanceTimersByTimeAsync(600);
    expect(symbolLoads).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    view.destroy();
  });

  it('组字期间零查询；settle 后补跑一轮', async () => {
    const symbolLoads = vi.fn(async () => SYMBOLS);
    const view = makeLensView({ loadSymbols: symbolLoads });
    // 先完成挂载那一轮，清空计数。
    await vi.advanceTimersByTimeAsync(600);
    symbolLoads.mockClear();
    requests.length = 0;

    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type.compose' });
    await vi.advanceTimersByTimeAsync(1200);
    expect(symbolLoads).not.toHaveBeenCalled();
    expect(requests).toEqual([]);

    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(32);
    // T3：编辑（含组字）触发的重查走编辑后静默门槛（HIERARCHY_LENS_EDIT_IDLE_MS=1000）。
    await vi.advanceTimersByTimeAsync(HIERARCHY_LENS_EDIT_IDLE_MS);
    expect(symbolLoads).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('切回活动（唤醒 effect）→ 补跑一轮并恢复提示', async () => {
    active = false;
    const view = makeLensView();
    await vi.advanceTimersByTimeAsync(600);
    expect(requests).toEqual([]);

    // 唤醒 effect 是唯一能触发「文档/视口/选区都没变」的补跑信号（活动 tab 切回）。
    active = true;
    view.dispatch({ effects: wakeHierarchyLensEffect.of(null) });
    await vi.advanceTimersByTimeAsync(600);

    expect(requests.map((r) => r.line)).toEqual([0, 3]);
    expect([...view.state.field(hierarchyOverlayField).keys()]).toEqual([1, 4]);
    view.destroy();
  });

  it('就绪后一轮只查每个声明行一次，且写入覆盖结果', async () => {
    const view = makeLensView();
    await vi.advanceTimersByTimeAsync(600);

    expect(requests.map((r) => r.line)).toEqual([0, 3]);
    const overlay = view.state.field(hierarchyOverlayField);
    expect([...overlay.keys()]).toEqual([1, 4]);
    expect(overlay.get(1)).toMatchObject({ role: 'interface', count: 1 });
    view.destroy();
  });

  it('同代重复 run 只发一轮请求（行级缓存 / in-flight 去重，滚动与选区变化同路）', async () => {
    const view = makeLensView();
    await vi.advanceTimersByTimeAsync(600);
    expect(requests).toHaveLength(2);

    // 选区变化 / 滚动都会重排一轮（视口行集合可能变），但同一文档代下行结果复用 ——
    // 不再往返（`requests` 逐条相等，而不是只有长度相等）。
    view.dispatch({ selection: { anchor: 3 } });
    await vi.advanceTimersByTimeAsync(600);
    view.dispatch({ effects: EditorView.scrollIntoView(0) });
    await vi.advanceTimersByTimeAsync(600);
    view.dispatch({ selection: { anchor: 5 } });
    await vi.advanceTimersByTimeAsync(600);

    expect(requests).toEqual([
      { line: 0, character: 10 },
      { line: 3, character: 6 },
    ]);
    view.destroy();
  });

  it('编辑后同位置重新请求，且使用新结果（文档代失效）', async () => {
    let version = 1;
    let calls = 0;
    const view = makeLensView({
      findBackground: async (_direction, _uri, line) => {
        calls += 1;
        return {
          role: 'interface',
          targets: [{ uri: `file:///repo/impl.ts#v${version}`, line, character: 0, preview: '' }],
          truncated: false,
        };
      },
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(view.state.field(hierarchyOverlayField).get(1)?.targets[0].uri).toBe(
      'file:///repo/impl.ts#v1',
    );
    const before = calls;

    // 编辑 → 文档代推进 → 行级缓存整体失效：同一位置必须重新问一次，且新结果落地。
    version = 2;
    view.dispatch({ changes: { from: 0, insert: '// edited\n' } });
    await vi.advanceTimersByTimeAsync(HIERARCHY_LENS_EDIT_IDLE_MS);

    expect(calls).toBe(before * 2);
    const overlay = view.state.field(hierarchyOverlayField);
    expect(overlay.get(1)?.targets[0].uri).toBe('file:///repo/impl.ts#v2');
    view.destroy();
  });

  it('滚动不重复取文档符号（符号表按文档代缓存）', async () => {
    const symbolLoads = vi.fn(async () => SYMBOLS);
    const view = makeLensView({ loadSymbols: symbolLoads });
    await vi.advanceTimersByTimeAsync(600);
    expect(symbolLoads).toHaveBeenCalledTimes(1);

    // 滚动/选区变化会重排（行集合可能变），但同一文档代下符号表复用 —— 不再往返。
    view.dispatch({ selection: { anchor: 3 } });
    await vi.advanceTimersByTimeAsync(600);
    expect(symbolLoads).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('编辑后重新取文档符号（文档代变化 → 缓存失效）', async () => {
    const symbolLoads = vi.fn(async () => SYMBOLS);
    const view = makeLensView({ loadSymbols: symbolLoads });
    await vi.advanceTimersByTimeAsync(600);
    expect(symbolLoads).toHaveBeenCalledTimes(1);

    view.dispatch({ changes: { from: 0, insert: '// edited\n' } });
    await vi.advanceTimersByTimeAsync(HIERARCHY_LENS_EDIT_IDLE_MS);
    expect(symbolLoads).toHaveBeenCalledTimes(2);
    view.destroy();
  });

  it('并发不超过上限（计数断言）', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const symbols = Array.from({ length: 12 }, (_, i) => ({
      name: `m${i}`,
      kind: 6,
      selectionRange: { start: { line: i, character: 0 }, end: { line: i, character: 2 } },
      range: { start: { line: i, character: 0 }, end: { line: i, character: 2 } },
    }));
    const doc = Array.from({ length: 12 }, (_, i) => `m${i}() {}`).join('\n');
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          createHierarchyLensLoader({
            projectPath: '/repo',
            uri: 'file:///repo/a.ts',
            getLanguageId: () => 'typescript',
            isActive: () => true,
            isQuiescent: () => true,
            loadSymbols: async () => symbols,
            findBackground: async (_direction, _uri, line) => {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              await Promise.resolve();
              await Promise.resolve();
              inFlight -= 1;
              return interfaceResult('file:///repo/x.ts', line, 1);
            },
            canReverse: () => false,
            onActivate: vi.fn(),
          }),
          hierarchyOverlayField,
        ],
      }),
      parent,
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(maxInFlight).toBeLessThanOrEqual(HIERARCHY_LENS_CONCURRENCY);
    expect(view.state.field(hierarchyOverlayField).size).toBe(12);
    view.destroy();
  });

  it('正向为空 + 有反向策略 → 该行投影为实现侧（⤒）', async () => {
    const view = makeLensView({
      findBackground: async (direction, _uri, line) => {
        if (direction === 'forward') return emptyResult('interface');
        reverseRequests.push({ line, character: 0 });
        return {
          role: 'implementation',
          targets: [{ uri: 'file:///repo/trait.ts', line, character: 0, preview: '' }],
          truncated: false,
        };
      },
      canReverse: () => true,
    });
    await vi.advanceTimersByTimeAsync(600);

    const overlay = view.state.field(hierarchyOverlayField);
    expect(overlay.get(1)).toMatchObject({ role: 'implementation', count: 1 });
    // 顺序契约（2026-12-05）：非接口种类（English, kind 5）**先**反向；
    // 接口种类（Greeter, kind 11）先正向，为空后才补一次反向。
    expect(reverseRequests.map((r) => r.line)).toEqual([3, 0]);
    view.destroy();
  });

  it('正向为空 + 无反向入口（none 策略 / 不在 impl 头部）→ 零反向请求、无图标', async () => {
    const view = makeLensView({
      findBackground: async (direction) => {
        if (direction === 'forward') return emptyResult('interface');
        reverseRequests.push({ line: 0, character: 0 });
        return {
          role: 'implementation',
          targets: [{ uri: 'file:///t.ts', line: 0, character: 0, preview: '' }],
          truncated: false,
        };
      },
      canReverse: () => false,
    });
    await vi.advanceTimersByTimeAsync(600);

    expect(reverseRequests).toEqual([]);
    expect(view.state.field(hierarchyOverlayField).size).toBe(0);
    view.destroy();
  });

  it('角色判据：接口种类只走正向，实现侧种类先走反向', async () => {
    // gopls 的 `textDocument/implementation` 是**双向**的：在实现方法上返回接口方法。
    // 所以「哪次命中」不能推角色，只能按声明种类决定先问哪一侧。
    const view = makeLensView({ canReverse: () => true });
    await vi.advanceTimersByTimeAsync(600);

    // Greeter（kind 11，接口）→ 只正向，不发反向请求。
    // English（kind 5，类）→ 先反向（默认反向返回空），再落回正向。
    expect(reverseRequests.map((r) => r.line)).toEqual([3]);
    expect(requests.map((r) => r.line)).toEqual([0, 3]);
    expect([...view.state.field(hierarchyOverlayField).keys()]).toEqual([1, 4]);
    view.destroy();
  });

  it('编辑后旧结果被丢弃（签名校验挡住陈旧轮次）', async () => {
    const resolvers: Array<() => void> = [];
    const view = makeLensView({
      findBackground: async (_direction, _uri, line) => {
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        return interfaceResult('file:///repo/x.ts', line, 1);
      },
      canReverse: () => false,
    });
    await vi.advanceTimersByTimeAsync(600);
    // 两个声明行都在途（未 resolve 就还没派发）。
    expect(resolvers).toHaveLength(2);

    // 查询在途时编辑：行号键失效 → 本轮结果必须被丢弃，不得写回旧行号。
    view.dispatch({ changes: { from: 0, insert: '// edited\n' } });
    for (const resolve of resolvers) resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(view.state.field(hierarchyOverlayField).size).toBe(0);
    view.destroy();
  });

  it('点击断点槽零 LSP 请求（层级查询只由调度器发起）', async () => {
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    let lspCalls = 0;
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        extensions: [
          ...breakpointContributionExtensions,
          createHierarchyLensLoader({
            projectPath: '/repo',
            uri: 'file:///repo/Greeter.ts',
            getLanguageId: () => 'typescript',
            isActive: () => true,
            isQuiescent: () => true,
            loadSymbols: async () => {
              lspCalls += 1;
              return SYMBOLS;
            },
            findBackground: async () => {
              lspCalls += 1;
              return interfaceResult('file:///repo/impl.ts', 0, 1);
            },
            canReverse: () => false,
            onActivate: vi.fn(),
          }),
          hierarchyOverlayField,
          createUnifiedGutterExtension({
            fileName: 'Greeter.ts',
            editable: true,
            // 层级在独立列：本用例只验「点断点不触发层级查询」，
            // 因此只装断点贡献 + 层级列（列不参与统一列的点击路由）。
            contributions: [breakpointContribution],
            onColumnClick: (v, lineFrom) => toggleBreakpointAt(v, lineFrom, vi.fn()),
            onColumnHover: (v, lineFrom) => setBreakpointHoverLine(v, lineFrom),
            onColumnLeave: (v) => clearBreakpointHoverLine(v),
          }),
          lineNumbers(),
        ],
      }),
      parent,
    });
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: true }]) });
    drawGutter(view);
    await vi.advanceTimersByTimeAsync(600);
    const before = lspCalls;
    stubLine(view, 1);

    view.dom
      .querySelector<HTMLElement>('.cm-breakpoint-marker')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(lspCalls).toBe(before);
    view.destroy();
  });
});

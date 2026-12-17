/**
 * DEV-only 编辑器性能自动基准（`.trellis/spec/frontend/editor-performance.md`）。
 *
 * 为什么存在：WKWebView 的布局退化（如 `.cm-gutter min-height:100%` 让打字布局 13ms）
 * 在 jsdom/单测里完全不可见，只会在真机爆成 70%+ CPU。本基准把测量自动化，零人工打字：
 * 用 `view.dispatch` 插入/删除字符 + 直接改文本节点，量化「一次编辑后的强制布局」与
 * 「每帧布局」耗时；改编辑器扩展/CSS 后 Console 跑 `await __neekoPerfBench()` 对照阈值。
 *
 * 隔离：仅由 `src/app/debugBridge.ts` 在 `import.meta.env.DEV` 下动态 import（护栏
 * `check_editor_perf_contracts` 判据 4 锁住），生产包不包含本模块。
 */
import { EditorView } from '@codemirror/view';

import { EXTERNAL_DOC_CHANGE } from '@/features/editor/hooks/useEditorDocSync';

export interface BenchStats {
  n: number;
  median: number;
  p90: number;
  max: number;
  avg: number;
  total: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function stats(values: number[]): BenchStats {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const pick = (q: number) => sorted[Math.min(n - 1, Math.max(0, Math.floor(q * (n - 1))))] ?? 0;
  return {
    n,
    median: round2(pick(0.5)),
    p90: round2(pick(0.9)),
    max: round2(sorted[n - 1] ?? 0),
    avg: round2(n > 0 ? sum / n : 0),
    total: round2(sum),
  };
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 找到可见编辑器（后台 tab 的 `.cm-editor` 是 display:none，必须跳过）。 */
function findVisibleEditor(): { el: HTMLElement; view: EditorView } | null {
  for (const el of document.querySelectorAll<HTMLElement>('.cm-editor')) {
    if (el.getBoundingClientRect().height <= 0) continue;
    const view = EditorView.findFromDOM(el);
    if (view) return { el, view };
  }
  return null;
}

/** 直接改 `.cm-line` 的文本节点（绕过 CM/React）→ 强制布局耗时：gutter/文本布局回归探针。 */
function lineTextMutationStats(editorEl: HTMLElement, samples: number): BenchStats {
  const line = editorEl.querySelector<HTMLElement>('.cm-line');
  if (!line) return stats([]);
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  while (walker.nextNode()) {
    const cur = walker.currentNode as Text;
    if ((cur.nodeValue ?? '').trim().length > 2) {
      node = cur;
      break;
    }
  }
  if (!node) return stats([]);
  const original = node.nodeValue ?? '';
  const out: number[] = [];
  for (let i = 0; i < samples; i++) {
    document.body.getBoundingClientRect();
    const t = performance.now();
    node.nodeValue = original + 'a';
    document.body.getBoundingClientRect();
    out.push(performance.now() - t);
    node.nodeValue = original;
    document.body.getBoundingClientRect();
  }
  return stats(out);
}

function cleanCoordsStats(view: EditorView, samples: number): BenchStats {
  const out: number[] = [];
  const pos = view.state.selection.main.head;
  for (let i = 0; i < samples; i++) {
    document.body.getBoundingClientRect();
    const t = performance.now();
    view.coordsAtPos(pos);
    out.push(performance.now() - t);
  }
  return stats(out);
}

const BENCH_ANNOTATION = EXTERNAL_DOC_CHANGE.of(true);

interface DispatchCycleResult {
  dispatchJs: BenchStats;
  coordsAtPos: BenchStats;
}

async function measureDispatchCycles(
  view: EditorView,
  cycles: number,
): Promise<DispatchCycleResult> {
  const dispatchJs: number[] = [];
  const coordsAtPos: number[] = [];
  for (let i = 0; i < cycles; i++) {
    const start = view.state.selection.main.head;
    const t0 = performance.now();
    view.dispatch({
      changes: { from: start, insert: 'a' },
      selection: { anchor: start + 1 },
      annotations: BENCH_ANNOTATION,
      userEvent: 'input.type.bench',
    });
    dispatchJs.push(performance.now() - t0);
    // 立即调用 = 复刻 CM drawSelection measure 阶段的强制布局（TextTile.coordsIn → getClientRects）
    const t1 = performance.now();
    view.coordsAtPos(start + 1);
    coordsAtPos.push(performance.now() - t1);
    await nextFrame();
    view.dispatch({
      changes: { from: start, to: start + 1 },
      selection: { anchor: start },
      annotations: BENCH_ANNOTATION,
      userEvent: 'delete.bench',
    });
    await nextFrame();
    document.body.getBoundingClientRect();
  }
  return { dispatchJs: stats(dispatchJs), coordsAtPos: stats(coordsAtPos) };
}

interface TypingLoopResult {
  dispatchJs: BenchStats;
  coordsAtPos: BenchStats;
  frameLayout: BenchStats;
  startDocLen: number;
  restoredDocLen: number;
}

/** 自动「打字」：每 intervalMs 插入一个字符，量 dispatch / 强制布局 / 下一帧整页布局。 */
async function measureTypingLoop(
  view: EditorView,
  cycles: number,
  intervalMs: number,
): Promise<TypingLoopResult> {
  const startDocLen = view.state.doc.length;
  const startPos = view.state.selection.main.head;
  const dispatchJs: number[] = [];
  const coordsAtPos: number[] = [];
  const frameLayout: number[] = [];
  for (let i = 0; i < cycles; i++) {
    await sleep(intervalMs);
    const pos = view.state.selection.main.head;
    const t0 = performance.now();
    view.dispatch({
      changes: { from: pos, insert: 'a' },
      selection: { anchor: pos + 1 },
      annotations: BENCH_ANNOTATION,
      userEvent: 'input.type.bench',
    });
    dispatchJs.push(performance.now() - t0);
    const t1 = performance.now();
    view.coordsAtPos(pos + 1);
    coordsAtPos.push(performance.now() - t1);
    const layout = await new Promise<number>((resolve) => {
      requestAnimationFrame(() => {
        const t = performance.now();
        document.body.getBoundingClientRect();
        resolve(performance.now() - t);
      });
    });
    frameLayout.push(layout);
  }
  view.dispatch({
    changes: { from: startPos, to: startPos + cycles },
    selection: { anchor: startPos },
    annotations: BENCH_ANNOTATION,
    userEvent: 'delete.bench',
  });
  await nextFrame();
  document.body.getBoundingClientRect();
  return {
    dispatchJs: stats(dispatchJs),
    coordsAtPos: stats(coordsAtPos),
    frameLayout: stats(frameLayout),
    startDocLen,
    restoredDocLen: view.state.doc.length,
  };
}

export interface PerfBenchResult {
  ok: boolean;
  reason?: string;
  env: { ua: string; dpr: number; innerW: number; innerH: number; totalNodes: number };
  cm: {
    editors: number;
    visibleEditors: number;
    lines: number;
    spans: number;
    gutterEls: number;
    clientH: number;
    scrollH: number;
  };
  cleanCoordsAtPos: BenchStats;
  lineTextMutationLayout: BenchStats;
  dispatchCycles: DispatchCycleResult | null;
  typingLoop: TypingLoopResult | null;
}

export async function runEditorPerfBench(options?: {
  dispatchCycles?: number;
  typingCycles?: number;
  intervalMs?: number;
}): Promise<PerfBenchResult> {
  const dispatchCycles = options?.dispatchCycles ?? 8;
  const typingCycles = options?.typingCycles ?? 20;
  const intervalMs = options?.intervalMs ?? 120;

  const editors = [...document.querySelectorAll<HTMLElement>('.cm-editor')];
  const env = {
    ua: navigator.userAgent.slice(0, 90),
    dpr: window.devicePixelRatio,
    innerW: window.innerWidth,
    innerH: window.innerHeight,
    totalNodes: document.querySelectorAll('*').length,
  };
  const found = findVisibleEditor();
  if (!found) {
    const result: PerfBenchResult = {
      ok: false,
      reason: 'no visible .cm-editor with a live EditorView (open a file first)',
      env,
      cm: {
        editors: editors.length,
        visibleEditors: 0,
        lines: 0,
        spans: 0,
        gutterEls: 0,
        clientH: 0,
        scrollH: 0,
      },
      cleanCoordsAtPos: stats([]),
      lineTextMutationLayout: stats([]),
      dispatchCycles: null,
      typingLoop: null,
    };
    console.log('[perf-bench] result', JSON.stringify(result, null, 2));
    return result;
  }

  const { el: editorEl, view } = found;
  const scroller = editorEl.querySelector<HTMLElement>('.cm-scroller');
  const cm = {
    editors: editors.length,
    visibleEditors: editors.filter((e) => e.getBoundingClientRect().height > 0).length,
    lines: editorEl.querySelectorAll('.cm-line').length,
    spans: editorEl.querySelectorAll('.cm-line span').length,
    gutterEls: editorEl.querySelectorAll('.cm-gutterElement').length,
    clientH: scroller?.clientHeight ?? 0,
    scrollH: scroller?.scrollHeight ?? 0,
  };
  const cleanCoordsAtPos = cleanCoordsStats(view, 5);
  const lineTextMutationLayout = lineTextMutationStats(editorEl, 5);
  const dispatchResult = await measureDispatchCycles(view, dispatchCycles);
  const typingResult = await measureTypingLoop(view, typingCycles, intervalMs);

  const result: PerfBenchResult = {
    ok: true,
    env,
    cm,
    cleanCoordsAtPos,
    lineTextMutationLayout,
    dispatchCycles: dispatchResult,
    typingLoop: typingResult,
  };
  console.log('[perf-bench] result', JSON.stringify(result, null, 2));
  return result;
}

declare global {
  interface Window {
    __neekoPerfBench?: typeof runEditorPerfBench;
  }
}

export function installEditorPerfBench(): void {
  window.__neekoPerfBench = runEditorPerfBench;
  console.info('[perf-bench] ready — run: await __neekoPerfBench()');
}

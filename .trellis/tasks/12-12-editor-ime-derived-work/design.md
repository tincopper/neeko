# Design: derived work during IME composition

## Boundary

This child owns only document-derived semantic queries and expensive editor projections that profile evidence shows are relevant during composition. It consumes the local gate and LSP contract from the first two children. It must not alter document ownership, LSP protocol semantics, or terminal IME handling.

## Scheduling rule

Every affected scheduler follows the same shape:

```text
composition update
  ├─ required RangeSet/StateField map only
  └─ pending = true; do not parse/query/build expensive projection

composition settled
  └─ existing debounce starts once
       └─ latest-wins query/build uses final document generation
```

The scheduler keeps its existing latest-wins, document generation, signature, active-tab and quiescent gates. Composition is an additional runtime gate, not an extension dependency, so it must not cause `@uiw/react-codemirror` extensions reconfigure.

## Consumer classification

- `hierarchyLoader`: strongest target; no `documentSymbol`/implementation while composing, one 400ms run after settle.
- `debouncedRefresh` consumers (run markers and blocked breakpoint lines): no full parse during composition; preserve existing cheap mapping and run one delayed refresh.
- `runCodelensField`: keep marker position map semantics; delay `buildTestCodelensMarkers` when triggered by composition, but allow explicit non-composition effects to rebuild immediately.
- comment translation and diagnostics: preserve field/range mapping; gate only visible widget/DOM rebuilding if profile identifies it as material. Do not keep stale positions.
- Git change and breakpoint fields: do not change cheap map semantics without evidence; add counters/tests only if they are part of the measured long task.
- unified/hierarchy gutters: avoid per-transaction expensive scanning only if trace shows it matters; cache by stable field/overlay references rather than by a mutable composition flag in `extensions`.

## Correctness

A final settle refresh must use the final document, discard any result whose generation/signature is stale, and never dispatch to destroyed views. Non-active views may receive background mapping but must not publish active-only status projections. Existing zero-request gates (read-only, unsupported LSP, non-runnable) remain first-class.

## Tests

Use real EditorView/scheduler tests with fake timers and recording query/build functions. Include composition pauses beyond each existing debounce, multiple composition transactions, end without later input, edit/scroll during pending, stale async result, view destroy, non-active view, and the negative case where a non-composition effect still rebuilds immediately.

## Profile discipline

Do not optimize every consumer speculatively. Record which consumer was selected by `perf-before` and which counters changed after. If no measurable cost exists, keep the current code and add a narrow gate test only where shared scheduler behavior requires it.

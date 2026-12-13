# Design: editor-local composition barrier

## Boundary

This child owns the editor-local state boundary: per-view composition lifecycle, `useEditorDocSync`, settle/flush API and every operation that reads the store snapshot for save, run, close or preview. It does not implement LSP internals or semantic scheduler behavior.

## Data flow

```text
CodeMirror composition state / input.type.compose
  ├─ dirty marker may flip once (no text payload)
  ├─ cancel/hold snapshot idle timer
  └─ record pendingSnapshotFlush by EditorView

compositionend + CodeMirror final observer transaction
  └─ settle notification once
       ├─ resume the existing 300ms snapshot timer
       └─ resolve awaiters (save / preview / close-save)
```

The current CodeMirror `EditorView` remains the sole owner of live text. The gate stores only pending flags, owner callbacks, timer/waiter lifecycle and generation identity; it never stores composition text.

## Gate lifecycle contract

- Key state by view instance (WeakMap or a view-scoped plugin); two views of the same file must not share a composing bit.
- Recognize public `compositionStarted`/`composing` and transaction `input.type.compose`.
- **Pinned event order (`@codemirror/view@6.43.11`)**: `computeHandlers()` collects plugin `eventObservers` before appending CodeMirror's built-in composition observer, so plugin observers run first. Do not read the composition getter in the start observer and assume it already changed; do not treat the first microtask in the end observer as proof the final DOM transaction is applied. The gate may set only a view-local `pendingEndFlush` lifecycle marker (no text); update listeners identify the last `input.type.compose` transaction; settle waits through the internal Promise/RAF DOM flush and then re-checks public view state and final-transaction status. Cover Android's `flushSoon` RAF path too.
- EditContext composition is handled internally by `@codemirror/view`; use exposed view state/transactions and do not assume it follows the normal DOM observer path.
- Multiple pending callbacks for one owner coalesce. Unsubscribe/destroy invalidates callbacks and resolves waiters as destroyed/cancelled.
- Do not install document-global IME listeners and do not call `preventDefault()`.

## Flush and operation semantics

`flushEditor`/`flushAllEditors` become awaitable (or gain explicit awaitable variants if compatibility requires staged migration). Each operation waits for all relevant view owners to settle before calling `toString()` and `syncEditorContent`.

- Ctrl+S: if `KeyboardEvent.isComposing`/229, let the IME own the key; otherwise await current view settle, flush, then read store.
- Save all / run preflight: await registered views, then snapshot dirty tabs once.
- Close-save and Save As: wait for the target view before reading its snapshot.
- Preview/translation: wait and flush before unmount/switch.
- Discard: may close without persisting the current uncommitted composition; must not let cleanup flush transient text.
- Cleanup: preserve the existing synchronous flush for a non-composing live view; if composing, do not persist the transient document. Content-preserving unmount transitions must wait at their operation boundary before React unmount. Inventory and test the actual file-view unmount routes.

The last two rules preserve the distinction between explicit discard and content-preserving navigation. Do not put an unbounded await in React effect cleanup.

## Tests

Use a real `EditorView` and fake timers. Simulate actual `compositionstart`, `input.type.compose` transactions, a pause beyond 300ms, the final composition transaction and `compositionend` ordering. Spy at the flush boundary rather than asserting private refs. Include two views, destroy/cancel, explicit discard, save and stale waiter cases.

## Rollback

Revert the new gate/async flush integration as one unit, retaining current non-composition flush paths. No store schema change is expected.

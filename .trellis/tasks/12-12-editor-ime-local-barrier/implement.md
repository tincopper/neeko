# Implement: editor-local composition barrier

## Ordered checklist

1. Inspect all flush/read/unmount routes: `useEditorDocSync`, `editorFlush`, `useEditorSave`, `useFileViewTabOps`, run preflight, close confirmation, preview/translation switch, project/tab/view cleanup. Record which paths preserve content vs explicitly discard.
2. Add real-EditorView gate lifecycle tests first: start observer precedes CodeMirror's built-in observer, multiple compose transactions, end observer + final DOM flush ordering, pause >300ms, Android-style delayed RAF flush, destroy/cancel, and two independent views. Confirm Red against current behavior.
3. Implement the per-view gate and settle/wait primitive; keep it text-free and avoid document-global listeners.
4. Make `useEditorDocSync` composition-aware: immediate dirty flag only, defer snapshot serialization, coalesce one post-settle idle flush. Preserve external-change annotations and baseline logic.
5. Migrate content-preserving flush callers to await settle. Keep discard semantics explicit; never await from an effect cleanup.
6. Test save/close/run/preview paths with a composition held open, then final text commit; verify waiters are generation-safe and do not write stale tabs.
7. Review `imeSpaceGuard` ordering/behavior and terminal isolation. Add no duplicate IME state machine.

## Validation

- Red/green feedback: run only the targeted editor composition/flush test files while implementing.
- Final validation for this child: `pnpm check:quick` once after accumulated changes.
- Manual integration prerequisites: child 2 and 3 complete; parent task owns the Tauri IME/profile session.

## Risks / rollback

- Async flush contract has several callers. Migrate and test them together; do not leave a synchronous caller that can persist a composing snapshot.
- React unmount cleanup cannot await. Content-preserving tab changes must settle before unmount; explicit discard may cancel pending write.
- Rollback the gate and async flush integration together if any save/discard lifecycle cannot be made unambiguous.

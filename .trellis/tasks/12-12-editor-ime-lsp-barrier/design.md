# Design: LSP composition barrier

## Boundary

This child owns editor-originated LSP synchronization and request paths, plus the approved minimal patch to `@codemirror/lsp-client@6.2.5`. It consumes the per-view composition gate and settle API from `editor-ime-local-barrier`; it does not define its own composing state or own editor snapshot flush behavior.

## Application request gates

- Completion wrapper checks the requesting `EditorView` before calling upstream `serverCompletionSource`, because upstream calls `client.sync()` inside the source.
- Neeko hover/signature wrappers check the owning view before syncing/requesting.
- Explicit navigation/format/rename commands that read a composing document position await that view's settle promise and then read its current state.
- Passive requests suppressed during composition are not replayed unconditionally at end. Only normal editor trigger rules or explicit pending semantic scheduler callbacks may request after settle; this avoids manufacturing completion requests for arbitrary CJK text.

## Vendor patch: exact invariant

Patch `DefaultWorkspace.syncFiles()` (or the narrowest equivalent in pinned dist) to skip only files whose own `EditorView` is composing. For a skipped file:

- do not include it in sync output;
- do not call `plugin.clear()`;
- do not update `WorkspaceFile.doc` or `version`;
- do not prevent other workspace files from syncing.

The composition-end listener registered for each open view triggers one client sync through the shared gate. This flushes the accumulated `unsyncedChanges` once. The existing 500ms autoSync may fire during composition but must be harmless; its early attempt cannot consume changes. End notification must work even if no further typing happens.

Do not globally reject all `LSPClient.request()` calls in the patch. The patch protects sync consistency; known request sources are gated at the application call site, where the target EditorView is known. If source audit identifies an upstream view-bound request that cannot be gated in Neeko, record it and add a narrow per-view patch with preserved return/cancellation semantics rather than adding a broad request blacklist.

## Patch lifecycle

- Keep version key exactly `@codemirror/lsp-client@6.2.5` in `pnpm-workspace.yaml`.
- Edit/rebase existing `patches/@codemirror__lsp-client@6.2.5.patch`; do not replace its existing import-resolve changes.
- Patch validation must apply from a clean package source and fail visibly on context mismatch.
- After patch: reinstall/reapply per repo workflow, remove `.vite` optimizer cache, force optimize, and inspect the actual Vite prebundle for the skip guard.

## Tests

Use the true package implementation and a recording transport where feasible. Tests must distinguish the old and fixed code:

1. composing A + non-composing B -> `client.sync()` sends B only; A's unsynced changes remain;
2. settle A without more typing -> one later sync sends A final text/version;
3. sync call during composition followed by multiple changes -> final accumulated changes are not lost and are sent once;
4. completion source during composition -> no call into upstream source/transport;
5. after composition, normal ASCII completion still syncs and requests;
6. `textDocument` response/version behavior and sibling files remain unchanged.

Run patch mutation/revert check to prove tests fail without the guard.

## Rollback

The app-level request gates and package patch are separately reversible. If patch behavior breaks ordinary sync, temporarily remove only the vendor patch while retaining app-level gates, then fix or re-scope the patch before parent acceptance.

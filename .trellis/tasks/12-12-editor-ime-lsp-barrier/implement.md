# Implement: LSP composition barrier

## Ordered checklist

1. Read the installed `@codemirror/lsp-client@6.2.5` dist around `DefaultWorkspace.syncFiles`, `LSPClient.sync`, completion source and `serverDiagnostics.autoSync`; record the exact patch hunk and existing patch interaction.
2. Add a failing test using the true patched dependency and recording transport: composing file A must currently send/clear on `client.sync`; sibling file B provides a positive control.
3. Add per-view app request gates for completion, custom hover/signature, and explicit position-based actions; source audit all `client.sync()`/`client.request()` callsites with a concrete view owner.
4. Patch `syncFiles()` to skip only composing views without advancing their doc/version or clearing unsynced changes. Preserve syncing of sibling files.
5. Wire one settle listener per LSPPlugin/view lifecycle so a skipped pending change is synced once after composition, including the no-more-keystrokes-after-end case. Verify release/destroy and shared-client refcounts.
6. Cover autoSync timer firing during long composition; it must not consume pending changes, and end must schedule final sync once.
7. Verify ordinary ASCII completion, hover, signature, diagnostics versioning, initialization, multiple files and LSP workspace edits.
8. Reinstall/reapply the patch from clean state; clear `node_modules/.vite`; force Vite optimize; inspect the prebundle to ensure the production/dev path contains the patched code.
9. Mutation check: temporarily remove the per-view skip and ensure the integration test turns red; restore patch and confirm green.

## Validation

- Targeted test feedback during development: only the touched LSP integration test file.
- Child wrap-up: `pnpm check:quick` once over accumulated changes.
- Patch reapplication and Vite prebundle checks are mandatory even if TypeScript/tests pass.

## Risk / rollback

Highest risk is losing pending ChangeSet or incorrectly changing the workspace file version, which can make later diagnostics stale. Never clear/advance skipped files. If the narrow patch cannot preserve this invariant, keep app-level gates and revise patch design before proceeding; do not accept a broad `request()` rejection fallback.

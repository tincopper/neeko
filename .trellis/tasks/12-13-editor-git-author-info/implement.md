# Implementation plan: editor Git author information

## Phase A — contracts and parser (TDD)

1. Add `GitBlameLine` to Rust shared Git types and mirror it in `src/shared/types/git.ts`.
2. Write failing Rust parser tests for porcelain blame output: normal rows, repeated commit metadata, multiline subject, malformed/empty output, and line numbering.
3. Implement the parser in `src-tauri/src/common/git/parsers/blame.rs`; re-export it through the existing parser facade.
4. Write the transport operation test for argv/path behavior, then implement `common/git/operations/blame.rs`.
5. Add the thin history command, command re-exports, invoke registration, and the TypeScript `getFileBlame` API wrapper.

## Phase B — editor projection (TDD)

6. Write failing frontend tests for relative time formatting and the CodeMirror blame widget/field: current-line-only output, tooltip fields, empty/error clearing, and line changes.
7. Implement `src/features/editor/git-blame/` with stable StateField/StateEffect, active-line decoration, and CSS classes.
8. Write failing hook tests for clean/dirty/external gates, workspace-relative path selection, refresh invalidation, and stale response suppression.
9. Implement `useGitBlameEditor` with stable extension identity, generation guards, and existing Git/file event invalidation.
10. Compose the hook/extension in `FileEditor` and `useEditorExtensions` without placing live blame data in extension memo dependencies.

## Phase C — integration and polish

11. Add wiring tests proving the editor receives the blame extension only for eligible source tabs and that dirty/external tabs clear it.
12. Add/adjust editor CSS tests for the author widget, keeping static styles on token-backed CSS classes.
13. Review payload limits, path validation, Local/WSL/SSH transport behavior, and no-new-event compliance.
14. Run targeted frontend/Rust tests during Red/Green feedback.
15. At completion, run `pnpm check:quick` once, then the required full test command for this task (`pnpm test`) and record any unrelated pre-existing warnings.

## Validation commands

- `pnpm vitest run src/features/editor/git-blame/__tests__ src/features/editor/hooks/__tests__/useGitBlameEditor.test.ts`
- `cargo test --manifest-path src-tauri/Cargo.toml blame`
- `pnpm check:quick`
- `pnpm test`

## Risk and rollback points

- **Parser/command risk:** revert the blame parser/operation/command files; no existing Git command changes should be needed beyond registration.
- **Editor identity risk:** keep the blame extension as a stable, module-level StateField and remove only the composition call if it causes reconfigure or lint regressions.
- **Visual risk:** remove the widget CSS and extension composition while retaining the backend/API contract.
- **Dirty baseline risk:** default to clearing blame on any dirty or externally-modified transition; do not attempt to map unsaved lines in this task.

## Review gates before activation

- Confirm `prd.md`, `design.md`, and this plan reflect the selected active-line-only and dirty-hidden behavior.
- Confirm current unrelated worktree changes under `src/styles/**` are not included in the task scope.
- Run `task.py start` only after the user approves the planning artifacts.

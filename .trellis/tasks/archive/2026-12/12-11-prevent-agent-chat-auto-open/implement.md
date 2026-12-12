# Implement — Execution plan

## Batch 1 — Baseline and regression tests

- [x] Run the existing narrow dock reveal tests and record the baseline.
- [x] Extend `src/app/hooks/__tests__/useDockTabHostReveal.test.ts` with the workspace-boundary cases from `design.md`.
- [x] Confirm the new workspace-switch test is red against the current implementation.
- [x] Add a live-session activation regression: an existing docked Chat tab is revealed when its left-side session row is clicked.
- [x] Add `selectDockSlotOfTab` as the shared tab-layout selector used by explicit session activation.
- [x] Add external prompt insertion focus through the shared composer editor registry.

## Batch 2 — Fix the reveal coordinator

- [x] Add the active workspace identity to the reveal coordinator input, sourced from `useActiveWorkspaceKey`.
- [x] Store the previous `{ workspaceKey, counts }` snapshot in `useDockTabHostReveal`.
- [x] Skip `activateView` when the workspace key changes; preserve count-increase reveal within one workspace.
- [x] Keep the existing `useDockTabHostContent` count source and `AppShell` composition boundary.
- [x] Update `useActivateSession` to reveal an explicitly activated tab's dock host using the shared tab-surface selector.

## Batch 3 — Verification

- [x] Run reveal/content/AppShell tests: 21 tests passed.
- [x] Run `useActivateSession` tests: 3 tests passed, including docked Chat row activation.
- [x] Run editor registry, RichComposer, and prompt delivery tests: 21 tests passed.
- [x] Run `pnpm type-check` and ESLint on affected files.
- [x] Run `pnpm check:quick` once at the end; final run passed with 18 guards and affected Vitest tests green.
- [x] Run the complete `pnpm test`: 875 frontend tests, Rust tests, and 2 local guards passed.

## Batch 4 — Documentation and finish

- [x] Update `.trellis/spec/frontend/state-management.md` with the workspace-boundary reveal contract.
- [x] Mark acceptance criteria and record the session.
- [x] Commit only after verification; three functional/documentation commits were created before task archival.

## Risk and rollback

- Risk: suppressing all first renders could hide a genuinely newly created tab. The effect must initialize its baseline without revealing, while same-workspace count increases must remain active.
- Risk: using the wrong identity key could reintroduce project/worktree leakage. Reuse `useActiveWorkspaceKey` from the existing app composition.
- Rollback: revert the reveal hook input/snapshot change and its regression tests; no persisted state migration is involved.

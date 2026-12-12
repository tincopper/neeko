# Implement — structured branch refs and tracking checkout

## Batch 1 — Freeze contracts with failing tests

- [x] Add Rust `GitBranchRef` parser tests for local names containing `/`, remote names, nested remote branch names, multiple remotes, symbolic remote `HEAD`, and same-name local/remote refs.
- [x] Add Rust operation tests describing local checkout versus remote tracking checkout and conflict/missing-ref errors.
- [x] Add TypeScript branch-ref utility tests for label, identity key, current-branch predicate, and legacy favorite aliases.
- [x] Extend `useBranchDisplay` tests for structured refs, local-only worktree filtering, remote duplicate projection, and keyed ahead/behind.
- [x] Extend `BranchSwitcherPanel` tests for nested local branches, dynamic remote section labels, and structured checkout/favorite callbacks.
- [x] Update command factory/API tests to assert the structured `checkout_branch` payload.
- [x] Run the focused tests and confirm the new contract tests are red before implementation.

## Batch 2 — Implement the backend domain contract

- [x] Add `GitBranchRef` to `src-tauri/src/common/types.rs`; update `GitInfo`, `GitBranchInfo`, `RepoLayout`, and comments.
- [x] Replace string branch merging in `src-tauri/src/common/git/parsers/layout.rs` with one source-preserving parser/constructor.
- [x] Wire the same constructor into `src-tauri/src/common/git/local/branch.rs` and verify shell/local parity.
- [x] Change `checkout_branch` command and operation signatures to accept `GitBranchRef`.
- [x] Dispatch local refs to `git checkout <name>` and remote refs to `git checkout --track -b <name> <remote>/<name>` through `GitTransport` argv.
- [x] Preserve the existing status freshness closeout after a successful checkout.
- [x] Run focused Rust parser and branch operation tests.

## Batch 3 — Migrate the frontend contract and projections

- [x] Add matching `GitBranchRef` TypeScript type and shared branch projections/key helpers.
- [x] Change `GitInfo` / `GitBranchInfo` consumers and all metadata writers to retain structured refs.
- [x] Update `useBranchDisplay` to filter worktree occupancy by local ref, suppress only UI-level remote duplicates, expose local worktree suggestions, and key favorites/ahead-behind through the shared helper.
- [x] Update favorite toggling to write structured keys while accepting legacy labels as read aliases.
- [x] Update `BranchSwitcherPanel`, `BranchInfo`, `BranchStatusBarWidget`, `BranchItem`, `useGitActions`, and branch context menu types to pass `GitBranchRef` objects.
- [x] Generate one remote section per actual remote and remove all slash-based source inference.
- [x] Update `ProjectCommands`, `gitApi`, active-project command factory, and checkout callers.
- [x] Change `GitDialog` and project menu/dialog request types to pass local-only branch name suggestions.
- [x] Remove the unused `BranchDropdownContent` implementation and barrel export.
- [x] Run focused frontend tests and TypeScript checking.

## Batch 4 — Documentation and cross-layer review

- [x] Update `.trellis/spec/backend/git-domain.md` with the structured branch ref and tracking checkout contract.
- [x] Update `.trellis/spec/frontend/type-safety.md` with the source-preserving branch identity rule.
- [x] Search the repository for remaining `branches: string[]`, `includes('/')`, `Remote (origin)`, and string-only `checkoutBranch` consumers; classify and remove all production-path leftovers.
- [x] Confirm no remote name is hardcoded in production branch grouping.
- [x] Review IPC payload size and serialization shape; no unbounded new payload is introduced beyond the existing branch list.

## Batch 5 — Verification and finish

- [x] Run focused Rust parser/operation tests: parser/serde 13 passed, remote checkout 2 passed, Local/shell parity passed.
- [x] Run focused Vitest files for branch utilities, branch display, panel, command factory, affected Git hooks, and project/session refresh paths: 239 tests passed across the focused batches.
- [x] Run `pnpm check:quick` once after the implementation is complete; final run passed with 32 guards and affected Vitest green.
- [x] Run `pnpm test`: 875 frontend tests, Rust tests, and 2 local guards passed.
- [x] Update this plan and PRD acceptance criteria with actual focused evidence.
- [ ] Validate task context, record the session, commit by functional group, and archive the task.

## Risk and rollback

- Risk: changing the shared IPC type fans out through project bootstrap, Git panels, dialogs, and tests. Keep the change compile-time visible by replacing the field in one diff and migrate every consumer before broad checks.
- Risk: remote branch names and local branch names can collide. UI suppresses remote duplicates when a local ref exists; backend remote checkout still fails explicitly if a stale target conflicts.
- Risk: old favorite strings have no source metadata. Read them as aliases for the current catalog and normalize them on the next toggle.
- Risk: an implementation may accidentally use a display label as an argv target. Keep the enum match in the backend operation and assert exact argv behavior in tests.
- Rollback: revert the structured branch wire contract and checkout target migration; no persisted session schema or Git repository data is changed.
